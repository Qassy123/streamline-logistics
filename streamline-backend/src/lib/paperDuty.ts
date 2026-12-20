import { createHash, randomUUID } from "crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { DriverPortalError, ukDateKey } from "./driverPortal";
import { dutyContext, collectionWindowBounds, type DutyPlan } from "./dutyPlanning";
import { bookingStops } from "./dutySetup";
import { automaticDutyHours } from "./automaticDutyHours";
import { planDuty, nightMinutes } from "./dutyRules";
import { geocodeGoogleAddress, calculateGoogleRoute } from "./googleMaps";
import { jsonValue } from "./driverOfficeRules";
import { activityTotals } from "./dutyForms";
import { ukMidnight } from "./driverPayroll";

export const DEFAULT_DEPOT = "14 Dorlcote Road, Birmingham, B8 3EH";
export const depotSchema = z.string().trim().min(5, "Enter the return depot address.").max(500);
export type PaperJob = { collectionReference?: string; id: string; reference: string; customer: string; commercial: boolean; startsAt: string; endsAt: string; bookedHours: number | null; stops: { label: string; address: string }[] };
export type PaperIssue = { id: string; fingerprint: string; plan: DutyPlan & { vehicleCategory: string }; jobs: PaperJob[]; depot: string; returnEstimated: boolean; warnings: string[]; issuedAt: string };
export type RecordedPaperStop = { bookingId: string; id: string; label: string; address: string; type: string; enRouteAt: Date | null; arrivedAt: Date | null; completedAt: Date | null };
export async function paperStopEvents(issue: PaperIssue): Promise<RecordedPaperStop[]> {
  const jobs = await prisma.booking.findMany({ where: { id: { in: issue.jobs.map(j => j.id) }, driverId: issue.plan.driverId, vehicleId: issue.plan.vehicleId },
    select: { id: true, driverAssignedAt: true, driverStops: { orderBy: { sequence: "asc" }, select: { id: true, label: true, address: true, type: true, enRouteAt: true, arrivedAt: true, completedAt: true } } } });
  return jobs.flatMap(job => job.driverStops.map(stop => {
    const current = (at: Date | null) => at && +at >= +(job.driverAssignedAt || new Date(0)) ? at : null;
    return { bookingId: job.id, ...stop, enRouteAt: current(stop.enRouteAt), arrivedAt: current(stop.arrivedAt), completedAt: current(stop.completedAt) };
  }));
}
const minute = 60000;
export async function prepareAssignedPaper(driverId: string, day: string, actor: string) {
  try {
    const setting = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: "PAPER_DEPOT" } });
    const depot = (setting?.payload as { address?: string } | null)?.address || DEFAULT_DEPOT;
    const issue = await preparePaperIssue(driverId, day, depot, actor);
    return { ready: true, issueId: issue.id };
  } catch (e) {
    // Assignment is already committed. Report a retryable preparation problem, never undo it
    // or tell the office the assignment failed when only the printable pack needs attention.
    return { ready: false, warning: e instanceof Error ? e.message : "Open the sheet screen to retry preparation." };
  }
}

// Booked commercial hours remain an elapsed window. These conservative scheduled breaks
// are planning allowances, not a claim that a break or a particular driving pattern occurred.
export function commercialPaperTasks(start: string, end: string, hgv: boolean) {
  const duration = Math.round((Date.parse(end) - Date.parse(start)) / minute);
  if (![480, 720].includes(duration)) throw new DriverPortalError(409, "Record a valid 8- or 12-hour commercial shift before printing.");
  let breaks = duration === 480 ? 45 : 90;
  if (hgv && nightMinutes(start, end) > 0) breaks = Math.max(breaks, duration - 600);
  const count = duration === 480 ? 1 : 2, work = duration - breaks;
  const tasks: Parameters<typeof planDuty>[1] = [];
  for (let i = 0; i <= count; i++) {
    tasks.push({ kind: "OTHER_WORK", label: "Commercial shift - record actual driving / other work on paper", address: "", minutes: Math.floor(work / (count + 1)) + (i === count ? work % (count + 1) : 0) });
    if (i < count) tasks.push({ kind: "BREAK", label: "Planned break - record the break actually taken", address: "Safe legal stopping place", minutes: Math.floor(breaks / count) + (i === count - 1 ? breaks % count : 0) });
  }
  return tasks;
}

export async function preparePaperIssue(driverId: string, day: string, depot: string, actor: string) {
  const context = await dutyContext(prisma, driverId, day);
  if (!context.jobs.length) throw new DriverPortalError(404, "No assigned work for this driver and date.");
  const vehicles = [...new Set(context.jobs.map(j => j.vehicleId).filter(Boolean))];
  if (vehicles.length > 1) throw new DriverPortalError(409, "This duty has multiple assigned vehicles. Separate the vehicle duties before issuing a personalised pack.");
  const vehicle = context.jobs.find(j => j.vehicle)?.vehicle || context.driver.vehicle;
  if (!vehicle) throw new DriverPortalError(409, "Assign a vehicle before printing a driver pack.");
  const fingerprint = createHash("sha256").update(JSON.stringify({ driverId, driverName: context.driver.name, day, depot, vehicle: [vehicle.id, vehicle.registration, vehicle.vehicleType], jobs: context.jobs.map(j => [j.id, j.driverId, j.vehicleId, j.collectionDate, j.collectionWindow, j.estimatedStartTime, j.estimatedEndTime, j.collectionAddress, j.deliveryAddress, j.extraDrops, j.returnAddress, j.customerReference, j.quote?.customerReference]), version: 2 })).digest("hex");
  const current = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ISSUE:${driverId}:${day}` } });
  if ((current?.payload as unknown as PaperIssue | undefined)?.fingerprint === fingerprint) return current!.payload as unknown as PaperIssue;
  const completed = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ACTUAL:${driverId}:${day}` } });
  if ((completed?.payload as { completed?: boolean } | null)?.completed) throw new DriverPortalError(409, "This returned paper pack is completed. Its issued driver/vehicle/depot snapshot is retained; change the depot on a future duty instead.");
  const first = context.jobs[0], commercialOnly = context.jobs.every(j => !!j.commercialAllocation);
  const window = first.commercialAllocation && first.estimatedStartTime ? { reservedFrom: first.estimatedStartTime, reservedUntil: first.estimatedEndTime || first.estimatedStartTime } : collectionWindowBounds(first.collectionDate, first.collectionWindow);
  let startsAt = first.commercialAllocation && first.estimatedStartTime ? first.estimatedStartTime.toISOString() : new Date(+window.reservedFrom - 15 * minute).toISOString();
  const heavy = vehicle.maxGrossWeightKg ? vehicle.maxGrossWeightKg > 3500 : /7[.,]5|class|rigid|artic/i.test(vehicle.vehicleType);
  const config = { origin: commercialOnly ? first.collectionAddress || depot : depot, originConfirmed: true, returnAddress: depot, checkMinutes: 15, loadingMinutes: 20, unloadingMinutes: 15, paperworkMinutes: 10, regionConfirmed: true, standardSingleDriver: true, vehicleWeightKg: vehicle.maxGrossWeightKg || (heavy ? 7500 : 3500), trailerWeightKg: 0, zeroEmission: false, heightCm: 0, widthCm: 0, lengthCm: 0, journeyBufferPercent: 15, weightPerAxleKg: 0, axleCount: 2, routeStops: {} };
  let automatic = automaticDutyHours(startsAt, config, context.driver.createdAt, context.history);
  const tasks: Parameters<typeof planDuty>[1] = [], jobs: PaperJob[] = [], warnings: string[] = [];
  const cache = new Map<string, { minutes: number; miles: number }>();
  async function travel(from: string, to: string) {
    if (from.trim().toLowerCase() === to.trim().toLowerCase()) return { minutes: 0, miles: 0 };
    const key = JSON.stringify([from, to]); if (cache.has(key)) return cache.get(key)!;
    const points = await Promise.all([from, to].map(a => geocodeGoogleAddress(a, "Paper route address")));
    const route = await calculateGoogleRoute(points.map(p => p.coordinates));
    const value = { minutes: Math.ceil(route.durationSeconds / 60 * 1.15), miles: route.distanceMiles }; cache.set(key, value); return value;
  }
  if (!first.commercialAllocation) { const initial = await travel(depot, first.collectionAddress); startsAt = new Date(Date.parse(startsAt) - initial.minutes * minute).toISOString(); automatic = automaticDutyHours(startsAt, config, context.driver.createdAt, context.history); }
  let location = config.origin, returnEstimated = true;
  for (const job of context.jobs) {
    const commercial = !!job.commercialAllocation, bounds = commercial && job.estimatedStartTime ? { reservedFrom: job.estimatedStartTime, reservedUntil: job.estimatedEndTime || job.estimatedStartTime } : collectionWindowBounds(job.collectionDate, job.collectionWindow);
    const start = commercial && job.estimatedStartTime ? job.estimatedStartTime : bounds.reservedFrom;
    const allocation = job.commercialAllocation as { hours?: number; shiftHours?: number } | null;
    const hours = Number(allocation?.hours || allocation?.shiftHours || (job.estimatedStartTime && job.estimatedEndTime ? (+job.estimatedEndTime - +job.estimatedStartTime) / 3600000 : 0));
    const end = commercial ? new Date(+start + hours * 3600000) : bounds.reservedUntil;
    const customer = job.user?.companyName || job.user?.name || job.quote?.customerName || "Customer";
    jobs.push({ collectionReference: job.customerReference || job.quote?.customerReference || "", id: job.id, reference: job.reference, customer, commercial, startsAt: start.toISOString(), endsAt: end.toISOString(), bookedHours: commercial ? hours : null, stops: commercial ? [] : bookingStops(job, config).map(s => ({ label: s.label, address: s.address })) });
    if (commercial) {
      const through = tasks.length ? Date.parse(planDuty(automatic.review, tasks).endsAt) : Date.parse(startsAt);
      if (through < +start) tasks.push({ kind: "OTHER_WORK", label: "Preparation / other duties", address: "", minutes: Math.ceil((+start - through) / minute) });
      if (through > +start) warnings.push(`${job.reference}: the preceding work overlaps the booked commercial start.`);
      for (const task of commercialPaperTasks(start.toISOString(), end.toISOString(), heavy)) tasks.push({ ...task, bookingId: job.id, reference: job.reference, customer });
      returnEstimated = false; location = "";
      warnings.push(`${job.reference}: commercial stop rows are blank. Actual driving must stay within the driver's remaining allowance. Return travel to ${depot} must be recorded before duty is completed; its duration is unknown until the final stop is known.`);
      continue;
    }
    if (!tasks.length) tasks.push({ kind: "OTHER_WORK", label: "Pre-use check and preparation", address: location, minutes: config.checkMinutes });
    const stops = bookingStops(job, config);
    if (stops.length < 2 || stops.some(s => s.address.trim().length < 5)) throw new DriverPortalError(409, `${job.reference}: save the collection and delivery addresses on the booking first.`);
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i];
      if (location) { const trip = await travel(location, stop.address); tasks.push({ kind: "DRIVING", label: `Travel to ${stop.label}`, address: stop.address, bookingId: job.id, reference: job.reference, customer, minutes: trip.minutes, miles: trip.miles }); }
      else warnings.push(`${job.reference}: travel from the preceding open commercial shift cannot be timed until its last stop is known.`);
      tasks.push({ kind: "OTHER_WORK", label: stop.label, address: stop.address, bookingId: job.id, reference: job.reference, customer, minutes: stop.minutes, ...(i === 0 ? { notBefore: bounds.reservedFrom.toISOString(), arriveBy: bounds.reservedUntil.toISOString() } : {}) });
      location = stop.address;
    }
    tasks.push({ kind: "OTHER_WORK", label: "Delivery paperwork", address: location, bookingId: job.id, reference: job.reference, customer, minutes: config.paperworkMinutes });
  }
  if (location) { const trip = await travel(location, depot); tasks.push({ kind: "DRIVING", label: "Return to depot", address: depot, minutes: trip.minutes, miles: trip.miles }); }
  const result = planDuty(automatic.review, tasks);
  if (heavy && !commercialOnly) warnings.push("Journey times are estimates, not verified HGV navigation. Use vehicle-appropriate route checks; no physical dimensions or road clearances are inferred.");
  const issue: PaperIssue = { id: randomUUID(), fingerprint, depot, jobs, returnEstimated, warnings: [...new Set([...warnings, ...automatic.issues.map(i => i.message), ...result.issues.map(i => i.message)])], issuedAt: new Date().toISOString(),
    plan: { ...result, id: randomUUID(), driverId, driverName: context.driver.name, day, vehicleId: vehicle.id, vehicleCategory: vehicle.vehicleType, registration: vehicle.registration || vehicle.name, config, fingerprint, reviewRevision: 0, hoursSource: "SYSTEM", hoursSnapshot: automatic.review, bookingVersions: context.jobs.map(j => ({ id: j.id, updatedAt: j.updatedAt.toISOString(), driverId: j.driverId })), routing: commercialOnly ? "Booked shift with planned breaks; stop and return timings completed on paper" : "Google journey estimates + 15% contingency; includes return to depot" } };
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Driver" WHERE "id" = ${driverId} FOR UPDATE`;
    const latest = await tx.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ISSUE:${driverId}:${day}` } });
    if ((latest?.payload as unknown as PaperIssue | undefined)?.fingerprint === fingerprint) return latest!.payload as unknown as PaperIssue;
    if (await tx.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ACTUAL:${driverId}:${day}` } })) throw new DriverPortalError(409, "The returned sheet was completed while this pack was preparing. Reload its preserved original.");
    for (const job of context.jobs) { const fresh = await tx.booking.findUniqueOrThrow({ where: { id: job.id } }); if (fresh.driverId !== driverId || fresh.vehicleId !== job.vehicleId || +fresh.updatedAt !== +job.updatedAt) throw new DriverPortalError(409, "An assignment changed. Prepare a fresh personalised pack."); }
    await tx.driverOfficeRecord.upsert({ where: { recordKey: `PAPER_ISSUE:${driverId}:${day}` }, create: { kind: "PAPER_ISSUE", recordKey: `PAPER_ISSUE:${driverId}:${day}`, driverId, createdBy: actor, payload: jsonValue(issue) }, update: { payload: jsonValue(issue), revision: { increment: 1 } } });
    await tx.driverOfficeRecord.create({ data: { kind: "PAPER_ISSUE_VERSION", recordKey: `paper-issue:${issue.id}`, driverId, createdBy: actor, payload: jsonValue(issue) } });
    return issue;
  });
}

const iso = z.string().datetime({ offset: true });
export const paperActualSchema = z.object({ issueId: z.string().min(1), revision: z.number().int().min(0), scanId: z.string().min(1), actualStart: iso, actualFinish: iso,
  activities: z.array(z.object({ kind: z.enum(["DRIVING", "OTHER_WORK", "WORK", "BREAK", "REST", "POA"]), startsAt: iso, endsAt: iso })).min(1).max(150),
  stops: z.array(z.object({ bookingId: z.string(), label: z.string().min(1).max(100), address: z.string().min(5).max(500), arrival: iso, departure: iso })).max(100),
  fields: z.object({ odoStart: z.string().regex(/^\d{1,8}$/), odoEnd: z.string().regex(/^\d{1,8}$/), fuel: z.string().min(1).max(100), adBlue: z.string().min(1).max(100), fuelDrawn: z.string().min(1).max(100), adBlueDrawn: z.string().min(1).max(100), trailer: z.string().max(100).default(""), trailerEnd: z.string().max(100).default(""), transportContact: z.string().max(100).default(""), notes: z.string().max(2000).default("") }),
  signedOnPaper: z.literal(true), checkSignedOnPaper: z.literal(true), returnedToDepot: z.literal(true), reason: z.string().trim().min(5).max(1000),
});
export type PaperActual = z.infer<typeof paperActualSchema>;
export function validatePaperActual(input: PaperActual, issue: PaperIssue) {
  const start = Date.parse(input.actualStart), finish = Date.parse(input.actualFinish);
  if (finish <= start || finish - start > 24 * 3600000 || ukDateKey(new Date(start)) !== issue.plan.day || finish > Date.now() + minute) throw new DriverPortalError(400, "Enter the actual duty start and finish, including the return to depot, on the issued duty date.");
  if (Number(input.fields.odoEnd) < Number(input.fields.odoStart)) throw new DriverPortalError(400, "End mileage cannot be below start mileage.");
  let through = start;
  for (const a of input.activities) { if (Date.parse(a.startsAt) !== through || Date.parse(a.endsAt) <= through || Date.parse(a.endsAt) > finish) throw new DriverPortalError(400, "Actual activities must cover the full duty in order, without gaps or overlaps. Record the return journey too."); through = Date.parse(a.endsAt); }
  if (through !== finish) throw new DriverPortalError(400, "Actual activities must run through the recorded depot return / duty finish.");
  for (const stop of input.stops) { if (!issue.jobs.some(j => j.id === stop.bookingId) || Date.parse(stop.arrival) < start || Date.parse(stop.departure) < Date.parse(stop.arrival) || Date.parse(stop.departure) > finish) throw new DriverPortalError(400, "Check each stop's booking and actual arrival/departure times."); }
  for (const job of issue.jobs.filter(j => !j.commercial)) for (const stop of job.stops) if (!input.stops.some(s => s.bookingId === job.id && s.address.trim().toLowerCase() === stop.address.trim().toLowerCase())) throw new DriverPortalError(400, `${job.reference}: enter actual arrival/departure times for every booked stop.`);
}

export async function savePaperActual(tx: Prisma.TransactionClient, driverId: string, day: string, input: PaperActual, actor: { id: string; name: string }) {
  await tx.$queryRaw`SELECT "id" FROM "Driver" WHERE "id" = ${driverId} FOR UPDATE`;
  const record = await tx.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ISSUE:${driverId}:${day}` } }), issue = record?.payload as unknown as PaperIssue | undefined;
  if (!issue || issue.id !== input.issueId) throw new DriverPortalError(409, "The issued pack changed. Reload and use the correct signed sheet.");
  validatePaperActual(input, issue);
  const key = `PAPER_ACTUAL:${driverId}:${day}`, previous = await tx.driverOfficeRecord.findUnique({ where: { recordKey: key } });
  if ((previous?.revision || 0) !== input.revision) throw new DriverPortalError(409, "Another user changed this completed sheet. Reload before saving.");
  const scan = await tx.driverOfficeRecord.findFirst({ where: { id: input.scanId, kind: "PAPER_FILE", driverId } });
  if (!scan) throw new DriverPortalError(400, "Attach the signed original uploaded for this driver.");
  for (const job of issue.plan.bookingVersions) { const fresh = await tx.booking.findUniqueOrThrow({ where: { id: job.id } }); if (fresh.driverId !== driverId || fresh.vehicleId !== issue.plan.vehicleId) throw new DriverPortalError(409, "The driver/vehicle assignment changed. Match the returned paper to its actual assignment first."); }
  const shifts = await tx.driverShift.findMany({ where: { driverId, startedAt: { gte: ukMidnight(day), lt: ukMidnight(new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) } }, include: { activities: { where: { active: true } } } });
  if (shifts.length > 1) throw new DriverPortalError(409, "This duty has multiple clock-in sessions. Reconcile those recorded sessions before entering a single returned paper shift.");
  const collision = await tx.driverShift.findFirst({ where: { driverId, ...(shifts[0] ? { id: { not: shifts[0].id } } : {}), startedAt: { lt: new Date(input.actualFinish) }, OR: [{ endedAt: null }, { endedAt: { gt: new Date(input.actualStart) } }] } });
  if (collision) throw new DriverPortalError(409, "The actual paper duty overlaps another recorded shift.");
  const data = { startedAt: new Date(input.actualStart), endedAt: new Date(input.actualFinish), vehicleAtStartId: issue.plan.vehicleId, source: "OFFICE_PAPER" };
  const shift = shifts[0] ? await tx.driverShift.update({ where: { id: shifts[0].id }, data: { ...data, revision: { increment: 1 } } }) : await tx.driverShift.create({ data: { driverId, ...data } });
  if (shifts[0]) { await tx.driverShiftAmendment.create({ data: { shiftId: shift.id, adminId: actor.id, reason: input.reason, before: jsonValue(shifts[0]), after: jsonValue({ ...data, scanId: input.scanId, activities: input.activities }) } }); await tx.driverShiftActivity.updateMany({ where: { shiftId: shift.id, active: true }, data: { active: false } }); }
  await tx.driverShiftActivity.createMany({ data: input.activities.map(a => ({ shiftId: shift.id, kind: a.kind, startedAt: new Date(a.startsAt), endedAt: new Date(a.endsAt) })) });
  const totals = activityTotals(input.activities.map(a => ({ kind: a.kind, startedAt: a.startsAt, endedAt: a.endsAt })));
  const checked = planDuty({ ...issue.plan.hoursSnapshot!, dutyStart: input.actualStart }, input.activities.map(a => ({ kind: (a.kind === "WORK" ? "DRIVING" : a.kind === "REST" ? "BREAK" : a.kind) as "DRIVING" | "OTHER_WORK" | "BREAK" | "POA", label: `Recorded on signed paper: ${a.kind}`, address: "", minutes: (Date.parse(a.endsAt) - Date.parse(a.startsAt)) / minute, actual: true })));
  const payload = { ...input, completed: true, source: "PAPER", enteredBy: actor.name, enteredAt: new Date().toISOString(), shiftId: shift.id, shiftRevision: shift.revision, totals, complianceIssues: checked.issues };
  await tx.driverOfficeRecord.upsert({ where: { recordKey: key }, create: { kind: "PAPER_ACTUAL", recordKey: key, driverId, createdBy: actor.id, payload: jsonValue(payload) }, update: { payload: jsonValue(payload), revision: { increment: 1 } } });
  await tx.driverOfficeRecord.create({ data: { kind: "PAPER_ACTUAL_VERSION", recordKey: `paper-actual:${randomUUID()}`, driverId, createdBy: actor.id, payload: jsonValue(payload) } });
  for (const [kind, value] of [["DUTY_FIELDS", input.fields], ["DUTY_TIMESHEET", { status: "PAPER_COMPLETED", source: "PAPER", signedOnPaper: true, paperScanId: input.scanId, signedBy: issue.plan.driverName, actualStart: input.actualStart, actualFinish: input.actualFinish, totals, shiftId: shift.id, shiftRevision: shift.revision, comments: input.fields.notes }]] as const) {
    await tx.driverOfficeRecord.upsert({ where: { recordKey: `${kind}:${driverId}:${day}` }, create: { kind, recordKey: `${kind}:${driverId}:${day}`, driverId, createdBy: actor.id, payload: jsonValue(value) }, update: { payload: jsonValue(value), revision: { increment: 1 } } });
  }
  // This entry records attendance only. Booking/POD, invoices and payroll keep their existing flows.
  const open = await tx.driverShift.count({ where: { driverId, endedAt: null } });
  if (!open) await tx.driver.update({ where: { id: driverId }, data: { portalOnDuty: false } });
  return payload;
}
