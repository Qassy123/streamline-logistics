import { Router } from "express";
import { prisma } from "../lib/prisma";
import { centralAdminAccess } from "../lib/centralAdmin";
import { DvlaError, dvlaEnvironment, normaliseVrn, lookupDvla, type DvlaResult } from "../lib/dvla";

export const dvlaRouter = Router();
dvlaRouter.post("/lookup", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const access = centralAdminAccess(req);
  if (!access.authorised) return void res.status(access.status).json({ error: access.error });
  try {
    const registration = normaliseVrn(req.body.registration), environment = dvlaEnvironment();
    const recordKey = `DVLA_LOOKUP:${environment}:${registration}`;
    const cache = await prisma.driverOfficeRecord.findUnique({ where: { recordKey } });
    const saved = cache?.payload as unknown as DvlaResult | undefined;
    if (req.body.cacheOnly === true) return void res.json({ vehicle: saved || null, cached: true });
    if (saved && Date.now() - Date.parse(saved.checkedAt) < 15 * 60_000) return void res.json({ vehicle: saved, cached: true });
    const vehicle = await lookupDvla(registration);
    // Preserve DVLA's month precision and supplied fields without altering any fleet vehicle until Save.
    await prisma.driverOfficeRecord.upsert({ where: { recordKey }, create: { kind: "DVLA_LOOKUP", recordKey, createdBy: access.admin!.id, payload: JSON.parse(JSON.stringify(vehicle)) }, update: { payload: JSON.parse(JSON.stringify(vehicle)), revision: { increment: 1 } } });
    res.json({ vehicle, cached: false });
  } catch (e) {
    if (e instanceof DvlaError) return void res.status(e.status).json({ error: e.message });
    res.status(503).json({ error: "Unable to complete the vehicle lookup. Try again or enter the details manually." });
  }
});
