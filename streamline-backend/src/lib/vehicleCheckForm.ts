import PDFDocument from "pdfkit";
import path from "path";
import { hgvCheckFormPdf, hgvCheckKind } from "./hgvCheckForm";

type CheckItem = { key: string; label: string };
type CheckVehicle = { registration?: string | null; category?: string; results?: Record<string, string>; signature?: string; signedBy?: string };
export type VehicleCheckForm = {
  driver: string; date?: string; category: string; items: CheckItem[]; vehicles: CheckVehicle[];
  notes?: string[]; defectReference?: string; sheetReference?: string;
};

// The wording and two-vehicle columns follow the supplied pre-use summary.
const labels: Record<string, string> = {
  SAFETY_FEATURES: "Do you understand how the safety features operate if fitted to this vehicle e.g. Park Brake Warning? Y/N",
  DRIVING_CONTROLS: "Driving Controls Condition - Wear & Operation",
  PARK_BRAKE_WARNING: "'Park Brake Off / Door Open' Warning Device - Is it Fitted & Operational?",
  HORN_BRAKES_ALARMS: "Horn, Brakes, Reverse Alarm & Instrument Warning Devices - Correct Operation",
  SEAT_BELTS: "Seat Belts Undamaged & Operate Correctly (Test Seat Belt Off Warning Device) - BELTS MUST BE WORN",
  CAB_DOCUMENTS: "Cab Documentation, Sign & Emergency Bump Cards (Must be carried at all times)",
  HEIGHT_CLEARANCE: "Luton Box Height Awareness, Clearance Check & Vehicle Height Indicator",
  CAB_SECURITY: "Loose Items - Stowed Securely in Cab",
  DASHCAM: "Dashcam / Front Facing Camera (If fitted, does it power up? Is it secure & aligned?)",
  MIRRORS: "Mirrors - Secure, Undamaged & Correctly Aligned",
  LIGHTS: "All Lights, Indicators & Reflectors - Working, Clear, Undamaged & Visible",
  TYRES: "Tyres: Visual Check for Inflation, Tread Wear, Damage - Sidewall Cuts & or Bulges",
  WHEELS: "Wheels & Wheel Nuts - Visual Check for Condition & Security",
  FLUIDS: "Engine Fluids: Oil, Coolant, Screenwash, AdBlue - Levels Sufficient & No Leaks",
  EXHAUST: "Exhaust - Secure, Visual Check for Condition & Excessive Smoke",
  BODYWORK: "Bodywork: Cab Steps, Doors, Locks, Luton Box Bodywork & Roof Intact",
  LOAD_SECURITY: "Load Secured Adequately (Distributed & secured with straps/restraints)",
  WINDSCREEN_WIPERS: "Windscreen, Wipers & Washers - Clear & Unobstructed",
  TAIL_LIFT_CONDITION: "Secure & Undamaged",
  TAIL_LIFT_OPERATION: "Operated Correctly",
  TAIL_LIFT_SAFETY: "Safety Devices, Locking Mechanisms, Legs/Stands - In Place, Secure & Operate Correctly",
  TAIL_LIFT_LEAKS: "Free from Leaks - Air, Fluid, Gas",
};

/** Keep the exact supplied van artwork; only the diagrams are image assets, not the form. */
export function drawVehicleDamageDiagram(doc: PDFKit.PDFDocument, x: number, y: number, luton: boolean) {
  doc.save();
  doc.font("Helvetica-Bold").fontSize(7).fillColor("#071d49").text(luton ? "3.5t LUTON WITH TAIL LIFT" : "PANEL VAN", x, y, { width: 259, align: "center" });
  const asset = path.resolve(__dirname, "../../assets", luton ? "luton-tail-lift-damage.png" : "van-damage-reference.png");
  // Reorient each original view separately. Side, front and rear views stand on their wheels;
  // the roof view remains overhead. PDF clipping preserves the original artwork without stretching.
  const crops = luton ? [[30, 95, 335, 825], [400, 95, 340, 815], [765, 90, 365, 825], [375, 935, 345, 365], [760, 935, 355, 365]] :
    [[18, 29, 51, 137], [73, 29, 58, 137], [134, 29, 62, 137], [73, 172, 59, 60], [136, 172, 60, 60]];
  const slots = [[20, 17, 45, 115], [77, 15, 158, 43], [77, 62, 158, 43], [101, 109, 42, 30], [169, 109, 42, 30]];
  crops.forEach(([sx, sy, sw, sh], i) => {
    const [dx, dy, w, h] = slots[i], rotate = i > 0;
    const scale = Math.min(w / (rotate ? sh : sw), h / (rotate ? sw : sh));
    const drawW = (rotate ? sh : sw) * scale, drawH = (rotate ? sw : sh) * scale;
    doc.save().translate(x + dx + (w - drawW) / 2, y + dy + (h - drawH) / 2);
    doc.rect(0, 0, drawW, drawH).clip();
    if (rotate) doc.translate(drawW, 0).rotate(90);
    doc.image(asset, -sx * scale, -sy * scale, { width: (luton ? 1168 : 202) * scale });
    doc.restore();
  });
  doc.restore();
}

export function vehicleCheckFormPdf(input: VehicleCheckForm): Promise<Buffer> {
  const hgv = hgvCheckKind(input.category);
  if (hgv) return hgvCheckFormPdf(input, hgv);
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 24, info: { Title: "Driver vehicle pre-use check summary" } });
    const chunks: Buffer[] = []; doc.on("data", b => chunks.push(b)); doc.on("error", reject); doc.on("end", () => resolve(Buffer.concat(chunks)));
    const navy = "#071d49", blue = "#1688e6", width = doc.page.width - 48, left = 24, labelWidth = width - 150;
    const text = (value: string, x: number, y: number, w: number, size = 7.4, bold = false, color = "#111827") => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color).text(value, x, y, { width: w, lineGap: 0 });
    const box = (x: number, y: number, w: number, h: number, fill = "white") => doc.lineWidth(0.6).rect(x, y, w, h).fillAndStroke(fill, "#263443");
    const date = input.date && /^\d{4}-\d{2}-\d{2}/.test(input.date) ? new Date(input.date.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : input.date || "";
    box(left, 24, width - 174, 26, navy);
    text(/7[.,]5|class|rigid|artic/i.test(input.category) ? "Driver - Vehicle Pre-Use Check Summary" : "Driver - Van & 3.5t Luton Pre-Use Check Summary", left + 6, 31, width - 185, 10.8, true, "white");
    // Use the original branded artwork from the supplied sheet, clipped to the logo alone.
    const logoScale = 163 / 243, logoLeft = left + width - 163;
    doc.save().rect(logoLeft, 24, 163, 39).clip();
    doc.image(path.resolve(__dirname, "../../assets/checksheet-logo-reference.jpg"), logoLeft - 617 * logoScale, 24 - 26 * logoScale, { width: 896 * logoScale });
    doc.restore();
    text("In the event any accident or incident is recorded, please retain a copy as part of the accident investigation pack.", left, 55, width - 177, 7.4);
    if (input.sheetReference) text("Sheet reference: " + input.sheetReference, left, 72, width, 6.5);
    box(left, 80, 85, 24, navy); text("Driver Name", left + 5, 87, 78, 9, true, "white");
    box(left + 85, 80, width - 235, 24); text(input.driver, left + 90, 88, width - 245, 8);
    box(left + width - 150, 80, 42, 24, navy); text("Date", left + width - 145, 87, 36, 9, true, "white");
    box(left + width - 108, 80, 108, 24); text(date, left + width - 104, 88, 100, 8);
    box(left, 110, labelWidth - 10, 33, "#eeeeee");
    text("ITEMS TO BE CHECKED ON EVERY SHIFT:", left + 5, 116, 90, 7.3, true);
    text("TICK = Satisfactory     CROSS = Action Required\nN/A = Not Applicable", left + 101, 116, labelWidth - 115, 7.4);
    for (let i = 0; i < 2; i++) {
      box(left + labelWidth + i * 75, 110, 75, 14, navy); text("Vehicle " + (i + 1), left + labelWidth + i * 75 + 4, 113, 67, 8, true, "white");
      box(left + labelWidth + i * 75, 124, 75, 19); text(input.vehicles[i]?.registration || "", left + labelWidth + i * 75 + 4, 127, 67, 7.4);
      text(input.vehicles[i]?.category || "", left + labelWidth + i * 75 + 4, 135, 67, 6);
    }
    let y = 149, alternate = false;
    const section = (title: string, fill = blue) => { box(left, y, width, 18, fill); text(title, left + 5, y + 4, width - 10, 9, true, "white"); y += 18; };
    const mark = (value: string | undefined, cx: number, cy: number) => {
      doc.lineWidth(0.8).strokeColor("#111827").rect(cx - 5, cy - 5, 10, 10).stroke();
      if (value === "PASS") doc.moveTo(cx - 3, cy).lineTo(cx - 0.5, cy + 3).lineTo(cx + 4, cy - 3).stroke();
      else if (value === "DEFECT") { doc.moveTo(cx - 3, cy - 3).lineTo(cx + 3, cy + 3).moveTo(cx + 3, cy - 3).lineTo(cx - 3, cy + 3).stroke(); }
      else if (value) { doc.rect(cx - 7, cy - 6, 28, 13).fill("white"); text(value, cx - 6, cy - 3, 35, 7); }
    };
    const row = (item: CheckItem) => {
      const label = labels[item.key] || item.label;
      const h = Math.max(16, doc.font("Helvetica").fontSize(7.4).heightOfString(label, { width: labelWidth - 10 }) + 5);
      if (y + h > 780) { doc.addPage(); y = 24; section("Additional vehicle checks", navy); }
      box(left, y, labelWidth, h, alternate ? "#d9eafa" : "white"); text(label, left + 5, y + 3, labelWidth - 10);
      for (let i = 0; i < 2; i++) { box(left + labelWidth + i * 75, y, 75, h, alternate ? "#d9eafa" : "white"); mark(input.vehicles[i]?.results?.[item.key], left + labelWidth + i * 75 + 37.5, y + h / 2); }
      alternate = !alternate; y += h;
    };
    section("General Items"); input.items.filter(i => !i.key.startsWith("TAIL_LIFT")).forEach(row);
    section("Ancillary / Specialist Equipment Section (Tail Lifts)", navy); input.items.filter(i => i.key.startsWith("TAIL_LIFT")).forEach(row);
    // Keep both complete five-view diagrams together; never hide a check to make space.
    if (y + 271 > doc.page.height - 24) { doc.addPage(); y = 24; }
    y += 7; section("Vehicle damage diagrams - mark and describe any defects", navy);
    drawVehicleDamageDiagram(doc, left + 3, y + 5, false); drawVehicleDamageDiagram(doc, left + width / 2 + 6, y + 5, true); y += 150;
    box(left, y, 145, 22, "#eeeeee"); text("Defect Report Summary", left + 5, y + 6, 135, 8, true);
    box(left + 145, y, width - 145, 22);
    const summary = (input.notes || []).filter(Boolean).join(" / ");
    if (summary) text(doc.font("Helvetica").fontSize(7.4).heightOfString(summary, { width: width - 155 }) <= 16 ? summary : "See recorded check details on the following page.", left + 150, y + 4, width - 155);
    y += 22;
    box(left, y, 145, 20, "#eeeeee"); text("Defect Book Reference Number", left + 5, y + 6, 135, 7.4, true);
    box(left + 145, y, width - 145, 20); text(input.defectReference || "", left + 150, y + 6, width - 155); y += 26;
    box(left, y, width, 48, blue);
    text("I have followed the company equipment check and Defect Reporting procedures in accordance with instructions and I confirm that all items have been properly checked and defects reported.", left + 5, y + 5, width - 10, 8, true, "white");
    text("Signature ______________________________   Date __________________", left + 5, y + 31, width - 10, 8, true, "white");
    const extra = (input.notes || []).filter(Boolean);
    const signed = input.vehicles.filter(v => v.signature || v.signedBy);
    if (extra.length || signed.length) {
      doc.addPage(); y = 24; section("Recorded check details and signatures", navy);
      text(input.driver + " | " + date + " | " + input.category, left, y + 6, width, 9, true); y += 28;
      for (const note of extra) {
        const h = doc.font("Helvetica").fontSize(9).heightOfString(note, { width });
        if (y + h > doc.page.height - 30) { doc.addPage(); y = 24; }
        text(note, left, y, width, 9); y += h + 10;
      }
      for (const vehicle of signed) {
        if (y + 85 > doc.page.height - 24) { doc.addPage(); y = 24; }
        text([vehicle.registration, vehicle.signedBy].filter(Boolean).join(" - "), left, y, width, 9, true); y += 17;
        if (vehicle.signature) { try { doc.image(Buffer.from(vehicle.signature.split(",")[1], "base64"), left, y, { fit: [180, 45] }); } catch { text("Signature image unavailable - check the original record.", left, y, width, 9); } }
        y += 60;
      }
    }
    doc.end();
  });
}
