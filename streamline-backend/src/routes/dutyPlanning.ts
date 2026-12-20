import { paperDutyRouter } from "./paperDuty";
import { loadUnfinishedShifts } from "../lib/unfinishedDriverShifts";
import express from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireStaff } from "../lib/adminAccess";
import { authenticateDriver, DriverPortalError, text, ukDateKey } from "../lib/driverPortal";
import { assertPlan, fleetTransaction, staffActor } from "../lib/fleetOperations";
import { jsonValue } from "../lib/driverOfficeRules";
import { approvePreparedDuty, storeDuty, dutyContext, dutyConfigSchema, hoursReviewSchema, prepareDuty, readDuty, savePreview, validDay, type DutyPlan } from "../lib/dutyPlanning";
import { loadDutySetup, vehicleSettings } from "../lib/dutySetup";
import { activityTotals, clock, elapsed, preUsePdf, routeFormPdf, signature, timeFormPdf } from "../lib/dutyForms";
import { pdfResult } from "../lib/operationalSheets";
import { ukMidnight, weekKey } from "../lib/driverPayroll";
import { hgvCheckFormPdf } from "../lib/hgvCheckForm";

export const adminDutyRouter = express.Router(), driverDutyRouter = express.Router();
const wrap = (handler: (req: express.Request, res: express.Response) => Promise<void>): express.RequestHandler => async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { await handler(req, res); } catch (e) {
    const status = e instanceof DriverPortalError ? e.status : e instanceof z.ZodError ? 400 : e instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(e.code) ? 409 : 500;
    if (status === 500) console.error("Duty planning failed", e);
    res.status(status).json({ error: e instanceof DriverPortalError ? e.message : e instanceof z.ZodError ? e.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ") : status === 409 ? "Duty changed. Refresh before retrying." : "Unable to confirm duty update. Refresh before retrying." });
  }
};
adminDutyRouter.use(async (req, res, next) => { try { res.locals.admin = await requireStaff(req, req.method === "GET" ? ["SUPER_ADMIN", "OFFICE_MANAGER", "DISPATCHER", "ACCOUNTS", "READ_ONLY"] : ["SUPER_ADMIN", "OFFICE_MANAGER", "DISPATCHER"]); next(); } catch (e) { res.status(e instanceof DriverPortalError ? e.status : 500).json({ error: e instanceof Error ? e.message : "Staff access denied." }); } });
driverDutyRouter.use(async (req, res, next) => { try { const driver = await authenticateDriver(req.headers.authorization); if (!driver) throw new DriverPortalError(401, "Sign in to the driver portal."); res.locals.driver = driver; next(); } catch (e) { res.status(e instanceof DriverPortalError ? e.status : 500).json({ error: "Driver sign-in required." }); } });
const owner = (req: express.Request, res: express.Response, admin: boolean) => admin ? text(req.params.driverId, 100) : res.locals.driver.id as string;
const dayOf = (req: express.Request) => validDay(text(req.query.date || req.body?.date, 10) || ukDateKey());

adminDutyRouter.get("/check-templates/:kind", wrap(async (req, res) => {
  const kind = req.params.kind;
  if (kind !== "rigid" && kind !== "class1") throw new DriverPortalError(400, "Choose the rigid or Class 1 checksheet.");
  res.json(pdfResult(kind === "rigid" ? "Rigid-7.5T-Class-2-C-checksheet.pdf" : "Heavy-goods-vehicle-Class-1-CE-checksheet.pdf", await hgvCheckFormPdf({ driver: "", category: kind === "rigid" ? "7.5T" : "Class 1 (C+E)", items: [], vehicles: [] }, kind)));
}));

adminDutyRouter.use("/:driverId/paper", paperDutyRouter);

adminDutyRouter.get("/:driverId/context", wrap(async (req, res) => {
  const day = dayOf(req), context = await dutyContext(prisma, text(req.params.driverId, 100), day, text(req.query.bookingId, 100) || undefined);
  const setup = await loadDutySetup(prisma, context, day);
  res.json({ driver: { id: context.driver.id, name: context.driver.name, vehicle: context.driver.vehicle }, review: context.review, plan: context.existing, ...setup, shifts: context.shifts });
}));
adminDutyRouter.post("/:driverId/settings", wrap(async (req, res) => {
  const driverId = text(req.params.driverId, 100), config = dutyConfigSchema.parse(req.body.config), admin = res.locals.admin;
  if (!config.originConfirmed || !config.regionConfirmed || !config.standardSingleDriver) throw new DriverPortalError(400, "Confirm the duty start address, Great Britain scope and single-driver operation before remembering these settings.");
  await fleetTransaction(staffActor(admin), "Save reusable duty route settings", async tx => {
    const driver = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    if (!driver.vehicleId || driver.vehicleId !== req.body.vehicleId) throw new DriverPortalError(409, "Assigned vehicle changed. Reload the route settings.");
    for (const [recordKey, payload] of [[`DUTY_VEHICLE_SETTINGS:${driver.vehicleId}`, vehicleSettings(config)], [`DUTY_DRIVER_SETTINGS:${driverId}`, { origin: config.origin, returnAddress: config.returnAddress, originConfirmed: true, regionConfirmed: config.regionConfirmed, standardSingleDriver: config.standardSingleDriver }]] as const) {
      await tx.driverOfficeRecord.upsert({ where: { recordKey }, create: { kind: "DUTY_SETTINGS", recordKey, driverId, createdBy: admin.id, payload: jsonValue(payload) }, update: { payload: jsonValue(payload), revision: { increment: 1 } } });
    }
  }); res.json({ success: true });
}));
adminDutyRouter.post("/:driverId/review", wrap(async (req, res) => {
  const admin = res.locals.admin;
  if (!["SUPER_ADMIN", "OFFICE_MANAGER"].includes(admin.role)) throw new DriverPortalError(403, "A manager must verify hours history and agreements.");
  const checked = hoursReviewSchema.safeParse(req.body.review);
  if (!checked.success) throw new DriverPortalError(400, checked.error.issues.map(i => i.message).join(" "));
  const parsed = checked.data, day = validDay(ukDateKey(new Date(parsed.dutyStart))), driverId = text(req.params.driverId, 100);
  if (Date.parse(parsed.referenceUntil) <= Date.parse(parsed.referenceFrom) || Math.abs(Date.parse(parsed.referenceUntil) - Date.parse(parsed.referenceFrom) - parsed.referenceWeeks * 7 * 86400000) > 3600000) throw new DriverPortalError(400, "Set a complete reference period matching the reviewed weeks (allowing the UK clock change).");
  if ((parsed.referenceWeeks === 26 || parsed.nightAgreementLimitMinutes || parsed.optOut48) && !parsed.agreementReference.trim()) throw new DriverPortalError(400, "Record the applicable signed agreement / opt-out reference.");
  if (parsed.regime !== "GB_DOMESTIC" && parsed.optOut48) throw new DriverPortalError(400, "The road transport 48-hour average cannot be opted out of.");
  const review = { ...parsed, reviewedBy: admin.name, reviewedAt: new Date().toISOString() };
  await fleetTransaction(staffActor(admin), "Verify duty hours and external history", async tx => {
    await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    const recordKey = `HOURS_REVIEW:${driverId}:${day}`, existing = await tx.driverOfficeRecord.findUnique({ where: { recordKey } });
    if ((existing?.revision || 0) !== req.body.revision) throw new DriverPortalError(409, "Hours review changed. Reload before saving.");
    await tx.driverOfficeRecord.upsert({ where: { recordKey }, create: { kind: "HOURS_REVIEW", recordKey, driverId, createdBy: admin.id, payload: jsonValue(review) }, update: { payload: jsonValue(review), revision: { increment: 1 } } });
    await tx.driverOfficeRecord.create({ data: { kind: "HOURS_REVIEW_VERSION", recordKey: `hours-review:${crypto.randomUUID()}`, driverId, createdBy: admin.id, payload: jsonValue(review) } });
  });
  res.json({ success: true });
}));
adminDutyRouter.post("/:driverId/preview", wrap(async (req, res) => {
  const driverId = text(req.params.driverId, 100), day = dayOf(req), bookingId = text(req.body.bookingId, 100) || undefined;
  const context = await dutyContext(prisma, driverId, day, bookingId);
  const setup = await loadDutySetup(prisma, context, day, dutyConfigSchema.parse(req.body.config));
  const { plan } = await prepareDuty(driverId, day, bookingId, req.body.config, setup?.draftReview);
  await savePreview(plan, res.locals.admin.id, bookingId);
  const canSave = !bookingId && !plan.issues.length;
  if (canSave) { await saveCalculatedDuty(driverId, plan.id, {}, res.locals.admin); plan.status = "READY"; plan.confirmedBy = "System — automatic hours check"; }
  res.json({ plan, saved: canSave, suggestedReview: setup.draftReview });
}));
adminDutyRouter.get("/:driverId/preview/:previewId/pdf", wrap(async (req, res) => {
  const driverId = text(req.params.driverId, 100);
  const record = await prisma.driverOfficeRecord.findFirst({ where: { recordKey: `duty-preview:${text(req.params.previewId, 100)}`, driverId, kind: "DUTY_PREVIEW" } });
  if (!record) throw new DriverPortalError(404, "Route preview not found.");
  const plan = record.payload as unknown as DutyPlan;
  res.json(pdfResult(`DRAFT-route-${plan.day}.pdf`, await routeFormPdf(plan, { jobs: [] }, { draft: "true", notes: "DRAFT — NOT APPROVED FOR DISPATCH. Recalculate and resolve all issues before approval. " + plan.issues.map(i => i.message).join(" ") })));
}));
async function saveCalculatedDuty(driverId: string, previewId: unknown, safeBreaks: unknown, admin: { id: string; name: string; role: string }) {
  await fleetTransaction(staffActor(admin), "Confirm updated driver duty route", async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Driver" WHERE "id" = ${driverId} FOR UPDATE`;
    const driver = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    const plan = await approvePreparedDuty(tx, driverId, undefined, driver.vehicleId || "", previewId, safeBreaks, admin.name);
    for (const version of plan.bookingVersions) {
      const b = await tx.booking.findUniqueOrThrow({ where: { id: version.id } });
      if (b.driverId !== driverId) throw new DriverPortalError(409, "An assignment changed. Recalculate the duty.");
      if (["COMPLETED", "CANCELLED", "EXPIRED"].includes(b.status)) continue;
      const rows = plan.rows.filter(r => r.bookingId === b.id); if (!rows.length) continue;
      const start = b.driverJourneyStartedAt && b.estimatedStartTime ? b.estimatedStartTime : new Date(rows[0].startsAt), end = new Date(rows[rows.length - 1].endsAt);
      await assertPlan(tx, { bookingId: b.id, quoteId: b.quoteId, driverId, vehicleId: b.vehicleId!, startsAt: start, endsAt: b.commercialAllocation ? new Date(+end + 3 * 3600000) : end });
      await tx.booking.update({ where: { id: b.id }, data: { estimatedStartTime: start, estimatedEndTime: end, vehicleAvailableAt: b.commercialAllocation ? new Date(+end + 3 * 3600000) : end } });
      await tx.vehicleReservation.updateMany({ where: { bookingId: b.id, status: "CONFIRMED" }, data: { reservedFrom: start, reservedUntil: end } });
    }
    await storeDuty(tx, plan, admin.id);
    await tx.driverPortalNotification.create({ data: { driverId, dedupeKey: `duty-update:${plan.id}`, title: "Route sheet updated", body: `Dispatch updated your duty for ${plan.day}. Open Your work to review the new plan.` } });
  });
}
adminDutyRouter.post("/:driverId/confirm", wrap(async (req, res) => {
  await saveCalculatedDuty(text(req.params.driverId, 100), req.body.previewId, req.body.safeBreaks, res.locals.admin);
  res.json({ success: true });
}));

async function read(req: express.Request, res: express.Response, admin: boolean) {
  const driverId = owner(req, res, admin), day = dayOf(req), data = await readDuty(driverId, day);
  if (!admin && data.plan && data.jobs.length !== data.plan.bookingVersions.length) { data.plan = null; }
  const driver = await prisma.driver.findUniqueOrThrow({ where: { id: driverId }, select: { name: true, vehicle: { select: { vehicleType: true } } } });
  if (req.query.pdf === "route") { if (!data.plan) throw new DriverPortalError(404, "No approved duty sheet for this date."); const fields = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `DUTY_FIELDS:${driverId}:${day}` } }); res.json(pdfResult(`route-${day}.pdf`, await routeFormPdf(data.plan, data, (fields?.payload || {}) as Record<string, string>))); return; }
  if (req.query.pdf === "check") { res.json(pdfResult(`pre-use-${day}.pdf`, await preUsePdf(driver.name, driver.vehicle?.vehicleType || "Van", data.checks))); return; }
  if (req.query.pdf === "time") {
    const week = weekKey(+new Date(day)), end = new Date(Date.parse(week) + 6 * 86400000).toISOString().slice(0, 10), rows: string[][] = [], signs: string[] = [], footer: string[] = [];
    let basic = 0, timeHalf = 0, double = 0, dark = 0, awaiting = false, agency = "";
    for (let i = 0; i < 7; i++) {
      const date = new Date(Date.parse(week) + i * 86400000).toISOString().slice(0, 10), d = await readDuty(driverId, date);
      const s = (d.timesheet?.payload || {}) as { startSignature?: string; endSignature?: string; source?: string; signedOnPaper?: boolean; signedBy?: string; comments?: string; agency?: string; payBands?: { basic: number; timeHalf: number; double: number }; actualStart?: string; actualFinish?: string; totals?: { night: number } };
      if (s.payBands) { basic += s.payBands.basic; timeHalf += s.payBands.timeHalf; double += s.payBands.double; } else if (s.endSignature) awaiting = true;
      dark += s.totals?.night || 0; agency ||= s.agency || "";
      rows.push([new Date(date).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" }), date, d.plan?.registration || "", (d.fields as { trailer?: string } | null)?.trailer || "", d.plan?.id.slice(0, 8) || "", clock(d.plan?.startsAt), clock(s.actualStart), (s.startSignature || s.source === "PAPER" && s.signedOnPaper) ? s.signedBy || driver.name : "", clock(d.plan?.endsAt), clock(s.actualFinish), s.payBands ? elapsed(s.payBands.basic) : s.endSignature ? "Review" : "", s.payBands ? elapsed(s.payBands.timeHalf) : "", s.payBands ? elapsed(s.payBands.double) : "", s.totals ? elapsed(s.totals.night) : "", (s.endSignature || s.source === "PAPER" && s.signedOnPaper) ? s.signedBy || driver.name : ""]);
      if (s.source === "PAPER" && s.signedOnPaper) footer.push(`${date}: signatures are retained on the original signed paper scan.`);
      if (s.startSignature) { footer.push(`${date} start signature`); signs.push(s.startSignature); } if (s.endSignature) { footer.push(`${date} finish signature`); signs.push(s.endSignature); } if (s.comments) footer.push(`${date}: ${s.comments}`);
    }
    res.json(pdfResult(`timesheet-week-ending-${end}.pdf`, await timeFormPdf(driver.name, end, agency, rows, [`Basic total ${elapsed(basic)} | Time and half ${elapsed(timeHalf)} | Double time ${elapsed(double)} | Dark 18–06 ${elapsed(dark)}${awaiting ? " | Some pay bands await office review" : ""}`, ...footer, "Pay bands require office approval against the agreed pay policy; these do not change invoices or payroll."], signs))); return;
  }
  const unfinished = (await loadUnfinishedShifts(prisma, [driverId]))[driverId] || [];
  for (const shift of unfinished) data.notices.push(`Unfinished shift (${shift.date}): ${shift.missing.join("; ")}. Another shift cannot be assigned until completed.`);
  const signed = data.timesheet?.payload as Record<string, unknown> | undefined;
  const versions = signed?.shiftVersions as { id: string; revision: number }[] | undefined;
  const dayShifts = data.shifts.filter(s => ukDateKey(s.startedAt) === day);
  const requiresResign = !!signed?.endSignature && (versions ? versions.length !== dayShifts.length || dayShifts.some(s => !versions.some(v => v.id === s.id && v.revision === s.revision)) : dayShifts.length !== 1 || dayShifts[0]?.id !== signed.shiftId || dayShifts[0]?.revision !== signed.shiftRevision);
  const paperIssued = !!await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ISSUE:${driverId}:${day}` } });
  res.json({ ...data, paperIssued, timesheet: data.timesheet ? { ...data.timesheet, payload: { ...signed, requiresResign } } : null, driverName: driver.name, unfinishedShifts: unfinished });
}
adminDutyRouter.get("/:driverId/sheet", wrap(async (req, res) => read(req, res, true)));
driverDutyRouter.get("/sheet", wrap(async (req, res) => read(req, res, false)));
driverDutyRouter.get("/history", wrap(async (_req, res) => { res.json({ records: await prisma.driverOfficeRecord.findMany({ where: { driverId: res.locals.driver.id, kind: "DUTY_TIMESHEET" }, orderBy: { recordKey: "desc" }, take: 104 }) }); }));

driverDutyRouter.post("/fields", wrap(async (req, res) => {
  const driverId = res.locals.driver.id, date = dayOf(req);
  const fields = z.object({ trailer: z.string().max(100), trailerEnd: z.string().max(100).default(""), odoStart: z.string().regex(/^\d{0,8}$/), odoEnd: z.string().regex(/^\d{0,8}$/), fuel: z.string().max(100), adBlue: z.string().max(100), fuelDrawn: z.string().max(100), adBlueDrawn: z.string().max(100), transportContact: z.string().max(100), notes: z.string().max(2000) }).parse(req.body.fields);
  if (fields.odoEnd && fields.odoStart && Number(fields.odoEnd) < Number(fields.odoStart)) throw new DriverPortalError(400, "End mileage cannot be below start mileage.");
  await fleetTransaction({ label: res.locals.driver.name }, "Save driver route readings", async tx => {
    if (!await tx.driverOfficeRecord.count({ where: { recordKey: `DUTY_PLAN:${driverId}:${date}`, driverId } })) throw new DriverPortalError(404, "Duty sheet not found.");
    const recordKey = `DUTY_FIELDS:${driverId}:${date}`;
    await tx.driverOfficeRecord.upsert({ where: { recordKey }, create: { kind: "DUTY_FIELDS", recordKey, driverId, createdBy: driverId, payload: jsonValue(fields) }, update: { payload: jsonValue(fields), revision: { increment: 1 } } });
  }); res.json({ success: true });
}));
driverDutyRouter.post("/sign", wrap(async (req, res) => {
  const driverId = res.locals.driver.id, day = dayOf(req), stage = z.enum(["start", "finish"]).parse(req.body.stage), image = signature(req.body.signature);
  const revision = z.number().int().min(0).parse(req.body.revision);
  await fleetTransaction({ label: res.locals.driver.name }, "Driver timesheet signature", async tx => {
    const recordKey = `DUTY_TIMESHEET:${driverId}:${day}`, current = await tx.driverOfficeRecord.findUnique({ where: { recordKey } });
    const saved = (current?.payload || {}) as Record<string, unknown>;
    if (saved[`${stage}Signature`] === image) return;
    if (current?.revision !== revision && !(!current && revision === 0)) throw new DriverPortalError(409, "Timesheet changed. Reload before signing.");
    if (stage === "start" && saved.startSignature) throw new DriverPortalError(409, "The start signature is already recorded.");
    const plan = await tx.driverOfficeRecord.findUnique({ where: { recordKey: `DUTY_PLAN:${driverId}:${day}` } });
    if (!plan) throw new DriverPortalError(409, "Dispatch must prepare the duty sheet first.");
    const p = plan.payload as unknown as DutyPlan;
    const shifts = await tx.driverShift.findMany({ where: { driverId, startedAt: { gte: ukMidnight(day), lt: new Date(+ukMidnight(day) + 26 * 3600000) } }, include: { activities: { where: { active: true }, orderBy: { startedAt: "asc" } } }, orderBy: { startedAt: "asc" } });
    const dutyShifts = shifts.filter(s => ukDateKey(s.startedAt) === day);
    const shift = dutyShifts[0];
    if (!shift) throw new DriverPortalError(409, "Clock in before signing the start of your duty.");
    if (stage === "finish" && (!saved.startSignature || dutyShifts.some(s => !s.endedAt))) throw new DriverPortalError(409, "Sign the start, complete your work and clock out before signing the finish.");
    if (saved.endSignature) {
      const versions = saved.shiftVersions as { id: string; revision: number }[] | undefined;
      const unchanged = versions ? versions.length === dutyShifts.length && dutyShifts.every(s => versions.some(v => v.id === s.id && v.revision === s.revision)) : dutyShifts.length === 1 && saved.shiftId === shift.id && saved.shiftRevision === shift.revision;
      if (unchanged || stage !== "finish") throw new DriverPortalError(409, "The completed timesheet is already signed for these recorded hours.");
      await tx.driverOfficeRecord.create({ data: { kind: "DUTY_SIGNATURE_VERSION", recordKey: `signed-time:${crypto.randomUUID()}`, driverId, createdBy: driverId, payload: jsonValue(saved) } });
    }
    // Late signatures retain their actual signing timestamp; recorded clock-in/out times are never rewritten.
    const now = new Date().toISOString(), payload = { ...saved, date: day, driverName: res.locals.driver.name, signedBy: res.locals.driver.name, planId: p.id, shiftId: shift.id, shiftRevision: shift.revision, shiftVersions: dutyShifts.map(s => ({ id: s.id, revision: s.revision })), ...(stage === "start" && shift.endedAt ? { startSignedLate: true } : {}),
      [`${stage}Signature`]: image, [`${stage}SignedAt`]: now, actualStart: shift.startedAt.toISOString(), actualFinish: dutyShifts.every(s => s.endedAt) ? new Date(Math.max(...dutyShifts.map(s => +s.endedAt!))).toISOString() : null, totals: activityTotals(dutyShifts.flatMap(s => s.activities)), comments: text(req.body.comments, 2000), agency: text(req.body.agency, 200) || String(saved.agency || ""), status: stage === "finish" ? "AWAITING_OFFICE" : "IN_PROGRESS" };
    await tx.driverOfficeRecord.upsert({ where: { recordKey }, create: { kind: "DUTY_TIMESHEET", recordKey, driverId, createdBy: driverId, payload: jsonValue(payload) }, update: { payload: jsonValue(payload), revision: { increment: 1 } } });
  }); res.json({ success: true });
}));
adminDutyRouter.post("/:driverId/timesheet-review", wrap(async (req, res) => {
  if (!["SUPER_ADMIN", "OFFICE_MANAGER"].includes(res.locals.admin.role)) throw new DriverPortalError(403, "A manager must review pay bands.");
  const bands = z.object({ basic: z.number().int().min(0).max(1440), timeHalf: z.number().int().min(0).max(1440), double: z.number().int().min(0).max(1440), reason: z.string().min(10).max(2000) }).parse(req.body.payBands);
  await fleetTransaction(staffActor(res.locals.admin), bands.reason, async tx => {
    const row = await tx.driverOfficeRecord.findUniqueOrThrow({ where: { recordKey: `DUTY_TIMESHEET:${text(req.params.driverId, 100)}:${dayOf(req)}` } });
    if (row.revision !== req.body.revision) throw new DriverPortalError(409, "Timesheet changed. Refresh before approving.");
    const p = row.payload as { endSignature?: string; shiftId: string; shiftRevision: number; totals: { working: number }; [k: string]: unknown };
    if (!p.endSignature && !(p.source === "PAPER" && p.signedOnPaper && p.paperScanId)) throw new DriverPortalError(409, "Driver must sign the completed timesheet first.");
    const shift = await tx.driverShift.findUniqueOrThrow({ where: { id: p.shiftId } });
    if (shift.revision !== p.shiftRevision) throw new DriverPortalError(409, "Actual hours were amended. A fresh driver review is required.");
    if (bands.basic + bands.timeHalf + bands.double !== Math.round(p.totals.working)) throw new DriverPortalError(400, "Pay band minutes must equal recorded working minutes. Paid breaks/allowances remain in the existing pay-policy flow.");
    await tx.driverOfficeRecord.update({ where: { id: row.id }, data: { payload: jsonValue({ ...p, payBands: bands, status: "REVIEWED", reviewedBy: res.locals.admin.name, reviewedAt: new Date().toISOString() }), revision: { increment: 1 } } });
  }); res.json({ success: true });
}));
