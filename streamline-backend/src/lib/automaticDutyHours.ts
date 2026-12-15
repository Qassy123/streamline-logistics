import type { HoursReview, PlanIssue } from "./dutyRules";
import { dutyWeek } from "./dutyRules";
import { ukMidnight } from "./driverPayroll";

type Activity = { kind: string; startedAt: Date; endedAt: Date | null };
export type RecordedShift = { id?: string; startedAt: Date; endedAt: Date | null; activities: Activity[] };
type Span = { start: number; end: number; kind: string };
const minute = 60000, day = 86400000;
// Operator policy: all work is recorded in this system. No daily manager certification is required.
// Rest is derived only between recorded shifts, starting at account creation; open shifts are never rest.
export function automaticDutyHours(start: string, config: { vehicleWeightKg: number; trailerWeightKg: number; zeroEmission: boolean }, createdAt: Date, history: RecordedShift[]) {
  const before = Date.parse(start), week = dutyWeek(start), weekStart = +ukMidnight(week);
  const boundary = (weeks: number) => +ukMidnight(new Date(Date.parse(week) + weeks * 7 * day).toISOString().slice(0, 10));
  const from = boundary(-16), previousWeekStart = boundary(-1), until = boundary(1);
  const issues: PlanIssue[] = [], spans: Span[] = [], gaps: { start: number; end: number }[] = [], duties: { start: number; end: number; driving: number }[] = [];
  let previousEnd = Math.max(+createdAt, from - 14 * day);
  if (!Number.isFinite(previousEnd) || previousEnd > before) { previousEnd = before; issues.push({ code: "SHIFT_DATA", message: "The driver account start is later than this duty. Correct the driver/booking date." }); }
  const shifts = history.filter(s => +s.startedAt < before).sort((a, b) => +a.startedAt - +b.startedAt);
  for (const s of shifts) {
    const a = +s.startedAt, b = Math.min(s.endedAt ? +s.endedAt : Date.now(), before);
    if (!s.endedAt) issues.push({ code: "OPEN_SHIFT", message: "A previous shift has not been clocked out. Its time cannot be treated as rest." });
    if (b < a) { issues.push({ code: "SHIFT_DATA", message: "A recorded shift finishes before it starts." }); continue; }
    if (a < previousEnd && previousEnd !== Math.max(+createdAt, from - 14 * day)) issues.push({ code: "SHIFT_DATA", message: "Recorded shifts overlap. Correct the conflicting attendance records." });
    if (a > previousEnd) gaps.push({ start: previousEnd, end: a });
    let cursor = a, driving = 0;
    const append = (start: number, end: number, kind: string) => { if (end <= start) return; spans.push({ start, end, kind }); if (kind === "DRIVING") driving += (end - start) / minute; };
    for (const activity of [...s.activities].sort((x, y) => +x.startedAt - +y.startedAt)) {
      const x = Math.max(a, +activity.startedAt), y = Math.min(b, activity.endedAt ? +activity.endedAt : b);
      if (x < cursor || y < x) { issues.push({ code: "SHIFT_DATA", message: "Recorded activities overlap or have invalid times. Correct the attendance record." }); continue; }
      // Unclassified on-duty time is conservatively driving/work, never a fictional break.
      append(cursor, Math.min(x, b), "DRIVING");
      append(x, y, activity.kind === "WORK" ? "DRIVING" : activity.kind); cursor = Math.max(cursor, y);
    }
    append(cursor, b, "DRIVING");
    const last = duties[duties.length - 1];
    if (last && a - last.end < 9 * 60 * minute) { last.end = Math.max(last.end, b); last.driving += driving; }
    else duties.push({ start: a, end: b, driving });
    previousEnd = Math.max(previousEnd, b);
  }
  if (previousEnd < before) gaps.push({ start: previousEnd, end: before });
  const lastRest = gaps[gaps.length - 1], precedingRest = lastRest?.end === before ? (before - lastRest.start) / minute : 0;
  const weeklyGaps = gaps.filter(g => g.end - g.start >= 45 * 60 * minute), weekly = weeklyGaps[weeklyGaps.length - 1];
  const hgv = config.vehicleWeightKg + config.trailerWeightKg > (config.zeroEmission ? 4250 : 3500);
  if (hgv && !weekly) issues.push({ code: "WEEKLY_REST", message: "Recorded off-duty time does not contain a completed 45-hour weekly rest. The driver is not ready for a new HGV duty." });
  // Do not erase a reduced-weekly-rest debt just because a later 45-hour rest exists.
  // Compensating rest must fit as one attached block; standard daily rest retains eleven hours.
  const debts: number[] = [];
  for (const gap of gaps) {
    let duration = (gap.end - gap.start) / minute;
    for (let i = 0; i < debts.length;) {
      const reserve = duration >= 2700 ? 2700 : 660;
      if (duration - reserve >= debts[i]) { duration -= debts[i]; debts.splice(i, 1); } else i++;
    }
    if (duration >= 1440 && duration < 2700) debts.push(2700 - duration);
  }
  if (hgv && debts.length) issues.push({ code: "REDUCED_WEEKLY_REST", message: "Recorded reduced weekly rest has outstanding compensation. Automatic dispatch uses regular weekly rest until the full attached compensating rest is recorded." });
  const minutes = (low: number, high: number, drivingOnly = false) => spans.filter(s => drivingOnly ? s.kind === "DRIVING" : ["DRIVING", "OTHER_WORK"].includes(s.kind)).reduce((n, s) => n + Math.max(0, Math.min(s.end, high) - Math.max(s.start, low)) / minute, 0);
  const currentWeekDriving = minutes(weekStart, before, true), currentWeekWork = minutes(weekStart, before), referenceWorkMinutes = minutes(from, before);
  const reduced = gaps.filter(g => g.end > (weekly?.end || 0) && g.end - g.start >= 9 * 60 * minute && g.end - g.start < 11 * 60 * minute).length;
  const tenHourDaysUsed = duties.filter(d => dutyWeek(new Date(d.start).toISOString()) === week && d.driving > 540).length;
  if (tenHourDaysUsed > 2 || duties.some(d => dutyWeek(new Date(d.start).toISOString()) === week && d.driving > 600)) issues.push({ code: "RECORDED_DRIVING", message: "Recorded driving exceeds the daily extension allowance. The driver cannot be automatically dispatched." });
  const review: HoursReview = { dutyStart: start, region: "GB", regime: hgv ? "ASSIMILATED" : "GB_DOMESTIC", previousRestEnd: start, previousRestMinutes: precedingRest,
    lastWeeklyRestEnd: new Date(weekly?.end || before).toISOString(), weeklyRestDeadline: new Date((weekly?.end || before) + 6 * day).toISOString(), dailyRestMinutes: 660, reducedDailyRestsUsed: reduced,
    currentWeekDriving, previousWeekDriving: minutes(previousWeekStart, weekStart, true), currentWeekWork, referenceWeeks: 17, referenceFrom: new Date(from).toISOString(), referenceUntil: new Date(until).toISOString(), referenceWorkMinutes, referenceRemainingMinutes: Math.max(0, 17 * 48 * 60 - referenceWorkMinutes),
    tenHourDaysUsed, allowTenHourDriving: tenHourDaysUsed < 2, optOut48: false, nightAgreementLimitMinutes: null, agreementReference: "", historyConfirmed: true, externalWorkConfirmed: true, restCompensationConfirmed: !issues.some(i => ["WEEKLY_REST", "REDUCED_WEEKLY_REST"].includes(i.code)),
    notes: "Automatically calculated from system-only shift/activity records. Unclassified on-duty time counts conservatively as driving. Regular weekly rest and standard agreements apply.", reviewedBy: "System — recorded shifts", reviewedAt: new Date().toISOString(),
    priorWorkIntervals: spans.filter(s => ["DRIVING", "OTHER_WORK"].includes(s.kind) && s.end > before - day).map(s => ({ startsAt: new Date(Math.max(s.start, before - day)).toISOString(), endsAt: new Date(s.end).toISOString() })) };
  return { review, issues };
}
