import PDFDocument from "pdfkit";
import { prisma } from "./prisma";

export type RouteFormHeader = {
  route?: string; collectionReference?: string; driver?: string; vehicle?: string; category?: string; date?: string;
  trailer?: string; mileageStart?: string; mileageEnd?: string; fuelEnd?: string; adBlueEnd?: string;
  start?: string; finish?: string; trailerEnd?: string; fuelDrawn?: string; adBlueDrawn?: string; contact?: string;
};
// Native PDF geometry, using the reference form's proportions. No scanned form is embedded.
const columns = [19, 66, 173, 231, 288, 324, 358, 388, 421, 454];
const lines = Array.from({ length: 21 }, (_, i) => 154 + i * 7.25);
export const ROUTE_FORM_WIDTH = 841.89;
export const ROUTE_FORM_HEIGHT = ROUTE_FORM_WIDTH * 343 / 512;
const displayDate = (value?: string) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return value;
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};
export async function routeFormTemplatePdf(header: RouteFormHeader, rows: string[][] = [], notes: string[] = []) {
  let transportContact = "07301827224";
  try {
    const company = await prisma.companySettings.findFirst({ orderBy: { createdAt: "asc" }, select: { telephone: true } });
    transportContact = company?.telephone?.trim() || transportContact;
  } catch { /* Keep the established public company number if settings are temporarily unavailable. */ }
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: [ROUTE_FORM_WIDTH, ROUTE_FORM_HEIGHT], margin: 0 });
    const chunks: Buffer[] = [];
    doc.on("data", chunk => chunks.push(chunk)); doc.on("error", reject); doc.on("end", () => resolve(Buffer.concat(chunks)));
    const scale = ROUTE_FORM_WIDTH / 512;
    const write = (value: string | undefined, x: number, y: number, width: number, height = 6, size = 4.4) => {
      if (!value) return;
      const text = value.replace(/\s+/g, " ").trim();
      doc.font("Helvetica").fontSize(size);
      while (doc.widthOfString(text) > width && size > 3) doc.fontSize(size -= 0.2);
      doc.save().rect(x, y, width, height).clip().fillColor("#000000").text(text, x, y, { width, height, lineBreak: false }); doc.restore();
    };
    const page = () => {
      doc.save().scale(scale);
      const rule = (x: number, y: number, endX: number, endY: number) => {
        doc.lineWidth(0.35).strokeColor("#666666").moveTo(x, y).lineTo(endX, endY).stroke();
      };
      const label = (text: string, x: number, y: number, width: number, size = 4.2) => write(text, x, y, width, 7, size);
      // Draw the company wordmark as PDF text and paths too, so the entire form prints sharply.
      const logo = (x: number, y: number, width: number, height: number) => {
        doc.save().translate(x, y).scale(width / 155, height / 35);
        doc.roundedRect(0, 0, 155, 35, 1.5).fill("#081c46");
        doc.font("Helvetica-BoldOblique").fontSize(27).fillColor("#079cec").text("L", 15, 3, { lineBreak: false });
        doc.fillColor("white").text("S", 4, 0, { lineBreak: false });
        doc.fontSize(14).text("STREAMLINE", 32, 5, { lineBreak: false });
        doc.font("Helvetica-Bold").fontSize(5.3).fillColor("#60b5e6").text("LOGISTICS GROUP", 43, 20, { lineBreak: false, characterSpacing: 1.05 });
        doc.fontSize(3.7).fillColor("white").text("FAST. RELIABLE. DEPENDABLE.", 38, 28, { lineBreak: false, characterSpacing: 0.35 });
        doc.restore();
      };
      logo(19, 12, 138, 32);
      logo(177, 307, 157, 35);
      doc.font("Helvetica-Bold").fontSize(8).fillColor("black").text("DRIVER ROUTE FORM", 194, 17, { width: 125, align: "center", lineBreak: false });
      doc.fontSize(4.6).text("TRANSPORT CONTACT NUMBERS", 392, 18, { lineBreak: false });
      rule(210, 42, 301, 42); rule(210, 58, 301, 58);
      rule(393, 32, 482, 32); rule(393, 42, 482, 42);
      const fields = (x: number, y: number, width: number, split: number, labels: string[], rowHeight = 9) => {
        doc.lineWidth(0.35).strokeColor("#666666").rect(x, y, width, labels.length * rowHeight).stroke();
        rule(split, y, split, y + labels.length * rowHeight);
        labels.forEach((text, i) => {
          if (i) rule(x, y + i * rowHeight, x + width, y + i * rowHeight);
          label(text, x + 1, y + i * rowHeight + 2, split - x - 2);
        });
      };
      fields(19, 49, 155, 66, ["ROUTE #", "COLLECTION REFERENCE"], 9.5);
      fields(19, 68, 155, 66, ["VEHICLE REG", "TRAILER (if applicable)", "START MILEAGE", "END MILEAGE", "FUEL E.O.S", "AD BLUE E.O.S"]);
      fields(334, 49, 159, 382, ["DRIVER NAME"], 10);
      fields(334, 66, 159, 382, ["START TIME", "FINISH TIME", "TRAILER E.O.S (if applicable)"]);
      fields(334, 102, 159, 382, ["FUEL DRAWN", "AD BLUE"]);
      const edges = [...columns, 492];
      doc.rect(19, 133, 473, 21).fill("#cccccc");
      edges.forEach(x => rule(x, 133, x, 299));
      rule(19, 133, 492, 133);
      lines.forEach(y => rule(19, y, 492, y));
      const headings = ["Customer ID", "Customer name", "Customer address", "Route No", "Postcode", "Planned\narrival\ntime", "Actual\narrival\ntime", "Planned\ndeparture\ntime", "Actual\ndeparture\ntime"];
      headings.forEach((text, i) => {
        doc.font("Helvetica-Bold").fontSize(3.8).fillColor("black").text(text, edges[i] + 1, text.includes("\n") ? 136 : 141, { width: edges[i + 1] - edges[i] - 2, align: "center", lineGap: 0 });
      });
      write(header.collectionReference, 68, 61, 104);
      write(header.route, 68, 51, 104);
      write(header.driver, 382, 50, 109);
      write(header.vehicle, 68, 69, 104); write(header.trailer, 68, 78, 104);
      write(header.mileageStart, 68, 87, 104); write(header.mileageEnd, 68, 96, 104);
      write(header.fuelEnd, 68, 105, 104); write(header.adBlueEnd, 68, 114, 104);
      write(header.start, 383, 67, 108); write(header.finish, 383, 76, 108); write(header.trailerEnd, 383, 85, 108);
      write(header.fuelDrawn, 383, 103, 108); write(header.adBlueDrawn, 383, 112, 108);
      write(header.category, 212, 34, 87);
      doc.font("Helvetica-Bold").fontSize(4.2).fillColor("black").text("Date", 212, 45, { lineBreak: false });
      write(displayDate(header.date), 212, 51, 87);
      const contacts = transportContact.split(/[;\n]+/).filter(Boolean);
      write(contacts[0], 393, 25, 89); write(contacts.slice(1).join(" / "), 393, 35, 89);
    };
    doc.font("Helvetica").fontSize(4);
    // Long values continue on the next ruled line; no address or stop is silently discarded.
    const wrap = (value: string, width: number) => {
      const output: string[] = [];
      for (const paragraph of String(value || "").split(/\r?\n/)) {
        let part = "";
        for (const word of paragraph.split(/\s+/).filter(Boolean)) {
          if (part && doc.widthOfString(part + " " + word) > width) { output.push(part); part = ""; }
          if (doc.widthOfString(word) <= width) part += (part ? " " : "") + word;
          else for (const character of word) {
            if (part && doc.widthOfString(part + character) > width) { output.push(part); part = character; }
            else part += character;
          }
        }
        output.push(part);
      }
      return output.length ? output : [""];
    };
    const allRows = [...rows, ...notes.filter(Boolean).map(note => ["", note, "", "", "", "", "", "", ""])];
    page();
    let rowIndex = 0;
    for (const row of allRows) {
      doc.font("Helvetica").fontSize(4);
      const cells = columns.slice(0, -1).map((left, i) => wrap(row[i] || "", columns[i + 1] - left - 2));
      const count = Math.max(1, ...cells.map(cell => cell.length));
      for (let line = 0; line < count; line++) {
        if (rowIndex === lines.length - 1) { doc.restore(); doc.addPage(); page(); rowIndex = 0; }
        const top = lines[rowIndex] + 0.8, height = lines[rowIndex + 1] - lines[rowIndex] - 1.2;
        cells.forEach((cell, i) => write(cell[line], columns[i] + 1, top, columns[i + 1] - columns[i] - 2, height, 4));
        rowIndex++;
      }
    }
    doc.restore(); doc.end();
  });
}
