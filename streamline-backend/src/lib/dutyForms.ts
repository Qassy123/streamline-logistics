import { routeFormTemplatePdf } from "./routeFormTemplate";
import { vehicleCheckFormPdf } from "./vehicleCheckForm";
import PDFDocument from "pdfkit";
import fs from "fs";
import path from "path";
import { DriverPortalError } from "./driverPortal";
import { nightMinutes } from "./dutyRules";
import type { DutyPlan } from "./dutyPlanning";
import type { PaperIssue, PaperActual, RecordedPaperStop } from "./paperDuty";

export const preUseItems = [
  ["SAFETY_FEATURES", "Understand fitted safety features / park brake warning"],
  ["DRIVING_CONTROLS", "Driving controls: condition, wear and operation"],
  ["PARK_BRAKE_WARNING", "Park brake off / door open warning (if fitted)"],
  ["HORN_BRAKES_ALARMS", "Horn, brakes, reverse alarm and warning instruments"],
  ["SEAT_BELTS", "Seat belts undamaged and operating correctly"],
  ["CAB_DOCUMENTS", "Cab documents, signs and emergency bump cards"],
  ["HEIGHT_CLEARANCE", "Vehicle / Luton height awareness and clearance indicator"],
  ["CAB_SECURITY", "Loose items stowed securely in cab"],
  ["DASHCAM", "Dashcam powers up, secure and aligned (if fitted)"],
  ["MIRRORS", "Mirrors secure, undamaged and correctly aligned"],
  ["LIGHTS", "Lights, indicators and reflectors working, clear and visible"],
  ["TYRES", "Tyres: inflation, tread, damage, sidewall cuts and bulges"],
  ["WHEELS", "Wheels and wheel nuts: condition and security"],
  ["FLUIDS", "Oil, coolant, screenwash and AdBlue: levels and leaks"],
  ["EXHAUST", "Exhaust secure, condition and excessive smoke"],
  ["BODYWORK", "Cab steps, doors, locks, Luton bodywork and roof"],
  ["LOAD_SECURITY", "Load distribution and security of straps / restraints"],
  ["WINDSCREEN_WIPERS", "Windscreen, wipers and washers clear and working"],
  ["TAIL_LIFT_CONDITION", "Tail lift / specialist equipment secure and undamaged"],
  ["TAIL_LIFT_OPERATION", "Tail lift operates correctly"],
  ["TAIL_LIFT_SAFETY", "Tail lift safety devices, locks, legs / stands"],
  ["TAIL_LIFT_LEAKS", "Tail lift free from air, fluid and gas leaks"],
] as const;
export function checkList(category: string) {
  const items: Array<{ key: string; label: string; optional: boolean }> = preUseItems.map(([key, label]) => ({ key, label, optional: ["PARK_BRAKE_WARNING", "DASHCAM"].includes(key) || key.startsWith("TAIL_LIFT") && category !== "Luton Tail Lift Van" }));
  if (/7[.,]5|class|rigid|artic/i.test(category)) items.push(...[
    ["AIR_BRAKES", "Air pressure, brake system and air leaks"], ["TACHOGRAPH", "Tachograph, driver card and required records"], ["SIDEGUARDS", "Sideguards, spray suppression and underrun protection"],
    ...(/class\s*1|c\+e|artic/i.test(category) ? [["COUPLING", "Fifth wheel, coupling security and trailer parking brake"], ["TRAILER_LINES", "Trailer air / electrical lines and connections"], ["TRAILER_CHECK", "Trailer lights, tyres, brakes, body and load security"]] : []),
  ].map(([key, label]) => ({ key, label, optional: false })));
  return items;
}
export function signature(value: unknown) {
  if (typeof value !== "string" || value.length > 180000 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value)) throw new DriverPortalError(400, "Draw your signature before submitting.");
  const b = Buffer.from(value.slice(value.indexOf(",") + 1), "base64");
  if (b.length < 120 || b.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new DriverPortalError(400, "Use a valid PNG signature.");
  const width = b.readUInt32BE(16), height = b.readUInt32BE(20);
  if (width < 100 || width > 1000 || height < 50 || height > 500) throw new DriverPortalError(400, "Use the signature drawing box.");
  return value;
}
export const clock = (at: string | Date | null | undefined) => at ? new Date(at).toLocaleString("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "";
export const elapsed = (minutes: number) => { const total = Math.round(minutes); return `${Math.floor(total / 60).toString().padStart(2, "0")}:${(total % 60).toString().padStart(2, "0")}`; };
export function activityTotals(activities: Array<{ kind: string; startedAt: Date | string; endedAt: Date | string | null }>, end = new Date()) {
  let working = 0, driving = 0, breaks = 0, poa = 0, night = 0;
  for (const a of activities) {
    const until = a.endedAt || end, span = Math.max(0, (+new Date(until) - +new Date(a.startedAt)) / 60000);
    if (["WORK", "OTHER_WORK", "DRIVING"].includes(a.kind)) { working += span; night += nightMinutes(new Date(a.startedAt).toISOString(), new Date(until).toISOString(), 18, 6); }
    if (a.kind === "DRIVING") driving += span;
    if (["BREAK", "REST"].includes(a.kind)) breaks += span;
    if (a.kind === "POA") poa += span;
  }
  return { working, driving, breaks, poa, night };
}
type Table = { columns: string[]; widths: number[]; rows: string[][] };
function formPdf(title: string, landscape: boolean, header: string[], table: Table, footer: string[], signatures: string[] = []) {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: landscape ? "landscape" : "portrait", margin: 24 }); const chunks: Buffer[] = [];
    doc.on("data", b => chunks.push(b)); doc.on("error", reject); doc.on("end", () => resolve(Buffer.concat(chunks)));
    const width = doc.page.width - 48;
    const heading = () => {
      doc.rect(24, 24, width, 48).fill("#071D49");
      const logo = path.resolve(__dirname, "../../assets/invoice-logo.png");
      if (fs.existsSync(logo)) { doc.save().rect(29, 27, 155, 40).clip().image(logo, 29, 27 - 35, { width: 155 }).restore(); }
      doc.fillColor("white").font("Helvetica-Bold").fontSize(15).text(title, 195, 40, { width: width - 180, align: "right" });
      doc.fillColor("#071D49").font("Helvetica").fontSize(9); let y = 84;
      for (const line of header) { doc.text(line, 26, y, { width: width - 4 }); y = doc.y + 4; }
      return y + 10;
    };
    let y = heading();
    const cells = (row: string[], height: number, head = false) => { let x = 24; row.forEach((v, i) => {
      doc.rect(x, y, table.widths[i], height).fillAndStroke(head ? "#071D49" : "#FFFFFF", "#64748B");
      doc.fillColor(head ? "white" : "#071D49").font(head ? "Helvetica-Bold" : "Helvetica").fontSize(head ? 7 : 8).text(v || "", x + 4, y + 5, { width: table.widths[i] - 8, height: height - 8 }); x += table.widths[i];
    }); y += height; };
    const head = () => cells(table.columns, 32, true); head();
    for (const row of table.rows.length ? table.rows : [table.columns.map(() => "")]) {
      const height = Math.max(landscape ? 30 : 19, ...row.map((v, i) => doc.font("Helvetica").fontSize(8).heightOfString(v || "", { width: table.widths[i] - 8 }) + (landscape ? 12 : 9)));
      if (y + height > doc.page.height - 90) { doc.addPage(); y = heading(); head(); }
      cells(row, height);
    }
    for (const line of footer) { if (y + 30 > doc.page.height - 25) { doc.addPage(); y = heading(); } doc.fillColor("#071D49").font("Helvetica").fontSize(9).text(line, 26, y + 10, { width: width - 4 }); y = doc.y + 4; }
    for (const sig of signatures.filter(Boolean)) { if (y + 55 > doc.page.height - 25) { doc.addPage(); y = heading(); } try { doc.image(Buffer.from(sig.split(",")[1], "base64"), 28, y + 8, { fit: [180, 45] }); } catch {} y += 60; }
    doc.end();
  });
}
export async function routeFormPdf(plan: DutyPlan, actual: { jobs: Array<{ id: string; customerReference?: string | null; driverStops: Array<{ id: string; address: string; arrivedAt: Date | null; completedAt: Date | null }> }> }, fields: Record<string, string> = {}) {
  const rows = plan.rows.map(r => {
    const stop = r.kind === "OTHER_WORK" ? actual.jobs.find(j => j.id === r.bookingId)?.driverStops.find(s => r.stopId ? s.id === r.stopId : s.address === r.address) : undefined;
    return [r.customerId || "", r.customer || "", r.label + "\n" + r.address, r.reference || "", r.postcode || "", clock(r.startsAt), clock(stop?.arrivedAt), clock(r.endsAt), ""];
  });
  const notes = [fields.draft === "true" ? "DRAFT - NOT APPROVED FOR DISPATCH" : "", ...plan.issues.map(i => i.message), fields.notes || ""];
  for (const job of actual.jobs) for (const stop of job.driverStops) if (stop.completedAt) notes.push(stop.address + ": collected / delivered " + clock(stop.completedAt) + ". This is not a departure timestamp.");
  return routeFormTemplatePdf({ route: plan.day + " / " + plan.id.slice(0,8), collectionReference: fields.collectionReference || actual.jobs.map(j => j.customerReference).filter(Boolean).join(" / "), driver: plan.driverName, vehicle: plan.registration, date: plan.day,
    start: clock(plan.startsAt), finish: clock(plan.endsAt), trailer: fields.trailer, trailerEnd: fields.trailerEnd, mileageStart: fields.odoStart, mileageEnd: fields.odoEnd,
    fuelEnd: fields.fuel, adBlueEnd: fields.adBlue, fuelDrawn: fields.fuelDrawn, adBlueDrawn: fields.adBlueDrawn, contact: fields.transportContact }, rows, notes);
}
export async function preUsePdf(driver: string, category: string, checks: Array<{ registrationSnapshot: string | null; items: unknown; notes: string | null; createdAt: Date }>): Promise<Buffer> {
  if (checks.length > 2) {
    const { PDFDocument: CombinedPdf } = await import("pdf-lib"); const combined = await CombinedPdf.create();
    for (let i = 0; i < checks.length; i += 2) { const part = await CombinedPdf.load(await preUsePdf(driver, category, checks.slice(i, i + 2))); for (const page of await combined.copyPages(part, part.getPageIndices())) combined.addPage(page); }
    return Buffer.from(await combined.save());
  }
  const first = checks[0], second = checks[1], values = (c: typeof first) => (c?.items || {}) as Record<string, string>;
  const a = values(first), b = values(second);
  const checklist = [...new Map([...checkList(a._CATEGORY || category), ...(second ? checkList(b._CATEGORY || category) : [])].map(i => [i.key, i])).values()];
  return vehicleCheckFormPdf({ driver, category, date: first?.createdAt?.toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "long", year: "numeric" }), items: checklist,
    vehicles: checks.map(c => { const v = values(c); return { registration: c.registrationSnapshot, category: v._CATEGORY || category, results: v, signature: v._SIGNATURE, signedBy: v._SIGNED_BY }; }),
    notes: checks.map((c, i) => `Vehicle ${i + 1}: ${c.notes || "No defect notes recorded"}`), defectReference: [a._DEFECT_REFERENCE, b._DEFECT_REFERENCE].filter(Boolean).join(" / ") });
}
export function timeFormPdf(driver: string, weekEnding: string, agency: string, rows: string[][], footer: string[], signatures: string[]) {
  const widths = [34, 48, 59, 42, 55, 52, 52, 68, 52, 52, 47, 45, 45, 55, 68];
  return formPdf("DAILY TIME SHEET", true, [`Driver: ${driver}    Week ending: ${weekEnding}    Agency: ${agency || "—"}`, "Actual activities and signatures are recorded separately from planned duty. Pay follows the agreed employee policy."],
    { columns: ["Day", "Date", "Veh reg", "Trailer", "Route", "Planned start", "Actual start", "Signature start", "Planned finish", "Actual finish", "Basic paid hrs", "OT @1.5", "OT @2.0", "Dark 18–06", "Signature finish"], widths: widths.map(w => w * (841.89 - 48) / widths.reduce((a, b) => a + b, 0)), rows }, footer, signatures);
}

const identity = (issue: PaperIssue) => `Driver: ${issue.plan.driverName}    Vehicle: ${issue.plan.registration} (${issue.plan.vehicleCategory})    Duty date: ${issue.plan.day}`;
export function paperRoutePdf(issue: PaperIssue, actual?: PaperActual & { enteredBy?: string }, recorded: RecordedPaperStop[] = []) {
  const p = issue.plan, rows: string[][] = [];
  for (const row of p.rows) {
    const stop = actual?.stops.find(s => s.bookingId === row.bookingId && s.label.trim().toLowerCase() === row.label.trim().toLowerCase() && s.address.trim().toLowerCase() === row.address.trim().toLowerCase());
    const matches = row.kind === "OTHER_WORK" ? recorded.filter(s => s.bookingId === row.bookingId && s.label.trim().toLowerCase() === row.label.trim().toLowerCase() && s.address.trim().toLowerCase() === row.address.trim().toLowerCase()) : [];
    const clicked = matches.length === 1 ? matches[0] : undefined;
    rows.push([row.customer || "", row.reference || "", row.label, row.address, clock(row.startsAt), clock(row.endsAt), clock(stop?.arrival || clicked?.arrivedAt), clock(stop?.departure)]);
  }
  if (!issue.returnEstimated) rows.push(["", "", "Return to depot - driver records journey and finish", issue.depot, "", "", "", actual ? clock(actual.actualFinish) : ""]);
  if (actual) for (const stop of actual.stops.filter(s => !p.rows.some(r => r.bookingId === s.bookingId && r.label.trim().toLowerCase() === s.label.trim().toLowerCase() && r.address.trim().toLowerCase() === s.address.trim().toLowerCase()))) rows.push([issue.jobs.find(j => j.id === stop.bookingId)?.customer || "", issue.jobs.find(j => j.id === stop.bookingId)?.reference || "", stop.label, stop.address, "", "", clock(stop.arrival), clock(stop.departure)]);
  if (!actual) for (const job of issue.jobs.filter(j => j.commercial)) for (let i = 0; i < 8; i++) rows.push([job.customer, job.reference, `Stop ${i + 1}`, "", "", "", "", ""]);
  if (!actual && issue.jobs.some(j => !j.commercial)) for (let i = 0; i < 2; i++) rows.push(["", "", "Additional stop / notes", "", "", "", "", ""]);
  const f = actual?.fields;
  const templateRows = rows.map(row => [p.rows.find(r => r.reference === row[1])?.customerId || "", row[0], row[2] + "\n" + row[3], row[1], p.rows.find(r => r.address === row[3])?.postcode || "", row[4], row[6], row[5], row[7]]);
  const notes = [...issue.warnings, ...recorded.filter(s => s.enRouteAt || s.arrivedAt || s.completedAt).map(s => (issue.jobs.find(j => j.id === s.bookingId)?.reference || "") + " - " + s.label + ": En route " + (clock(s.enRouteAt) || "not recorded") + "; Arrived " + (clock(s.arrivedAt) || "not recorded") + "; " + (s.type === "COLLECTION" ? "Goods collected " : "Delivered / completed ") + (clock(s.completedAt) || "not recorded") + ". Completion is not a departure time.")];
  if (actual?.fields.notes) notes.push(actual.fields.notes);
  return routeFormTemplatePdf({ route: issue.jobs.map(j => j.reference).join(" / "), collectionReference: issue.jobs.map(j => j.collectionReference).filter(Boolean).join(" / "), driver: p.driverName, vehicle: p.registration, category: p.vehicleCategory, date: p.day,
    start: clock(actual?.actualStart || p.startsAt), finish: clock(actual?.actualFinish || p.endsAt), mileageStart: f?.odoStart, mileageEnd: f?.odoEnd, trailer: f?.trailer,
    trailerEnd: f?.trailerEnd, fuelEnd: f?.fuel, adBlueEnd: f?.adBlue, fuelDrawn: f?.fuelDrawn, adBlueDrawn: f?.adBlueDrawn, contact: f?.transportContact }, templateRows, notes);
}
export function paperCheckPdf(issue: PaperIssue) {
  return vehicleCheckFormPdf({ driver: issue.plan.driverName, date: issue.plan.day, category: issue.plan.vehicleCategory,
    items: checkList(issue.plan.vehicleCategory), vehicles: [{ registration: issue.plan.registration, category: issue.plan.vehicleCategory }], sheetReference: issue.id.slice(0, 8) });
}
export function paperTimePdf(issue: PaperIssue, actual?: PaperActual & { enteredBy?: string }) {
  const rows = actual ? actual.activities.map(a => [a.kind, clock(a.startsAt), clock(a.endsAt), elapsed((Date.parse(a.endsAt) - Date.parse(a.startsAt)) / 60000), ""]) : Array.from({ length: 9 }, () => ["", "", "", "", ""]);
  return formPdf(actual ? "COMPLETED ACTUAL DUTY TIME SHEET" : "DAILY TIME SHEET - COMPLETE IN PEN", true,
    [identity(issue), `Sheet: ${issue.id.slice(0, 8)}    Planned start: ${clock(issue.plan.startsAt)}    Planned finish: ${clock(issue.plan.endsAt)}${!issue.returnEstimated ? " + return travel" : ""}`, `Depot: ${issue.depot}. Duty ends after the return journey. Record every period in order with no gaps.`],
    { columns: ["Activity: DRIVING / OTHER WORK / BREAK / POA", "Actual start (date + time)", "Actual finish (date + time)", "Duration", "Notes / duties"], widths: [230, 130, 130, 80, 224], rows },
    ["Actual duty start: __________________    Actual duty finish (after depot return): __________________", `Trailer start / finish: ${actual?.fields.trailer || "____________"} / ${actual?.fields.trailerEnd || "____________"}    Fuel drawn: ${actual?.fields.fuelDrawn || "____________"}    AdBlue drawn: ${actual?.fields.adBlueDrawn || "____________"}`, actual ? `Signed original attached. Office transcription by ${actual.enteredBy || "Office"}; planned timings have not been substituted for actual records.` : "Start signature: ______________________    Finish signature: ______________________    Date: ______________", "Actual breaks and driving determine the hours record. HGV tachograph requirements remain separate."]);
}
