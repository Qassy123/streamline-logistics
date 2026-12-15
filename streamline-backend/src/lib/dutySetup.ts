import type { Prisma } from "@prisma/client";
import type { DutyConfig, DutyPlan, dutyContext } from "./dutyPlanning";
import { automaticDutyHours } from "./automaticDutyHours";
import type { HoursReview } from "./dutyRules";
import { dutyWeek } from "./dutyRules";
import { collectionWindowBounds, journey } from "./dutyPlanning";
import { drops, dropAddress } from "./driverPortal";

type Context = Awaited<ReturnType<typeof dutyContext>>;
export const vehicleSettingFields = ["checkMinutes", "loadingMinutes", "unloadingMinutes", "paperworkMinutes", "vehicleWeightKg", "trailerWeightKg", "zeroEmission", "heightCm", "widthCm", "lengthCm", "journeyBufferPercent", "weightPerAxleKg", "axleCount"] as const;
export function vehicleSettings(config: DutyConfig) {
  return Object.fromEntries(vehicleSettingFields.map(k => [k, config[k]]));
}
export function bookingStops(job: Context["jobs"][number], config: DutyConfig) {
  if (job.driverStops.length) return job.driverStops.map((s, i) => ({ address: s.address, label: s.label, minutes: i ? config.unloadingMinutes : config.loadingMinutes }));
  const returnAddress = job.returnAddress || job.quote?.returnAddress;
  return [job.collectionAddress, ...drops(job.extraDrops ?? job.quote?.extraDrops).map(dropAddress), job.deliveryAddress,
    ...(returnAddress || /return|round|two[- ]way/i.test(job.journeyType || job.quote?.journeyType || "") ? [returnAddress || job.collectionAddress] : [])].filter(Boolean)
    .map((address, i) => ({ address, label: i ? `Delivery ${i}` : "Collection", minutes: i ? config.unloadingMinutes : config.loadingMinutes }));
}
// Only actual recorded activities are used as suggestions. Missing history is never certified as zero work/rest.
export function setupSuggestions(context: Context, day: string, savedVehicle: unknown, savedDriver: unknown, history: Array<{ startedAt: Date; endedAt: Date | null; activities: Array<{ kind: string; startedAt: Date; endedAt: Date | null }> }>, override?: DutyConfig, plannedStart?: string) {
  const existing = context.existing?.payload as unknown as DutyPlan | undefined;
  const sameVehicle = existing?.vehicleId === context.driver.vehicleId ? existing : undefined;
  const driverDefaults = (savedDriver || {}) as Partial<DutyConfig>;
  const config: DutyConfig = { origin: driverDefaults.origin || "", returnAddress: driverDefaults.returnAddress || "", checkMinutes: 15, loadingMinutes: 20, unloadingMinutes: 15, paperworkMinutes: 10,
    originConfirmed: driverDefaults.originConfirmed === true,
    regionConfirmed: driverDefaults.regionConfirmed === true, standardSingleDriver: driverDefaults.standardSingleDriver === true,
    vehicleWeightKg: 0, trailerWeightKg: 0, zeroEmission: false, heightCm: 0, widthCm: 0, lengthCm: 0, journeyBufferPercent: 15, weightPerAxleKg: 0, axleCount: 2,
    ...(savedVehicle as Partial<DutyConfig> || {}), ...(sameVehicle?.config || {}), ...override, routeStops: override?.routeStops || sameVehicle?.config.routeStops || {} };
  if (context.driver.vehicle?.maxGrossWeightKg) config.vehicleWeightKg = context.driver.vehicle.maxGrossWeightKg;
  const jobs = context.jobs.map(j => ({ id: j.id, reference: j.reference, collectionAddress: j.collectionAddress, deliveryAddress: j.deliveryAddress, stops: config.routeStops[j.id] || bookingStops(j, config) }));
  // Show the booked collection as a suggestion, rather than inventing a depot or silently approving deadhead travel.
  const originSuggested = !config.origin && !!jobs[0]?.stops[0]?.address;
  if (originSuggested) config.origin = jobs[0].stops[0].address;
  let start = `${day}T06:00:00Z`;
  const first = context.jobs[0];
  if (first) {
    try { start = new Date(+(first.commercialAllocation && first.estimatedStartTime ? first.estimatedStartTime : collectionWindowBounds(first.collectionDate, first.collectionWindow).reservedFrom) - config.checkMinutes * 60000).toISOString(); } catch { /* invalid booking window is reported by planning */ }
  }
  const actual = context.shifts.find(s => s.startedAt.toISOString().slice(0, 10) === day);
  if (actual) start = actual.startedAt.toISOString();
  else if (plannedStart) start = plannedStart;
  const before = Date.parse(start), week = dutyWeek(start), weekStart = Date.parse(week), referenceFrom = new Date(weekStart - 16 * 7 * 86400000).toISOString(), referenceUntil = new Date(weekStart + 7 * 86400000).toISOString();
  const activities = history.flatMap(s => s.activities).filter(a => a.endedAt && +a.startedAt < before);
  const minutes = (from: number, driving = false) => Math.round(activities.filter(a => driving ? a.kind === "DRIVING" : ["DRIVING", "OTHER_WORK", "WORK"].includes(a.kind)).reduce((n, a) => n + Math.max(0, Math.min(+a.endedAt!, before) - Math.max(+a.startedAt, from)) / 60000, 0));
  const draftReview: HoursReview & { externalWorkJson: string } = { dutyStart: start, region: "GB", regime: config.vehicleWeightKg + config.trailerWeightKg > (config.zeroEmission ? 4250 : 3500) ? "ASSIMILATED" : "GB_DOMESTIC",
    previousRestEnd: start, previousRestMinutes: 0, lastWeeklyRestEnd: start, weeklyRestDeadline: start, dailyRestMinutes: 660, reducedDailyRestsUsed: 0,
    currentWeekDriving: minutes(weekStart, true), previousWeekDriving: Math.max(0, minutes(weekStart - 7 * 86400000, true) - minutes(weekStart, true)), currentWeekWork: minutes(weekStart),
    referenceWeeks: 17, referenceFrom, referenceUntil, referenceWorkMinutes: minutes(Date.parse(referenceFrom)), referenceRemainingMinutes: Math.max(0, 17 * 48 * 60 - minutes(Date.parse(referenceFrom))),
    optOut48: false, tenHourDaysUsed: 0, allowTenHourDriving: false, nightAgreementLimitMinutes: null, agreementReference: "", historyConfirmed: false, externalWorkConfirmed: false, restCompensationConfirmed: false, notes: "", externalWorkJson: "[]" };
  return { config, jobs, draftReview, originSuggested, historyNote: "Recorded activity totals are filled in. Gaps, work for other employers, rest, agreements and leave adjustments still need manager verification; absence of a record is not proof of rest." };
}
export async function loadDutySetup(db: Prisma.TransactionClient, context: Context, day: string, override?: DutyConfig) {
  const [vehicle, driver, history, previous] = await Promise.all([
    context.driver.vehicleId ? db.driverOfficeRecord.findUnique({ where: { recordKey: `DUTY_VEHICLE_SETTINGS:${context.driver.vehicleId}` } }) : null,
    db.driverOfficeRecord.findUnique({ where: { recordKey: `DUTY_DRIVER_SETTINGS:${context.driver.id}` } }),
    db.driverShift.findMany({ where: { driverId: context.driver.id, startedAt: { lt: new Date(Date.parse(day) + 86400000) }, OR: [{ endedAt: { gt: new Date(Date.parse(day) - 18 * 7 * 86400000) } }, { endedAt: null }] }, include: { activities: { where: { active: true }, orderBy: { startedAt: "asc" } } }, take: 1000 }),
    context.driver.vehicleId ? db.driverOfficeRecord.findFirst({ where: { kind: "DUTY_PLAN", payload: { path: ["vehicleId"], equals: context.driver.vehicleId } }, orderBy: { updatedAt: "desc" } }) : null,
  ]);
  const previousPlan = previous?.payload as unknown as DutyPlan | undefined;
  if (history.length === 1000) throw new Error("Too many activity records to prepare a complete history. Office review required.");
  const savedVehicle = vehicle?.payload || (previousPlan?.vehicleId === context.driver.vehicleId && previousPlan?.config ? vehicleSettings(previousPlan.config) : null);
  let setup = setupSuggestions(context, day, savedVehicle, driver?.payload, history, override);
  const c = setup.config, first = setup.jobs[0]?.stops[0]?.address;
  if (!context.shifts.some(s => s.startedAt.toISOString().slice(0, 10) === day) && first && c.origin.length >= 5 && c.vehicleWeightKg >= 500 && c.heightCm >= 100 && c.widthCm >= 100 && c.lengthCm >= 100) {
    try {
      const trip = await journey(c.origin, first, c, setup.draftReview.dutyStart);
      const start = new Date(Date.parse(setup.draftReview.dutyStart) - Math.ceil(trip.minutes * (1 + c.journeyBufferPercent / 100)) * 60000).toISOString();
      setup = setupSuggestions(context, day, savedVehicle, driver?.payload, history, override, start);
    } catch { setup.historyNote += " Travel to the first collection could not be estimated yet; check the duty start after the route calculation."; }
  }
  const automatic = automaticDutyHours(setup.draftReview.dutyStart, setup.config, context.driver.createdAt, context.history);
  setup.draftReview = { ...automatic.review, externalWorkJson: "[]" };
  setup.historyNote = "Hours, driving, breaks and rest are calculated automatically from system-only shift records. No manager review is required.";
  return { ...setup, automaticIssues: automatic.issues };
}
