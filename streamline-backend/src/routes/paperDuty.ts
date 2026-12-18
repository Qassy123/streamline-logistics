import express from "express";
import { prisma } from "../lib/prisma";
import { DriverPortalError, text } from "../lib/driverPortal";
import { validDay } from "../lib/dutyPlanning";
import { fleetTransaction, staffActor } from "../lib/fleetOperations";
import { DEFAULT_DEPOT, depotSchema, paperActualSchema, preparePaperIssue, savePaperActual, paperStopEvents, type PaperIssue, type PaperActual } from "../lib/paperDuty";
import { paperRoutePdf, paperTimePdf, paperCheckPdf } from "../lib/dutyForms";
import { pdfResult } from "../lib/operationalSheets";
import { z } from "zod";
import { GoogleMapsError } from "../lib/googleMaps";
export const paperDutyRouter = express.Router({ mergeParams: true });
const wrap = (fn: (req: express.Request, res: express.Response) => Promise<void>): express.RequestHandler => async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { await fn(req, res); } catch (e) { const status = e instanceof DriverPortalError || e instanceof GoogleMapsError ? e.status : e instanceof z.ZodError ? 400 : 500; if (status === 500) console.error("Paper duty failed", e); res.status(status).json({ error: e instanceof DriverPortalError || e instanceof GoogleMapsError ? e.message : e instanceof z.ZodError ? e.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ") : "Unable to save the paper duty. Reload before retrying." }); }
};
const ids = (req: express.Request) => ({ driverId: text(req.params.driverId, 100), date: validDay(text(req.query.date || req.body?.date, 10)) });
paperDutyRouter.get("/", wrap(async (req, res) => {
  const { driverId, date } = ids(req);
  const [issue, actual, depot] = await Promise.all([
    prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ISSUE:${driverId}:${date}` } }),
    prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ACTUAL:${driverId}:${date}` } }),
    prisma.driverOfficeRecord.findUnique({ where: { recordKey: "PAPER_DEPOT" } }),
  ]);
  res.json({ issue: issue?.payload || null, actual: actual ? { revision: actual.revision, payload: actual.payload } : null, depot: (depot?.payload as { address?: string } | null)?.address || DEFAULT_DEPOT });
}));
paperDutyRouter.post("/prepare", wrap(async (req, res) => {
  const { driverId, date } = ids(req), depot = depotSchema.parse(req.body.depot), admin = res.locals.admin;
  const issue = await preparePaperIssue(driverId, date, depot, admin.id);
  if (req.body.rememberDepot === true) await prisma.driverOfficeRecord.upsert({ where: { recordKey: "PAPER_DEPOT" }, create: { kind: "PAPER_DEPOT", recordKey: "PAPER_DEPOT", createdBy: admin.id, payload: { address: depot } }, update: { payload: { address: depot }, revision: { increment: 1 } } });
  res.json({ issue });
}));
paperDutyRouter.get("/pdf", wrap(async (req, res) => {
  const { driverId, date } = ids(req), record = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ISSUE:${driverId}:${date}` } });
  if (!record) throw new DriverPortalError(404, "Prepare the personalised driver pack first.");
  const issue = record.payload as unknown as PaperIssue, mode = text(req.query.type, 20) || "pack";
  let actual: (PaperActual & { enteredBy?: string }) | undefined;
  if (mode === "completed") { const r = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `PAPER_ACTUAL:${driverId}:${date}` } }); actual = r?.payload as unknown as typeof actual; if (!actual || actual.issueId !== issue.id) throw new DriverPortalError(404, "No completed paper sheet matches this issued pack."); }
  const name = `${issue.plan.driverName}-${issue.plan.registration}-${date}`.replace(/[^a-zA-Z0-9_-]/g, "-");
  if (mode === "route" || mode === "completed") { res.json(pdfResult(`${name}-${mode}.pdf`, await paperRoutePdf(issue, actual, await paperStopEvents(issue)))); return; }
  if (mode === "check") { res.json(pdfResult(`${name}-checksheet.pdf`, await paperCheckPdf(issue))); return; }
  if (mode === "time") { res.json(pdfResult(`${name}-timesheet.pdf`, await paperTimePdf(issue))); return; }
  if (mode !== "pack") throw new DriverPortalError(400, "Choose route, check, time, pack or completed.");
  const { PDFDocument } = await import("pdf-lib"), combined = await PDFDocument.create();
  for (const bytes of [await paperRoutePdf(issue, undefined, await paperStopEvents(issue)), await paperTimePdf(issue), await paperCheckPdf(issue)]) { const part = await PDFDocument.load(bytes); for (const page of await combined.copyPages(part, part.getPageIndices())) combined.addPage(page); }
  res.json(pdfResult(`${name}-driver-pack.pdf`, Buffer.from(await combined.save())));
}));
paperDutyRouter.post("/actual", wrap(async (req, res) => {
  const { driverId, date } = ids(req), input = paperActualSchema.parse(req.body.actual), admin = res.locals.admin;
  const payload = await fleetTransaction(staffActor(admin), input.reason, tx => savePaperActual(tx, driverId, date, input, admin));
  res.json({ success: true, payload });
}));
