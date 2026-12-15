import { createHash, randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./prisma";
import { DriverPortalError, ukDateKey, drops, dropAddress } from "./driverPortal";
import { jsonValue, profileGroups } from "./driverOfficeRules";
import { getReservationWindow } from "./reservationWindow";
import { geocodeGoogleAddress, calculateGoogleRoute } from "./googleMaps";
import { planDuty, type HoursReview, type DutyRow } from "./dutyRules";
import { dutyWeek, rollingNightExcess } from "./dutyRules";
import { automaticDutyHours } from "./automaticDutyHours";

const iso = z.string().datetime({ offset: true });
const minutes = z.number().int().min(0).max(1000000);
export const hoursReviewSchema = z.object({
  dutyStart: iso, region: z.enum(["GB", "NI"]), regime: z.enum(["GB_DOMESTIC", "ASSIMILATED", "MIXED", "SPECIAL"]),
  previousRestEnd: iso, previousRestMinutes: minutes, weeklyRestDeadline: iso, lastWeeklyRestEnd: iso,
  dailyRestMinutes: z.union([z.literal(540), z.literal(660)]).default(660), reducedDailyRestsUsed: z.number().int().min(0).max(3).default(0),
  currentWeekDriving: minutes, previousWeekDriving: minutes, currentWeekWork: minutes,
  referenceWeeks: z.union([z.literal(17), z.literal(26)]), referenceWorkMinutes: minutes, referenceRemainingMinutes: minutes,
  referenceFrom: iso, referenceUntil: iso, optOut48: z.boolean(), tenHourDaysUsed: z.number().int().min(0).max(2), allowTenHourDriving: z.boolean(),
  nightAgreementLimitMinutes: z.number().int().min(600).max(900).nullable(), agreementReference: z.string().max(1000),
  historyConfirmed: z.boolean().refine(v => v, "Confirm that the driver's prior work, driving and rest history has been checked."),
  externalWorkConfirmed: z.boolean().refine(v => v, "Confirm that work for other employers and leave adjustments have been included."),
  restCompensationConfirmed: z.boolean().refine(v => v, "Confirm that weekly rest and any compensation have been checked."),
  notes: z.string().min(10, "Add a short review note explaining which records were checked (at least 10 characters).").max(4000),
  externalWorkJson: z.string().max(20000).default("[]").refine(s => { try { return externalIntervals.safeParse(JSON.parse(s || "[]")).success; } catch { return false; } }, "Enter external work as an array of ISO startsAt/endsAt intervals, or [] if none."),
});
export const externalIntervals = z.array(z.object({ startsAt: iso, endsAt: iso }).refine(s => Date.parse(s.endsAt) > Date.parse(s.startsAt), "External work must have a positive duration.")).max(100);
export const dutyConfigSchema = z.object({
  origin: z.string().min(5).max(500), returnAddress: z.string().max(500), checkMinutes: z.number().int().min(10).max(120),
  originConfirmed: z.boolean().default(false),
  loadingMinutes: z.number().int().min(1).max(240), unloadingMinutes: z.number().int().min(1).max(240), paperworkMinutes: z.number().int().min(1).max(120),
  regionConfirmed: z.boolean(), standardSingleDriver: z.boolean(),
  vehicleWeightKg: z.number().int().min(500).max(60000), trailerWeightKg: z.number().int().min(0).max(60000), zeroEmission: z.boolean(),
  heightCm: z.number().min(100).max(600), widthCm: z.number().min(100).max(400), lengthCm: z.number().min(100).max(3000),
  journeyBufferPercent: z.number().int().min(0).max(100).default(15),
  weightPerAxleKg: z.number().int().min(0).max(30000).default(0), axleCount: z.number().int().min(2).max(12).default(2),
  routeStops: z.record(z.string(), z.array(z.object({ address: z.string().min(5).max(500), label: z.string().min(1).max(100), minutes: z.number().int().min(1).max(240) })).min(2).max(100)).default({}),
});
export type DutyConfig = z.infer<typeof dutyConfigSchema>;
const key = (driverId: string, day: string, kind: string) => `${kind}:${driverId}:${day}`;
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export const validDay = (day: string) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) throw new DriverPortalError(400, "Choose a valid duty date."); return day; };
const includes = { quote: true, vehicle: true, user: { select: { id: true, name: true, companyName: true, accountNumber: true } }, driverStops: { orderBy: { sequence: "asc" as const } } };
type Job = Prisma.BookingGetPayload<{ include: typeof includes }>;
export function collectionWindowBounds(date: Date, value: string) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)\s*[-–]\s*([01]\d|2[0-4]):([0-5]\d)$/.exec(value);
  if (!match || match[3] === "24" && match[4] !== "00") throw new DriverPortalError(409, "Set a valid collection start/end window before planning.");
  const day = date.toISOString().slice(0, 10), start = `${match[1]}:${match[2]}`, end = `${match[3] === "24" ? "00" : match[3]}:${match[4]}`;
  const reservedFrom = getReservationWindow(day, `${start}-${start}`).reservedFrom;
  let endDay = day;
  if (match[3] === "24" || end <= start) endDay = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
  const reservedUntil = getReservationWindow(endDay, `${end}-${end}`).reservedFrom;
  return { reservedFrom, reservedUntil };
}
export type DutyPlan = ReturnType<typeof planDuty> & { id: string; driverId: string; driverName: string; day: string; vehicleId: string; registration: string; config: DutyConfig; fingerprint: string; reviewRevision: number; bookingVersions: Array<{ id: string; updatedAt: string; driverId: string | null }>; assignedWindows?: Array<{ id: string; start: string | null; end: string | null; vehicleId: string | null }>; routing: string; confirmedBy?: string; confirmedAt?: string; safeBreaks?: Record<string, string>; hoursSnapshot?: HoursReview; hoursSource?: "SYSTEM" };
export async function dutyContext(db: Prisma.TransactionClient | typeof prisma, driverId: string, day: string, candidateId?: string) {
  validDay(day);
  const driver = await db.driver.findUniqueOrThrow({ where: { id: driverId }, include: { vehicle: true } });
  const review = await db.driverOfficeRecord.findUnique({ where: { recordKey: key(driverId, day, "HOURS_REVIEW") } });
  const jobs = await db.booking.findMany({ where: { archivedCustomerId: null, status: { in: ["CONFIRMED", "ASSIGNED", "IN_PROGRESS", "COMPLETED"] }, OR: [
    { driverId, collectionDate: { gte: new Date(day + "T00:00:00Z"), lt: new Date(Date.parse(day) + 86400000) } }, ...(candidateId ? [{ id: candidateId }] : []),
  ] }, include: includes, orderBy: [{ estimatedStartTime: "asc" }, { collectionDate: "asc" }, { id: "asc" }], take: 101 });
  if (jobs.length > 100) throw new DriverPortalError(400, "Split this duty into a shorter plan.");
  // Include adjoining jobs: a preceding overnight duty must never disappear at midnight.
  const overlaps = await db.booking.findMany({ where: { driverId, id: { notIn: jobs.map(j => j.id) }, status: { in: ["CONFIRMED", "ASSIGNED", "IN_PROGRESS"] }, estimatedStartTime: { lt: new Date(Date.parse(day) + 2 * 86400000) }, estimatedEndTime: { gt: new Date(day) } }, select: { id: true, updatedAt: true, estimatedStartTime: true, estimatedEndTime: true } });
  const shifts = await db.driverShift.findMany({ where: { driverId, startedAt: { lt: new Date(Date.parse(day) + 2 * 86400000) }, OR: [{ endedAt: { gt: new Date(day) } }, { endedAt: null }] }, include: { activities: { where: { active: true }, orderBy: { startedAt: "asc" } } }, take: 100 });
  const priorShifts = await db.driverShift.findMany({ where: { driverId, startedAt: { lt: new Date(Date.parse(day) + 86400000) }, OR: [{ endedAt: { gt: new Date(Date.parse(day) - 86400000) } }, { endedAt: null }] }, include: { activities: { where: { active: true }, orderBy: { startedAt: "asc" } } }, take: 100 });
  const existing = await db.driverOfficeRecord.findUnique({ where: { recordKey: key(driverId, day, "DUTY_PLAN") } });
  const otherPlans = await db.driverOfficeRecord.findMany({ where: { driverId, kind: "DUTY_PLAN", recordKey: { not: key(driverId, day, "DUTY_PLAN") } }, orderBy: { recordKey: "desc" }, take: 367 });
  const paperPlans = await db.driverOfficeRecord.findMany({ where: { driverId, kind: "PAPER_ISSUE", recordKey: { not: `PAPER_ISSUE:${driverId}:${day}` } }, orderBy: { recordKey: "desc" }, take: 367 });
  for (const paper of paperPlans) { const p = (paper.payload as unknown as { plan?: DutyPlan }).plan; if (p && !otherPlans.some(r => (r.payload as unknown as DutyPlan).day === p.day)) otherPlans.push({ ...paper, payload: jsonValue(p) as Prisma.JsonValue }); }
  if (otherPlans.length >= 367) throw new DriverPortalError(409, "Archive/review old duty plans before calculating this long history.");
  const history = await db.driverShift.findMany({ where: { driverId, startedAt: { lt: new Date(Date.parse(day) + 86400000) }, OR: [{ endedAt: { gt: new Date(Date.parse(day) - 18 * 7 * 86400000) } }, { endedAt: null }] }, include: { activities: { where: { active: true }, orderBy: { startedAt: "asc" } } }, orderBy: { startedAt: "asc" }, take: 1001 });
  if (history.length > 1000) throw new DriverPortalError(409, "Too many shift records to calculate a complete duty history.");
  const fingerprint = hash({ driver: [driver.id, driver.vehicleId, driver.active, driver.status, driver.portalOnDuty, driver.licenceType, driver.licenceExpiryDate, driver.officeProfile, driver.vehicle?.updatedAt], review: [review?.revision, review?.payload], jobs, overlaps, shifts, priorShifts, history, otherPlans: otherPlans.map(p => [p.id, p.revision]) });
  return { driver, review, jobs, shifts, priorShifts, overlaps, existing, otherPlans, history, fingerprint };
}
export async function journey(from: string, to: string, config: DutyConfig, departure: string) {
  if (from.trim().toLowerCase() === to.trim().toLowerCase()) return { minutes: 0, miles: 0, routing: "same site" };
  const points = await Promise.all([from, to].map(address => geocodeGoogleAddress(address, "Duty route address")));
  const heavy = config.vehicleWeightKg + config.trailerWeightKg > 3500 || config.heightCm > 250;
  if (!process.env.HERE_ROUTING_API_KEY) {
    const route = await calculateGoogleRoute(points.map(p => p.coordinates));
    return { minutes: Math.ceil(route.durationSeconds / 60), miles: route.distanceMiles, routing: heavy ? "GOOGLE_REVIEW_REQUIRED" : "Google estimate (traffic not included)" };
  }
  const url = new URL("https://router.hereapi.com/v8/routes");
  url.search = new URLSearchParams({ apiKey: process.env.HERE_ROUTING_API_KEY, transportMode: "truck", origin: [...points[0].coordinates].reverse().join(","), destination: [...points[1].coordinates].reverse().join(","), return: "summary", departureTime: departure,
    "vehicle[grossWeight]": String(config.vehicleWeightKg + config.trailerWeightKg), "vehicle[currentWeight]": String(config.vehicleWeightKg + config.trailerWeightKg), "vehicle[height]": String(config.heightCm), "vehicle[width]": String(config.widthCm), "vehicle[length]": String(config.lengthCm), "vehicle[weightPerAxle]": String(config.weightPerAxleKg), "vehicle[axleCount]": String(config.axleCount), "vehicle[trailerCount]": config.trailerWeightKg ? "1" : "0" }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new DriverPortalError(503, "Truck routing is unavailable. No route has been approved.");
  const result = await response.json() as { routes?: { sections: { summary: { duration: number; length: number }; notices?: unknown[] }[] }[] };
  const sections = result.routes?.[0]?.sections;
  if (!sections?.length || sections.some(s => !s.summary || !Number.isFinite(s.summary.duration) || s.notices?.length)) throw new DriverPortalError(409, "Routing returned restrictions or incomplete information. Office route review required.");
  return { minutes: Math.ceil(sections.reduce((n, s) => n + s.summary.duration, 0) / 60), miles: sections.reduce((n, s) => n + s.summary.length, 0) / 1609.344, routing: "HERE truck routing" };
}
export async function prepareDuty(driverId: string, day: string, candidateId: string | undefined, configInput: unknown, draftReview?: HoursReview) {
  const config = dutyConfigSchema.parse(configInput), context = await dutyContext(prisma, driverId, day, candidateId);
  const first = context.jobs[0];
  const start = draftReview?.dutyStart || (context.review?.payload as unknown as HoursReview | undefined)?.dutyStart || new Date(+(first ? collectionWindowBounds(first.collectionDate, first.collectionWindow).reservedFrom : new Date(day + "T06:00:00Z")) - config.checkMinutes * 60000).toISOString();
  const automatic = automaticDutyHours(start, config, context.driver.createdAt, context.history);
  const review = automatic.review;
  const before = Date.parse(review.dutyStart);
  if (ukDateKey(new Date(review.dutyStart)) !== day) throw new DriverPortalError(409, "Hours review must match the duty date.");
  if (candidateId && !context.jobs.some(j => j.id === candidateId)) throw new DriverPortalError(409, "Booking is no longer available for assignment.");
  const vehicle = context.driver.vehicle;
  if (!context.driver.active || context.driver.status !== "ACTIVE") throw new DriverPortalError(409, "This driver is not active.");
  if (!vehicle) throw new DriverPortalError(409, "Assign a suitable vehicle to the driver first.");
  const totalMass = config.vehicleWeightKg + config.trailerWeightKg;
  const groups = profileGroups(context.driver.officeProfile, context.driver.licenceType || "");
  if (config.vehicleWeightKg > 7500 && !groups.some(g => ["C", "CE"].includes(g)) || config.vehicleWeightKg > 3500 && !groups.some(g => ["C1", "C", "CE"].includes(g))) throw new DriverPortalError(409, "Verify a licence entitlement covering the confirmed vehicle weight. Alternative-fuel B concessions require specialist review.");
  const expected = totalMass > (config.zeroEmission ? 4250 : 3500) ? "ASSIMILATED" : "GB_DOMESTIC";
  if (config.trailerWeightKg > 0 && !profileGroups(context.driver.officeProfile, context.driver.licenceType || "").includes("CE")) throw new DriverPortalError(409, "Trailer work requires a verified C+E profile in this planner. Other trailer entitlements need specialist review.");
  if (/class\s*1|c\+e|artic/i.test(vehicle.vehicleType) && !config.trailerWeightKg) throw new DriverPortalError(409, "Confirm the trailer maximum weight for this articulated combination.");
  if (review.regime !== expected && review.regime !== "MIXED" && review.regime !== "SPECIAL") throw new DriverPortalError(409, "The selected rule set does not match the confirmed vehicle/combination weight. Use mixed or specialist review where applicable.");
  const otherPlans = context.otherPlans.map(p => p.payload as unknown as DutyPlan).filter(p => p.startsAt >= review.dutyStart || Date.parse(p.endsAt) > Date.now());
  for (const p of otherPlans) {
    if (dutyWeek(p.startsAt) === dutyWeek(review.dutyStart)) { review.currentWeekDriving += p.drivingMinutes; review.currentWeekWork += p.workingMinutes; if (p.drivingMinutes > 540) review.tenHourDaysUsed++; }
    if (p.startsAt < review.referenceUntil && p.startsAt >= review.referenceFrom) { review.referenceWorkMinutes += p.workingMinutes; review.referenceRemainingMinutes -= p.workingMinutes; }
  }
  review.reducedDailyRestsUsed = (review.reducedDailyRestsUsed || 0) + otherPlans.filter(p => p.dailyRestMinutes === 540 && p.startsAt < review.weeklyRestDeadline).length;
  const tasks: Parameters<typeof planDuty>[1] = [];
  const actualShift = context.shifts.find(s => !s.endedAt && ukDateKey(s.startedAt) === day && +s.startedAt >= Date.parse(review.dutyStart));
  const live = context.jobs.some(j => j.driverJourneyStartedAt);
  let location = config.origin, routing = "", estimatedDeparture = review.dutyStart;
  if (live) {
    if (!actualShift) throw new DriverPortalError(409, "A live duty needs its open, complete activity record before recalculation.");
    if (+actualShift.startedAt < Date.parse(review.dutyStart)) throw new DriverPortalError(409, "Actual duty started before the reviewed hours snapshot. A manager must reconcile earlier work first.");
    let through = Date.parse(review.dutyStart);
    if (+actualShift.startedAt > through) { tasks.push({ kind: "OTHER_WORK", label: "Unclassified time before clock-in (conservatively counted as work)", address: "Duty start", minutes: (+actualShift.startedAt - through) / 60000, actual: true }); through = +actualShift.startedAt; }
    for (const activity of actualShift.activities) {
      const a = +activity.startedAt, b = activity.endedAt ? +activity.endedAt : Date.now();
      if (Math.abs(a - through) > 1000 || b < a) throw new DriverPortalError(409, "Actual activity history has gaps or overlaps. Office correction required.");
      tasks.push({ kind: activity.kind === "WORK" ? "OTHER_WORK" : activity.kind === "REST" ? "BREAK" : activity.kind as DutyRow["kind"], label: `Recorded ${activity.kind.toLowerCase().replace(/_/g, " ")}`, address: "Actual activity", minutes: (b - a) / 60000, actual: true }); through = b;
    }
    tasks.push({ kind: "OTHER_WORK", label: "Dispatch confirmation allowance", address: "Current location", minutes: 1 });
    const latestStop = context.jobs.flatMap(j => j.driverStops).filter(s => s.arrivedAt && !s.completedAt).sort((a, b) => +b.arrivedAt! - +a.arrivedAt!)[0];
    const gps = await prisma.driverLocation.findFirst({ where: { driverId }, orderBy: { createdAt: "desc" } });
    if (latestStop) location = latestStop.address;
    else if (gps && +(gps.capturedAt || gps.createdAt) > Date.now() - 5 * 60000) location = `${gps.latitude}, ${gps.longitude}`;
    else throw new DriverPortalError(409, "A current stop arrival or recent driver location is needed to recalculate the remaining journey.");
    estimatedDeparture = new Date(through).toISOString();
  } else tasks.push({ kind: "OTHER_WORK", label: "Pre-use check and preparation", address: config.origin, minutes: config.checkMinutes });
  for (const job of context.jobs) {
    if (live && (job.status === "COMPLETED" || job.driverCompletionReportedAt)) continue;
    let window: { reservedFrom: Date; reservedUntil: Date };
    try { window = collectionWindowBounds(job.collectionDate, job.collectionWindow); } catch { throw new DriverPortalError(409, `${job.reference}: set a valid collection window.`); }
    const fixedShift = !!job.commercialAllocation;
    const returnAddress = job.returnAddress || job.quote?.returnAddress;
    const fallback = [job.collectionAddress, ...drops(job.extraDrops ?? job.quote?.extraDrops).map(dropAddress), job.deliveryAddress,
      ...(returnAddress || /return|round|two[- ]way/i.test(job.journeyType || job.quote?.journeyType || "") ? [returnAddress || job.collectionAddress] : [])].filter(Boolean);
    const bookedStops = job.driverStops.length ? job.driverStops.map((s, i) => ({ address: s.address, label: s.label, minutes: i === 0 ? config.loadingMinutes : config.unloadingMinutes, id: s.id })) : fallback.map((address, i) => ({ address, label: i ? `Delivery ${i}` : "Collection", minutes: i ? config.unloadingMinutes : config.loadingMinutes }));
    const override = config.routeStops[job.id];
    if (override && (!fixedShift || job.driverStops.length > 0) && (override.length !== bookedStops.length || override.some((s, i) => s.address.trim().toLowerCase() !== bookedStops[i].address.trim().toLowerCase()))) throw new DriverPortalError(409, `${job.reference}: keep the booked stop addresses and order. Edit the booking first to change its route.`);
    const stops = override || bookedStops;
    if (stops.length < 2 || stops.some(s => s.address.trim().length < 5)) throw new DriverPortalError(409, `${job.reference}: enter its collection and all delivery stops before calculating.`);
    for (let i = 0; i < stops.length; i++) {
      const stop = stops[i];
      const actualStop = job.driverStops.find(s => "id" in stop ? s.id === stop.id : s.address === stop.address);
      if (live && actualStop?.completedAt) continue;
      const route = await journey(location, stop.address, config, estimatedDeparture); routing = route.routing === "GOOGLE_REVIEW_REQUIRED" ? route.routing : routing === "GOOGLE_REVIEW_REQUIRED" ? routing : route.routing;
      const shared = { bookingId: job.id, reference: job.reference, customer: job.user?.companyName || job.user?.name || job.quote?.customerName || "Guest", customerId: job.user?.accountNumber || "", postcode: stop.address.match(/[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}/i)?.[0] || "" };
      tasks.push({ ...shared, kind: "DRIVING", label: `Travel to ${stop.label}`, address: stop.address, minutes: Math.ceil(route.minutes * (1 + config.journeyBufferPercent / 100)), miles: route.miles });
      const serviceMinutes = live && actualStop?.arrivedAt ? Math.max(1, stop.minutes - Math.floor((Date.now() - +actualStop.arrivedAt) / 60000)) : stop.minutes;
      tasks.push({ ...shared, kind: "OTHER_WORK", label: stop.label, address: stop.address, minutes: serviceMinutes, stopId: actualStop?.id,
        ...(i === 0 && !actualStop?.arrivedAt ? { notBefore: (fixedShift && job.estimatedStartTime ? job.estimatedStartTime : window.reservedFrom).toISOString(), arriveBy: (fixedShift && job.estimatedStartTime ? job.estimatedStartTime : window.reservedUntil).toISOString() } : {}) });
      location = stop.address;
      estimatedDeparture = planDuty(review, tasks).endsAt;
    }
    tasks.push({ kind: "OTHER_WORK", label: "Delivery paperwork", address: location, bookingId: job.id, reference: job.reference, minutes: config.paperworkMinutes });
    if (fixedShift && job.estimatedEndTime) {
      const end = Date.parse(planDuty(review, tasks).endsAt);
      if (end < +job.estimatedEndTime) tasks.push({ kind: "OTHER_WORK", label: "Remaining commercial shift duties", address: location, bookingId: job.id, reference: job.reference, minutes: Math.ceil((+job.estimatedEndTime - end) / 60000) });
    }
  }
  if (config.returnAddress.trim()) { const route = await journey(location, config.returnAddress, config, planDuty(review, tasks).endsAt); tasks.push({ kind: "DRIVING", label: "Return to base", address: config.returnAddress, minutes: Math.ceil(route.minutes * (1 + config.journeyBufferPercent / 100)), miles: route.miles }); if (route.routing === "GOOGLE_REVIEW_REQUIRED") routing = route.routing; }
  let result = planDuty(review, tasks);
  if (expected === "ASSIMILATED" && result.issues.some(i => i.code === "DAILY_REST") && (review.reducedDailyRestsUsed || 0) < 3) { review.dailyRestMinutes = 540; result = planDuty(review, tasks); }
  result.issues.push(...automatic.issues);
  if (!config.regionConfirmed || !config.standardSingleDriver) result.issues.push({ code: "SCOPE_DETAILS", message: "Confirm that this is a standard single-driver duty wholly within Great Britain before approval." });
  if (!config.originConfirmed) result.issues.push({ code: "ORIGIN", message: "Confirm the duty start location. The first collection was suggested; any travel from a depot must be included." });
  const nearbyWork = context.otherPlans.flatMap(p => (p.payload as unknown as DutyPlan).rows || []).filter(r => Date.parse(r.startsAt) < Date.parse(result.endsAt) + 86400000 && Date.parse(r.endsAt) > before - 86400000);
  if (review.regime !== "GB_DOMESTIC" && nearbyWork.length && rollingNightExcess(review.priorWorkIntervals || [], [...result.rows, ...nearbyWork], before, Math.max(Date.parse(result.endsAt), ...nearbyWork.map(r => Date.parse(r.endsAt))), review.nightAgreementLimitMinutes && review.agreementReference.trim() ? review.nightAgreementLimitMinutes : 600)) result.issues.push({ code: "ADJOINING_NIGHT_WORK", message: "This and an adjoining duty exceed the night-work limit in a rolling 24-hour period." });
  if (expected === "ASSIMILATED") {
    if (!config.weightPerAxleKg) result.issues.push({ code: "AXLE_WEIGHT", message: "Confirm heaviest axle weight and axle count before approving truck routing." });
    const documents = context.driver.officeProfile as { dqcExpiry?: string; tachoExpiry?: string } | null;
    for (const [name, expiry] of [["Driver CPC", documents?.dqcExpiry], ["tachograph card", documents?.tachoExpiry]]) if (!expiry || expiry < day) result.issues.push({ code: "DRIVER_DOCUMENTS", message: `Verify the driver's valid ${name} in their profile before approving this HGV duty.` });
  }
  if (routing === "GOOGLE_REVIEW_REQUIRED") result.issues.push({ code: "TRUCK_ROUTING", message: "HGV/high vehicle routing requires HERE_ROUTING_API_KEY and confirmed dimensions. Car estimates cannot approve this plan." });
  if (vehicle.maxGrossWeightKg && vehicle.maxGrossWeightKg !== config.vehicleWeightKg) result.issues.push({ code: "WEIGHT", message: "Confirmed vehicle weight differs from Fleet. Correct the record before approval." });
  if (context.jobs.some(j => j.vehicleId && j.vehicleId !== vehicle.id && j.id !== candidateId)) result.issues.push({ code: "VEHICLE_CHANGE", message: "Duty includes another vehicle. Review the vehicle change and a separate pre-use check before assigning." });
  if (context.overlaps.some(j => +j.estimatedStartTime! < Date.parse(result.endsAt) && +j.estimatedEndTime! > Date.parse(result.startsAt))) result.issues.push({ code: "ADJOINING_DUTY", message: "An adjoining/overnight assignment overlaps this duty. Resolve it before approval." });
  const started = context.shifts.filter(s => +s.startedAt < Date.parse(result.endsAt) && (!s.endedAt || +s.endedAt > Date.parse(result.startsAt)));
  if (started.some(s => +s.startedAt < Date.parse(result.startsAt))) result.issues.push({ code: "EARLIER_WORK", message: "Recorded shift started before this planned duty. Correct the duty start and hours review." });
  // Preserve progressed rows; plan changes after actual activity require explicit office review.
  for (const p of otherPlans.filter(p => p.startsAt >= result.startsAt)) if (Date.parse(p.startsAt) < Date.parse(result.endsAt) + result.dailyRestMinutes * 60000) result.issues.push({ code: "NEXT_DUTY_REST", message: "The next planned duty does not leave the required daily rest allowance." });
  if (!live) for (const p of context.otherPlans.map(p => p.payload as unknown as DutyPlan)) if (p.startsAt < result.startsAt && Date.parse(p.endsAt) + (p.dailyRestMinutes || 660) * 60000 > Date.parse(result.startsAt)) result.issues.push({ code: "PREVIOUS_DUTY_REST", message: "The preceding planned duty leaves insufficient daily rest." });
  result.status = result.issues.length ? "BLOCKED" : result.status;
  if (!result.issues.length) result.status = "READY";
  for (const row of result.rows) if (row.kind === "BREAK" && !row.actual) row.address = "Driver must choose a safe, legal on-route stopping place before this break is due";
  const plan: DutyPlan = { ...result, id: randomUUID(), driverId, driverName: context.driver.name, day, vehicleId: vehicle.id, registration: vehicle.registration || vehicle.name, config, fingerprint: context.fingerprint, reviewRevision: 0, hoursSource: "SYSTEM", hoursSnapshot: review,
    bookingVersions: context.jobs.map(j => ({ id: j.id, updatedAt: j.updatedAt.toISOString(), driverId: j.driverId })), routing };
  return { plan, context };
}
export async function savePreview(plan: DutyPlan, actor: string, candidateId?: string) {
  return prisma.driverOfficeRecord.create({ data: { kind: "DUTY_PREVIEW", recordKey: `duty-preview:${plan.id}`, driverId: plan.driverId, bookingId: candidateId || null, createdBy: actor, payload: jsonValue(plan) } });
}
export async function approvePreparedDuty(tx: Prisma.TransactionClient, driverId: string, bookingId: string | undefined, vehicleId: string, previewId: unknown, safeBreaks: unknown, actor: string) {
  if (typeof previewId !== "string") throw new DriverPortalError(409, "Preview and check the driver duty through Drivers → Bookings/Shifts to allocate before assignment.");
  const saved = await tx.driverOfficeRecord.findFirst({ where: { kind: "DUTY_PREVIEW", recordKey: `duty-preview:${previewId}`, driverId, bookingId: bookingId || null } });
  if (!saved || +saved.createdAt < Date.now() - 15 * 60000) throw new DriverPortalError(409, "Duty preview expired. Calculate it again.");
  const plan = saved.payload as unknown as DutyPlan;
  if (plan.rows.some(r => r.actual) && +saved.createdAt < Date.now() - 30000) throw new DriverPortalError(409, "Live activity preview expired. Recalculate from current actual hours.");
  const current = await dutyContext(tx, driverId, plan.day, bookingId);
  if (plan.vehicleId !== vehicleId || current.fingerprint !== plan.fingerprint) throw new DriverPortalError(409, "Driver hours, vehicle, booking or activity changed. Recalculate the preview.");
  if (plan.issues.length) throw new DriverPortalError(409, plan.issues.map(i => i.message).join(" "));
  const locations = z.record(z.string(), z.string().min(5).max(500)).parse(safeBreaks || {});
  for (let i = 0; i < plan.rows.length; i++) if (plan.rows[i].kind === "BREAK" && !plan.rows[i].actual) {
    if (plan.hoursSource === "SYSTEM" && !locations[String(i)]) continue;
    if (!locations[String(i)]) throw new DriverPortalError(400, "Confirm a safe break location for each planned break.");
    plan.rows[i].address = locations[String(i)]; plan.rows[i].breakLocationConfirmed = true;
  }
  plan.status = "READY"; plan.safeBreaks = locations; plan.confirmedBy = plan.hoursSource === "SYSTEM" ? "System — automatic hours check" : actor; plan.confirmedAt = new Date().toISOString();
  return plan;
}
export async function storeDuty(tx: Prisma.TransactionClient, plan: DutyPlan, actor: string) {
  const jobs = await tx.booking.findMany({ where: { id: { in: plan.bookingVersions.map(b => b.id) } }, select: { id: true, estimatedStartTime: true, estimatedEndTime: true, vehicleId: true } });
  plan.assignedWindows = jobs.map(b => ({ id: b.id, start: b.estimatedStartTime?.toISOString() || null, end: b.estimatedEndTime?.toISOString() || null, vehicleId: b.vehicleId }));
  const recordKey = key(plan.driverId, plan.day, "DUTY_PLAN");
  await tx.driverOfficeRecord.upsert({ where: { recordKey }, create: { kind: "DUTY_PLAN", recordKey, driverId: plan.driverId, createdBy: actor, payload: jsonValue(plan) }, update: { payload: jsonValue(plan), revision: { increment: 1 } } });
  if (plan.hoursSnapshot) await tx.driverOfficeRecord.create({ data: { kind: "DUTY_HOURS_VERSION", recordKey: `automatic-hours:${plan.id}`, driverId: plan.driverId, createdBy: actor, payload: jsonValue(plan.hoursSnapshot) } });
  await tx.driverOfficeRecord.create({ data: { kind: "DUTY_PLAN_VERSION", recordKey: `duty-version:${plan.id}`, driverId: plan.driverId, createdBy: actor, payload: jsonValue(plan) } });
}
export async function readDuty(driverId: string, day: string) {
  validDay(day);
  const record = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: key(driverId, day, "DUTY_PLAN") } });
  const paper = !record ? await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ISSUE:${driverId}:${day}` } }) : null;
  const plan = (record?.payload || (paper?.payload as unknown as { plan?: DutyPlan } | undefined)?.plan) as unknown as DutyPlan | undefined;
  const from = new Date(day), until = new Date(+from + 2 * 86400000);
  const shifts = await prisma.driverShift.findMany({ where: { driverId, startedAt: { lt: until }, OR: [{ endedAt: { gt: from } }, { endedAt: null }] }, include: { activities: { where: { active: true }, orderBy: { startedAt: "asc" } } }, take: 50 });
  const jobs = plan ? await prisma.booking.findMany({ where: { id: { in: plan.bookingVersions.map(b => b.id) }, driverId }, select: { id: true, status: true, vehicleId: true, estimatedStartTime: true, estimatedEndTime: true, driverAssignedAt: true, driverStops: { select: { id: true, address: true, arrivedAt: true, completedAt: true } } } }) : [];
  const notices: string[] = [];
  if (plan && jobs.length !== plan.bookingVersions.length) notices.push("An assignment was cancelled or moved. Office must update this duty plan.");
  if (plan && jobs.some(j => { const w = plan.assignedWindows?.find(w => w.id === j.id); return ["CANCELLED", "EXPIRED"].includes(j.status) || w && (w.vehicleId !== j.vehicleId || w.start !== (j.estimatedStartTime?.toISOString() || null) || w.end !== (j.estimatedEndTime?.toISOString() || null)); })) notices.push("Booking timing, vehicle or status changed after approval. Office must recalculate the duty.");
  const stops = jobs.flatMap(j => j.driverStops);
  if (plan) for (const row of plan.rows) { const stop = jobs.find(j => j.id === row.bookingId)?.driverStops.find(s => row.stopId ? s.id === row.stopId : s.address === row.address); if (stop?.arrivedAt && +stop.arrivedAt > Date.parse(row.startsAt) + 5 * 60000) { notices.push("Actual arrival is later than planned. Ask dispatch to recalculate remaining times and hours."); break; } }
  if (plan && shifts.some(s => s.activities.some(a => !a.endedAt && ["DRIVING", "OTHER_WORK", "WORK"].includes(a.kind) && Date.now() > Date.parse(plan.endsAt)))) notices.push("The actual duty has passed its planned finish. Office hours review is required.");
  const timesheet = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: key(driverId, day, "DUTY_TIMESHEET") } });
  const reviewed = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: key(driverId, day, "HOURS_REVIEW") } });
  const actualShift = shifts.find(s => ukDateKey(s.startedAt) === day);
  if ((plan?.hoursSnapshot || reviewed) && actualShift) {
    const reviewedHours = plan?.hoursSnapshot || reviewed!.payload as unknown as HoursReview;
    const actualTasks: Parameters<typeof planDuty>[1] = actualShift.activities.map(a => ({ kind: a.kind === "WORK" ? "OTHER_WORK" : a.kind === "REST" ? "BREAK" : a.kind as DutyRow["kind"], label: `Recorded ${a.kind}`, address: "Recorded activity", minutes: Math.max(0, ((a.endedAt ? +a.endedAt : Date.now()) - +a.startedAt) / 60000), actual: true }));
    const actualCheck = planDuty({ ...reviewedHours, dutyStart: actualShift.startedAt.toISOString() }, actualTasks);
    for (const issue of actualCheck.issues) notices.push(`Actual hours review: ${issue.message}`);
    if (Math.abs(+actualShift.startedAt - Date.parse(reviewedHours.dutyStart)) > 60000) notices.push("Actual clock-in differs from the reviewed duty start. Office must recheck remaining hours and rest.");
  }
  const checks = await prisma.driverVehicleCheck.findMany({ where: { driverId, checkDate: day }, orderBy: { createdAt: "asc" }, take: 50 });
  const fields = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: key(driverId, day, "DUTY_FIELDS") } });
  return { plan: plan || null, revision: record?.revision || 0, shifts, jobs, notices: [...new Set(notices)], timesheet, checks, fields: fields?.payload || null };
}
