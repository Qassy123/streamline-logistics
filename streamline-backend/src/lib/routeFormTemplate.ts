import PDFDocument from "pdfkit";
import path from "path";
import { prisma } from "./prisma";

export type RouteFormHeader = {
  route?: string; collectionReference?: string; driver?: string; vehicle?: string; category?: string; date?: string;
  trailer?: string; mileageStart?: string; mileageEnd?: string; fuelEnd?: string; adBlueEnd?: string;
  start?: string; finish?: string; trailerEnd?: string; fuelDrawn?: string; adBlueDrawn?: string; contact?: string;
};
// Coordinates are measured from the supplied, unmodified 512 x 343 route form.
const columns = [19, 66, 173, 231, 288, 324, 358, 388, 421, 454];
const lines = [154, 161, 169, 176, 182, 188, 194, 201, 209, 216, 224, 231, 238, 247, 254, 262, 269, 277, 284, 292, 299];
export const ROUTE_FORM_WIDTH = 841.89;
export const ROUTE_FORM_HEIGHT = ROUTE_FORM_WIDTH * 343 / 512;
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
    const template = path.resolve(__dirname, "../../assets/driver-route-form-template.jpg");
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
      doc.image(template, 0, 0, { width: 512, height: 343 });
      // Extend only the requested left header: preserve the original vehicle grid, shifted down two pixels.
      doc.rect(18.5, 59.4, 156, 63.1).fill("white");
      doc.save().rect(19, 68, 155, 54.3).clip().image(template, 0, 2, { width: 512, height: 343 }); doc.restore();
      doc.lineWidth(0.35).strokeColor("#666666").rect(19, 59.5, 155, 8.5).stroke();
      doc.moveTo(66, 59.5).lineTo(66, 68).stroke();
      write("COLLECTION REFERENCE", 20, 61, 45, 6, 3.5);
      write(header.collectionReference, 68, 61, 104);
      doc.rect(19.7, 77.4, 46, 7.4).fill("white");
      write("TRAILER (if applicable)", 20, 78, 45, 6, 3.5);
      doc.rect(334.7, 84.4, 47, 8.1).fill("white");
      write("TRAILER E.O.S (if applicable)", 335, 85, 46, 6, 3.1);
      write(header.route, 45, 50, 127);
      write(header.driver, 382, 50, 109);
      write(header.vehicle, 68, 69, 104); write(header.trailer, 68, 78, 104);
      write(header.mileageStart, 68, 87, 104); write(header.mileageEnd, 68, 96, 104);
      write(header.fuelEnd, 68, 105, 104); write(header.adBlueEnd, 68, 114, 104);
      write(header.start, 383, 67, 108); write(header.finish, 383, 76, 108); write(header.trailerEnd, 383, 85, 108);
      write(header.fuelDrawn, 383, 103, 108); write(header.adBlueDrawn, 383, 112, 108);
      write(header.category, 212, 34, 87); write(header.date, 212, 50, 87);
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
