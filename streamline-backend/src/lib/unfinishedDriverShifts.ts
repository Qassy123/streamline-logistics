import type { Prisma } from "@prisma/client";
import { DriverPortalError, ukDateKey } from "./driverPortal";
export type UnfinishedShift = { date: string; plannedFinish: string; missing: string[] };
type RecordRow = { driverId: string | null; kind: string; recordKey: string; payload: unknown };
export function unfinishedShifts(records: RecordRow[], bookings: Array<{ driverId: string | null; collectionDate: Date; estimatedEndTime: Date | null; status: string; driverCompletionReportedAt: Date | null; reference: string }>, shifts: Array<{ id: string; driverId: string; startedAt: Date; endedAt: Date | null; revision: number }>, now = Date.now(), checks: Array<{ driverId: string; vehicleId: string; checkDate: string; items: unknown }> = []) {
  const result: Record<string, UnfinishedShift[]> = {}, duties = new Map<string, { driverId: string; date: string; end: number; plan?: Record<string, any> }>();
  for (const r of records.filter(r => ["DUTY_PLAN", "PAPER_ISSUE"].includes(r.kind) && r.driverId).sort((a, b) => Number(a.kind === "PAPER_ISSUE") - Number(b.kind === "PAPER_ISSUE"))) {
    const raw = r.payload as Record<string, any>, p = r.kind === "PAPER_ISSUE" ? { ...raw.plan, paperFirst: true } : raw, end = Date.parse(p.endsAt);
    if (Number.isFinite(end)) duties.set(`${r.driverId}:${p.day}`, { driverId: r.driverId!, date: p.day, end, plan: p });
  }
  for (const b of bookings.filter(b => b.driverId && b.estimatedEndTime && !["CANCELLED", "EXPIRED"].includes(b.status))) {
    const date = b.collectionDate.toISOString().slice(0, 10), key = `${b.driverId}:${date}`, current = duties.get(key);
    if (!current && b.status !== "COMPLETED") duties.set(key, { driverId: b.driverId!, date, end: +b.estimatedEndTime! });
    else if (current && !current.plan) current.end = Math.max(current.end, +b.estimatedEndTime!);
  }
  for (const duty of duties.values()) {
    if (now < duty.end + 2 * 3600000) continue;
    const missing: string[] = [], dayJobs = bookings.filter(b => b.driverId === duty.driverId && b.collectionDate.toISOString().slice(0, 10) === duty.date);
    if (dayJobs.some(b => !["COMPLETED", "CANCELLED", "EXPIRED"].includes(b.status) && !b.driverCompletionReportedAt)) missing.push("Mark all assigned work completed and submit its required delivery proof");
    const dayShifts = shifts.filter(s => s.driverId === duty.driverId && ukDateKey(s.startedAt) === duty.date);
    if (duty.plan?.paperFirst) {
      const paper = records.find(r => r.recordKey === `PAPER_ACTUAL:${duty.driverId}:${duty.date}`)?.payload as Record<string, any> | undefined;
      if (!paper?.completed || !paper.signedOnPaper || !paper.checkSignedOnPaper || !paper.scanId || !dayShifts.some(s => s.id === paper.shiftId && s.endedAt && s.revision === paper.shiftRevision)) missing.push("Return the signed paper pack and enter the complete actual duty, depot return, readings and signatures in the office");
      if (missing.length) (result[duty.driverId] ||= []).push({ date: duty.date, plannedFinish: new Date(duty.end).toISOString(), missing });
      continue;
    }
    if (!dayShifts.length || dayShifts.some(s => !s.endedAt)) missing.push("Clock out of the shift");
    if (duty.plan) {
      if (!checks.some(c => c.driverId === duty.driverId && c.vehicleId === duty.plan!.vehicleId && c.checkDate === duty.date && (c.items as Record<string, unknown> | null)?._SIGNATURE)) missing.push("Complete and sign the vehicle pre-use check");
      const find = (kind: string) => records.find(r => r.recordKey === `${kind}:${duty.driverId}:${duty.date}`)?.payload as Record<string, any> | undefined;
      const time = find("DUTY_TIMESHEET"), fields = find("DUTY_FIELDS");
      if (!time?.startSignature || !time?.endSignature || !(time.shiftVersions ? time.shiftVersions.length === dayShifts.length && dayShifts.every(s => s.endedAt && time.shiftVersions.some((v: { id: string; revision: number }) => v.id === s.id && v.revision === s.revision)) : dayShifts.length === 1 && dayShifts.some(s => s.id === time.shiftId && s.endedAt && s.revision === time.shiftRevision))) missing.push("Complete and sign the daily timesheet against the current shift record");
      if (!fields || !/^\d+$/.test(fields.odoStart || "") || !/^\d+$/.test(fields.odoEnd || "") || Number(fields.odoEnd) < Number(fields.odoStart)) missing.push("Enter valid start and end mileage");
      if (["fuel", "adBlue", "fuelDrawn", "adBlueDrawn"].some(k => !String(fields?.[k] || "").trim())) missing.push("Complete fuel / AdBlue readings (enter 0 or N/A where applicable)");
      if (duty.plan.config?.trailerWeightKg > 0 && (!fields?.trailer || !fields?.trailerEnd)) missing.push("Complete trailer start and end details");
    }
    if (missing.length) (result[duty.driverId] ||= []).push({ date: duty.date, plannedFinish: new Date(duty.end).toISOString(), missing });
  }
  return result;
}
export async function loadUnfinishedShifts(db: Prisma.TransactionClient, driverIds: string[], now = Date.now()) {
  if (!driverIds.length) return {};
  const [records, bookings, shifts, checks] = await Promise.all([
    db.driverOfficeRecord.findMany({ where: { driverId: { in: driverIds }, kind: { in: ["DUTY_PLAN", "DUTY_TIMESHEET", "DUTY_FIELDS", "PAPER_ISSUE", "PAPER_ACTUAL"] } }, select: { driverId: true, kind: true, recordKey: true, payload: true } }),
    db.booking.findMany({ where: { driverId: { in: driverIds }, archivedCustomerId: null, status: { in: ["ASSIGNED", "IN_PROGRESS", "COMPLETED"] }, estimatedEndTime: { lt: new Date(now) } }, select: { driverId: true, collectionDate: true, estimatedEndTime: true, status: true, driverCompletionReportedAt: true, reference: true } }),
    db.driverShift.findMany({ where: { driverId: { in: driverIds }, startedAt: { lt: new Date(now) } }, select: { id: true, driverId: true, startedAt: true, endedAt: true, revision: true } }),
    db.driverVehicleCheck.findMany({ where: { driverId: { in: driverIds } }, select: { driverId: true, vehicleId: true, checkDate: true, items: true } }),
  ]);
  return unfinishedShifts(records, bookings, shifts, now, checks);
}
export async function assertNoUnfinishedShift(db: Prisma.TransactionClient, driverId: string) {
  const rows = (await loadUnfinishedShifts(db, [driverId]))[driverId] || [];
  if (rows.length) throw new DriverPortalError(409, `Unfinished shift (${rows[0].date}). Complete the shift and required details before assigning another shift: ${rows[0].missing.join("; ")}.`);
}
