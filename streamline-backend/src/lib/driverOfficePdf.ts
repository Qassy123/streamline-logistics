import { PDFDocument, PDFTextField } from "pdf-lib";
import { DriverPortalError } from "./driverPortal";
export async function combineOfficeTemplate(details: Buffer, template: Buffer, mimeType: string, values: Record<string, string>) {
  const output = await PDFDocument.create();
  if (mimeType === "application/pdf") {
    const source = await PDFDocument.load(template);
    if (source.getPageCount() > 50) throw new DriverPortalError(400, "Choose a template of at most 50 pages.");
    // Named fields are filled when the uploaded template is interactive. Scanned paper templates stay intact.
    const form = source.getForm();
    for (const field of form.getFields()) if (field instanceof PDFTextField) {
      const key = field.getName().replace(/[^a-z0-9]/gi, "").toLowerCase();
      if (values[key] !== undefined) field.setText(values[key]);
    }
    if (form.getFields().length) form.flatten();
    const pages = await output.copyPages(source, source.getPageIndices()); pages.forEach(p => output.addPage(p));
  } else {
    const image = mimeType === "image/png" ? await output.embedPng(template) : await output.embedJpg(template);
    const p = output.addPage([595.28, 841.89]), size = image.scaleToFit(555, 801);
    p.drawImage(image, { x: (595.28 - size.width) / 2, y: (841.89 - size.height) / 2, width: size.width, height: size.height });
  }
  const data = await PDFDocument.load(details);
  const pages = await output.copyPages(data, data.getPageIndices()); pages.forEach(p => output.addPage(p));
  return Buffer.from(await output.save());
}
