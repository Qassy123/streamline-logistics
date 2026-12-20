import PDFDocument from "pdfkit";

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

/** Native PDF paths: five orthographic views, suitable for annotating damage in pen. */
export function drawVehicleDamageDiagram(doc: PDFKit.PDFDocument, x: number, y: number, luton: boolean) {
  const line = (a: number, b: number, c: number, d: number) => doc.moveTo(a, b).lineTo(c, d).stroke();
  const wheel = (cx: number, cy: number) => {
    // Compensate for the compact body proportions so wheels stay circular on the page.
    const ratio = 0.52 / 0.85;
    doc.ellipse(cx, cy, 6.5, 6.5 * ratio).fillAndStroke("#343b43", "#111827");
    doc.ellipse(cx, cy, 3.4, 3.4 * ratio).fillAndStroke("#eeeeee", "#111827");
    doc.ellipse(cx, cy, 1, ratio).fill("#64748b");
  };
  doc.save().translate(x, y).lineWidth(0.65).strokeColor("#263443");
  doc.font("Helvetica-Bold").fontSize(7).fillColor("#071d49").text(luton ? "3.5t LUTON WITH TAIL LIFT" : "PANEL VAN", 0, 0, { width: 259, align: "center" });
  const side = (left: number, mirror: boolean) => {
    // The reference groups roof and side views vertically, with front/rear underneath.
    // Use a compact wheelbase/body ratio rather than a stretched side elevation.
    doc.save().translate(left + 33, 17).rotate(90).scale(0.52, 0.85);
    if (mirror) doc.translate(151, 0).scale(-1, 1);
    if (luton) {
      doc.rect(40, 0, 105, 31).fillAndStroke("#fafafa", "#263443");
      doc.moveTo(39, 2).lineTo(29, 2).lineTo(29, 7).lineTo(17, 7).lineTo(6, 20).lineTo(2, 23).lineTo(2, 32).lineTo(43, 32).closePath().fillAndStroke("#f4f6f8", "#263443");
      doc.moveTo(18, 9).lineTo(28, 9).lineTo(28, 19).lineTo(10, 19).closePath().fillAndStroke("#dce8ef", "#263443");
      line(32, 8, 32, 30); line(34, 21, 38, 21); line(44, 31, 143, 31);
      // Upright tail-lift platform, hinges, folded support arms and hydraulic ram.
      doc.rect(145, 7, 3, 25).fillAndStroke("#e8edf1", "#263443");
      line(134, 33, 147, 33); line(135, 33, 143, 28); line(139, 33, 146, 22);
      doc.circle(145, 31, 1.1).fill("#263443");
    } else {
      doc.moveTo(2, 31).lineTo(2, 24).lineTo(7, 21).lineTo(20, 7).bezierCurveTo(24, 3, 32, 1, 40, 1).lineTo(137, 1).bezierCurveTo(144, 1, 148, 5, 148, 11).lineTo(148, 31).closePath().fillAndStroke("#f7f8f9", "#263443");
      doc.moveTo(22, 8).lineTo(36, 6).lineTo(36, 20).lineTo(10, 20).closePath().fillAndStroke("#dce8ef", "#263443");
      doc.roundedRect(40, 6, 24, 14, 2).fillAndStroke("#e6edf2", "#263443");
      doc.roundedRect(69, 5, 66, 19, 2).stroke();
      line(38, 5, 38, 31); line(66, 3, 66, 31); line(69, 27, 142, 27);
      line(41, 23, 47, 23); line(70, 22, 76, 22); line(141, 5, 141, 30);
    }
    doc.rect(2, 24, 3, 4).fillAndStroke("#e4e8ed", "#263443");
    doc.rect(145, 20, 2, 6).fillAndStroke("#c56b65", "#263443");
    wheel(25, 32); wheel(121, 32); line(34, 34, 112, 34);
    doc.restore();
  };
  side(91, false); side(157, true);
  // Roof at the left, two side views alongside it, just like the supplied diagram.
  doc.save().translate(58, 17).rotate(90).scale(0.52, 0.85);
  doc.roundedRect(0, 0, 148, 25, 5).fillAndStroke("#fafafa", "#263443");
  doc.roundedRect(4, 3, 28, 19, 3).stroke();
  doc.rect(7, 3, 15, 19).fillAndStroke("#dce8ef", "#263443");
  line(35, 1, 35, 24); line(140, 1, 140, 24);
  for (let i = 0; i < (luton ? 2 : 4); i++) line(42, 5 + i * (luton ? 14 : 5), 133, 5 + i * (luton ? 14 : 5));
  if (luton) doc.rect(145, 1, 4, 23).stroke();
  doc.restore();
  const end = (left: number, rear: boolean) => {
    doc.save().translate(left, 103).scale(0.65, 0.65);
    const h = luton ? 53 : 42;
    doc.roundedRect(0, 0, 37, h, rear && luton ? 1 : 4).fillAndStroke("#fafafa", "#263443");
    if (rear) {
      doc.rect(4, 4, 29, h - 10).stroke(); line(18.5, 4, 18.5, h - 6);
      line(15, h - 17, 17, h - 17); line(20, h - 17, 22, h - 17);
      doc.rect(1, h - 17, 3, 10).fillAndStroke("#c56b65", "#263443");
      doc.rect(33, h - 17, 3, 10).fillAndStroke("#c56b65", "#263443");
      if (luton) { doc.rect(4, h - 9, 29, 7).fillAndStroke("#e6edf2", "#263443"); line(6, h - 8, 31, h - 3); line(31, h - 8, 6, h - 3); }
    } else {
      if (luton) { doc.rect(0, 0, 37, 14).stroke(); line(1, 16, 36, 16); }
      const offset = luton ? 17 : 3;
      doc.roundedRect(4, offset, 29, 14, 2).fillAndStroke("#dce8ef", "#263443");
      doc.rect(10, offset + 19, 17, 5).fillAndStroke("#56616c", "#263443");
      doc.rect(3, offset + 18, 5, 4).stroke(); doc.rect(29, offset + 18, 5, 4).stroke();
      line(7, offset + 13, 16, offset + 11); line(22, offset + 13, 30, offset + 11);
      line(-3, offset + 9, 0, offset + 9); line(37, offset + 9, 40, offset + 9);
    }
    doc.rect(2, h, 6, 5).fillAndStroke("#343b43", "#111827"); doc.rect(29, h, 6, 5).fillAndStroke("#343b43", "#111827");
    doc.rect(12, h - 6, 13, 3).fillAndStroke(rear ? "#e3dba6" : "#f4f4f4", "#263443");
    doc.restore();
  };
  end(94, false); end(160, true);
  doc.font("Helvetica").fontSize(6).fillColor("#263443").text("Mark damage", 26, 108, { width: 48, align: "center" });
  if (luton) doc.text("Tail lift stowed", 197, 110, { width: 55, align: "center" });
  doc.restore();
}

export function vehicleCheckFormPdf(input: VehicleCheckForm): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 24, info: { Title: "Driver vehicle pre-use check summary" } });
    const chunks: Buffer[] = []; doc.on("data", b => chunks.push(b)); doc.on("error", reject); doc.on("end", () => resolve(Buffer.concat(chunks)));
    const navy = "#071d49", blue = "#1688e6", width = doc.page.width - 48, left = 24, labelWidth = width - 150;
    const text = (value: string, x: number, y: number, w: number, size = 7.4, bold = false, color = "#111827") => doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color).text(value, x, y, { width: w, lineGap: 0 });
    const box = (x: number, y: number, w: number, h: number, fill = "white") => doc.lineWidth(0.6).rect(x, y, w, h).fillAndStroke(fill, "#263443");
    const date = input.date && /^\d{4}-\d{2}-\d{2}/.test(input.date) ? new Date(input.date.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : input.date || "";
    box(left, 24, width - 174, 26, navy);
    text(/7[.,]5|class|rigid|artic/i.test(input.category) ? "Driver - Vehicle Pre-Use Check Summary" : "Driver - Van & 3.5t Luton Pre-Use Check Summary", left + 6, 31, width - 185, 10.8, true, "white");
    box(left + width - 163, 24, 163, 39, navy);
    doc.font("Helvetica-BoldOblique").fontSize(22).fillColor("white").text("SL", left + width - 158, 27, { lineBreak: false });
    text("STREAMLINE", left + width - 124, 31, 120, 13, true, "white");
    text("LOGISTICS GROUP", left + width - 123, 47, 118, 5.7, true, "#60b5e6");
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
