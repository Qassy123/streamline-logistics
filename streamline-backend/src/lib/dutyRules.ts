// GB single-driver planning. Sources and supported scope: docs/driver-duty-planning.md.
// Unknown/special operations require review; no emergency or reduced-rest concession is inferred.
export type DutyKind = "DRIVING" | "OTHER_WORK" | "BREAK" | "REST" | "POA";
export type DutyRow = { kind: DutyKind; label: string; address: string; bookingId?: string; reference?: string; customer?: string; customerId?: string; postcode?: string; minutes: number; miles?: number; startsAt: string; endsAt: string; stopId?: string; breakLocationConfirmed?: boolean; actual?: boolean };
export type HoursReview = {
  dutyStart: string; region: "GB" | "NI"; regime: "GB_DOMESTIC" | "ASSIMILATED" | "MIXED" | "SPECIAL";
  previousRestEnd: string; previousRestMinutes: number; weeklyRestDeadline: string;
  lastWeeklyRestEnd: string;
  dailyRestMinutes?: number; reducedDailyRestsUsed?: number;
  priorWorkIntervals?: Array<{ startsAt: string; endsAt: string }>;
  currentWeekDriving: number; previousWeekDriving: number; currentWeekWork: number;
  referenceWeeks: number; referenceWorkMinutes: number; referenceRemainingMinutes: number;
  referenceFrom: string; referenceUntil: string; optOut48: boolean;
  tenHourDaysUsed: number; allowTenHourDriving: boolean;
  nightAgreementLimitMinutes: number | null; agreementReference: string;
  historyConfirmed: boolean; externalWorkConfirmed: boolean; restCompensationConfirmed: boolean;
  notes: string; reviewedBy?: string; reviewedAt?: string;
};
export type PlanIssue = { code: string; message: string };
export const dutyWeek = (at: string) => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10);
};
export function nightMinutes(start: string, end: string, from = 0, until = 4) {
  let count = 0;
  for (let at = Date.parse(start); at < Date.parse(end);) {
    const next = Math.min(Date.parse(end), at + 60000);
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(new Date(at)));
    if (from < until ? hour >= from && hour < until : hour >= from || hour < until) count += (next - at) / 60000;
    at = next;
  }
  return count;
}
export function rollingNightExcess(prior: Array<{ startsAt: string; endsAt: string }>, rows: DutyRow[], dutyStart: number, dutyEnd: number, limit: number) {
  const merge = (segments: number[][]) => {
    const result: number[][] = [];
    for (const s of segments.sort((a, b) => a[0] - b[0])) { const last = result[result.length - 1]; if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]); else result.push([...s]); }
    return result;
  };
  const work = merge([...prior.map(s => [Date.parse(s.startsAt), Date.parse(s.endsAt)]), ...rows.filter(r => ["DRIVING", "OTHER_WORK"].includes(r.kind)).map(r => [Date.parse(r.startsAt), Date.parse(r.endsAt)])]);
  const night: number[][] = [];
  for (const [start, end] of work) for (let at = start; at < end;) {
    const next = Math.min(end, Math.floor(at / 60000 + 1) * 60000);
    const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(new Date(at)));
    if (hour < 4) night.push([at, next]); at = next;
  }
  const nights = merge(night); if (!nights.length) return false;
  const points = new Set<number>([dutyStart, dutyEnd]);
  for (const span of [...work, ...nights]) for (const edge of span) for (const offset of [0, 86400000]) for (const epsilon of [-1, 0, 1]) points.add(edge + offset + epsilon);
  for (const end of points) {
    if (end < dutyStart || end > dutyEnd) continue;
    const start = end - 86400000, overlap = (s: number[]) => Math.max(0, Math.min(s[1], end) - Math.max(s[0], start));
    if (nights.some(s => overlap(s) > 0) && work.reduce((n, s) => n + overlap(s), 0) > limit * 60000 + 1) return true;
  }
  return false;
}
export function planDuty(review: HoursReview, tasks: Array<Omit<DutyRow, "startsAt" | "endsAt"> & { notBefore?: string; arriveBy?: string }>) {
  const rows: DutyRow[] = [], issues: PlanIssue[] = [];
  const issue = (code: string, message: string) => { if (!issues.some(i => i.code === code && i.message === message)) issues.push({ code, message }); };
  const hgv = review.regime !== "GB_DOMESTIC";
  const restMinutes = hgv ? review.dailyRestMinutes === 540 ? 540 : 660 : 660;
  if (review.region !== "GB" || review.regime === "SPECIAL") issue("SCOPE", "Northern Ireland or special operations require a separately verified duty plan.");
  if (!review.historyConfirmed || !review.externalWorkConfirmed || !review.restCompensationConfirmed || !review.reviewedBy) issue("HISTORY", "Office review of complete history, other employment and weekly rest/compensation is required.");
  if (review.previousRestMinutes < (hgv ? 540 : 660)) issue("REST", "Insufficient verified preceding rest. GB domestic planning uses an 11-hour company rest allowance.");
  if (hgv && review.previousRestMinutes < 660 && !(review.reducedDailyRestsUsed && review.reducedDailyRestsUsed <= 3)) issue("REST_COUNT", "A preceding reduced daily rest must be included in the verified reduction count.");
  if (hgv && restMinutes === 540 && (review.reducedDailyRestsUsed || 0) >= 3) issue("REST_REDUCTION", "Three reduced daily rests have already been used between weekly rests.");
  if (hgv && (review.reducedDailyRestsUsed || 0) > 3) issue("REST_REDUCTION", "Other planned duties exceed the three reduced daily rest allowance.");
  if (Date.parse(review.previousRestEnd) > Date.parse(review.dutyStart)) issue("REST", "Duty cannot start before the previous rest finishes.");
  if (hgv && Date.parse(review.weeklyRestDeadline) > Date.parse(review.lastWeeklyRestEnd) + 6 * 86400000) issue("WEEKLY_REST_REVIEW", "Weekly rest deadline cannot be later than six 24-hour periods after the previous weekly rest ended.");
  if (hgv && Date.parse(review.lastWeeklyRestEnd) > Date.parse(review.previousRestEnd)) issue("WEEKLY_REST_REVIEW", "The previous weekly rest cannot finish after the most recent daily/weekly rest.");
  let cursor = Date.parse(review.dutyStart), drive = 0, work = 0, sinceDriveBreak = 0, sinceWorkBreak = 0, breaks = 0, splitFirst = false;
  const append = (task: Omit<DutyRow, "startsAt" | "endsAt">, minutes = task.minutes) => {
    const start = cursor; cursor += minutes * 60000;
    rows.push({ ...task, minutes, startsAt: new Date(start).toISOString(), endsAt: new Date(cursor).toISOString() });
    if (task.kind === "DRIVING") { drive += minutes; sinceDriveBreak += minutes; }
    if (["DRIVING", "OTHER_WORK"].includes(task.kind)) { work += minutes; sinceWorkBreak += minutes; }
    if (task.kind === "BREAK") { breaks += minutes; if (minutes >= 45 || splitFirst && minutes >= 30) { sinceDriveBreak = 0; splitFirst = false; } else if (minutes >= 15) splitFirst = true; if (minutes >= 15) sinceWorkBreak = 0; }
  };
  const pause = () => append({ kind: "BREAK", label: hgv ? "45-minute driving / working-time break" : "45-minute company fatigue break", address: "Office must confirm a safe stopping location", minutes: 45, breakLocationConfirmed: false });
  for (const task of tasks) {
    if (!Number.isFinite(task.minutes) || task.minutes < 0 || task.minutes > 1440) { issue("DURATION", "Invalid activity duration."); continue; }
    if (task.actual) {
      append(task);
      if (sinceDriveBreak > 270 && hgv) issue("ACTUAL_DRIVING_BREAK", "Recorded driving exceeded the break limit. Office must review the infringement before approving more work.");
      if (sinceWorkBreak > 360 && hgv) issue("ACTUAL_WORK_BREAK", "Recorded working time exceeded six hours without a qualifying break.");
      continue;
    }
    if (task.notBefore && cursor < Date.parse(task.notBefore)) {
      // Unknown waiting is work. Never silently classify customer waiting as a break or POA.
      let remaining = Math.ceil((Date.parse(task.notBefore) - cursor) / 60000);
      while (remaining > 0) {
        if (sinceWorkBreak >= 360) { pause(); remaining = Math.max(0, Math.ceil((Date.parse(task.notBefore) - cursor) / 60000)); continue; }
        const part = Math.min(remaining, 360 - sinceWorkBreak); append({ kind: "OTHER_WORK", label: "Waiting for collection window (work unless reclassified with evidence)", address: task.address, bookingId: task.bookingId, minutes: part }); remaining -= part;
      }
    }
    if (task.arriveBy && cursor > Date.parse(task.arriveBy)) issue("WINDOW", `${task.reference || "Booking"}: collection window would be missed.`);
    let left = task.minutes;
    while (left > 0) {
      const drivingTask = task.kind === "DRIVING", working = drivingTask || task.kind === "OTHER_WORK";
      if (working && (sinceWorkBreak >= 360 || drivingTask && sinceDriveBreak >= 270)) pause();
      const part = working ? Math.min(left, 360 - sinceWorkBreak, drivingTask ? 270 - sinceDriveBreak : Infinity) : left;
      append({ ...task, miles: task.miles == null ? undefined : task.minutes ? task.miles * part / task.minutes : 0 }, part); left -= part;
    }
  }
  // A 45-minute inserted break satisfies both regimes. Additional WTD-only break if needed.
  const required = hgv ? work > 540 ? 45 : work > 360 ? 30 : 0 : 0;
  if (breaks < required) issue("BREAK", "The duty needs an interrupting working-time break before the final work activity.");
  const dailyDrive = hgv ? review.allowTenHourDriving && review.tenHourDaysUsed < 2 ? 600 : 540 : 600;
  if (drive > dailyDrive) issue("DAILY_DRIVING", `Planned driving exceeds ${dailyDrive / 60} hours.`);
  if (hgv && review.allowTenHourDriving && review.tenHourDaysUsed >= 2 && drive > 540) issue("EXTENSION", "Both ten-hour driving extensions have already been used this week.");
  if ((!hgv || review.regime === "MIXED") && work > 660) issue("DOMESTIC_DUTY", "GB domestic/mixed driving exceeds 11 hours of duty excluding breaks.");
  if (hgv && cursor + restMinutes * 60000 > Date.parse(review.previousRestEnd) + 24 * 3600000) issue("DAILY_REST", `The plan does not leave ${restMinutes / 60} hours daily rest within 24 hours of the previous rest ending.`);
  if (hgv && cursor > Date.parse(review.weeklyRestDeadline)) issue("WEEKLY_REST", "Weekly rest must begin before this duty finishes. Check six 24-hour periods and compensation.");
  // Crossing a fixed week/reference boundary needs separate budgets, never charge it to the wrong week.
  if (rows.length && dutyWeek(rows[0].startsAt) !== dutyWeek(rows[rows.length - 1].endsAt)) issue("WEEK_BOUNDARY", "Duty crosses a fixed-week boundary. Separate weekly budgets must be reviewed.");
  if (hgv && review.currentWeekDriving + drive > 3360) issue("WEEK_DRIVING", "Weekly driving would exceed 56 hours.");
  if (hgv && review.previousWeekDriving + review.currentWeekDriving + drive > 5400) issue("FORTNIGHT_DRIVING", "Driving across the two fixed weeks would exceed 90 hours.");
  if (hgv && review.currentWeekWork + work > 3600) issue("WEEK_WORK", "Weekly working time would exceed 60 hours.");
  if (cursor > Date.parse(review.referenceUntil) || Date.parse(review.dutyStart) < Date.parse(review.referenceFrom)) issue("REFERENCE", "This duty is outside the reviewed working-time reference period.");
  if ((hgv || !review.optOut48) && (review.referenceWorkMinutes + work > review.referenceWeeks * 2880 || work > review.referenceRemainingMinutes)) issue("AVERAGE_WORK", "The plan exceeds the reviewed 48-hour average working-time allowance.");
  if (hgv && rows.some(r => ["DRIVING", "OTHER_WORK"].includes(r.kind) && nightMinutes(r.startsAt, r.endsAt) > 0)) {
    const limit = review.nightAgreementLimitMinutes && review.agreementReference.trim() ? review.nightAgreementLimitMinutes : 600;
    if (work > limit) issue("NIGHT_WORK", `Night work triggers a ${limit / 60}-hour working-time limit in 24 hours.`);
  }
  if (hgv && rollingNightExcess(review.priorWorkIntervals || [], rows, Date.parse(review.dutyStart), cursor, review.nightAgreementLimitMinutes && review.agreementReference.trim() ? review.nightAgreementLimitMinutes : 600)) issue("ROLLING_NIGHT_WORK", "Combined recorded/external work exceeds the applicable night-work limit in a rolling 24-hour period.");
  const breakReview = rows.some(r => r.kind === "BREAK" && !r.breakLocationConfirmed);
  return { rows, issues, status: issues.length ? "BLOCKED" : breakReview ? "NEEDS_REVIEW" : "READY", dailyRestMinutes: restMinutes, drivingMinutes: drive, workingMinutes: work, breakMinutes: breaks, startsAt: review.dutyStart, endsAt: new Date(cursor).toISOString(), nextEarliestStart: new Date(cursor + restMinutes * 60000).toISOString(), rulesVersion: "GB-2026-12-14-v1" };
}
