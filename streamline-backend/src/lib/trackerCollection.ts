import { prisma } from "./prisma";
import { matchTracker, readFleetalyse, trackerRegistration, type TrackerSnapshot } from "./fleetalyse";
export const TRACKER_COLLECTION_MS = 60000;
const collectorId = "fleetalyse";

// The atomic database claim coordinates replicas; no transaction is held during the provider request.
export async function collectTrackerLocations(db = prisma, read: () => Promise<TrackerSnapshot> = readFleetalyse, now = new Date()) {
  if (!process.env.FLEETALYSE_API_KEY?.trim()) return { status: "NOT_CONFIGURED", samples: 0 };
  const next = new Date(+now + TRACKER_COLLECTION_MS);
  const claimed = await db.$queryRaw<Array<{ id: string }>>`
    INSERT INTO "TrackerCollectionState" ("id", "lastAttemptAt", "nextAttemptAt", "status")
    VALUES (${collectorId}, ${now}, ${next}, 'RUNNING')
    ON CONFLICT ("id") DO UPDATE SET "lastAttemptAt" = ${now}, "nextAttemptAt" = ${next}, "status" = 'RUNNING'
    WHERE "TrackerCollectionState"."nextAttemptAt" IS NULL OR "TrackerCollectionState"."nextAttemptAt" <= ${now}
    RETURNING "id"`;
  if (!claimed.length) return { status: "SKIPPED", samples: 0 };
  try {
    const snapshot = await read();
    if (snapshot.status !== "CONNECTED") {
      await db.trackerCollectionState.update({ where: { id: collectorId }, data: { status: snapshot.status } });
      return { status: snapshot.status, samples: 0 };
    }
    const vehicles = await db.vehicle.findMany({ where: { active: true }, select: { id: true, registration: true, gpsDeviceId: true } });
    const samples = snapshot.units.flatMap(unit => {
      const point = unit.latestLocation;
      if (!point) return [];
      const matches = vehicles.filter(vehicle => matchTracker(vehicle, snapshot.units)?.unitId === unit.unitId);
      return [{ unitId: unit.unitId, registration: trackerRegistration(unit.registration), vehicleId: matches.length === 1 ? matches[0].id : null,
        capturedAt: new Date(point.capturedAt), latitude: point.latitude, longitude: point.longitude,
        speed: point.speed, heading: point.heading, state: unit.state }];
    });
    const saved = await db.$transaction(async tx => {
      const result = samples.length ? await tx.trackerLocationSample.createMany({ data: samples, skipDuplicates: true }) : { count: 0 };
      await tx.trackerCollectionState.update({ where: { id: collectorId }, data: {
        status: "CONNECTED", lastSuccessAt: new Date(), unitCount: snapshot.units.length, sampleCount: result.count,
      } });
      return result.count;
    });
    return { status: "CONNECTED", samples: saved };
  } catch {
    await db.trackerCollectionState.update({ where: { id: collectorId }, data: { status: "FAILED" } });
    // Never log provider payloads, coordinates or credentials.
    throw Error("Background tracker collection failed");
  }
}

export async function trackerCollectionStatus() {
  if (!process.env.FLEETALYSE_API_KEY?.trim()) return { status: "NOT_CONFIGURED", lastSuccessAt: null, intervalSeconds: 60 };
  try {
    const state = await prisma.trackerCollectionState.findUnique({ where: { id: collectorId } });
    return { status: !state ? "PENDING" : state.lastSuccessAt && Date.now() - +state.lastSuccessAt > 180000 ? "DELAYED" : state.status,
      lastSuccessAt: state?.lastSuccessAt || null, lastAttemptAt: state?.lastAttemptAt || null,
      intervalSeconds: 60, unitCount: state?.unitCount || 0, sampleCount: state?.sampleCount || 0 };
  } catch { return { status: "SETUP_REQUIRED", lastSuccessAt: null, intervalSeconds: 60 }; }
}

export function startTrackerCollection() {
  let pending = false;
  const run = async () => {
    if (pending) return;
    pending = true;
    try { await collectTrackerLocations(); }
    catch { console.error("Background tracker collection failed. Check tracker collection setup and provider access."); }
    finally { pending = false; }
  };
  const initial = setTimeout(() => void run(), 5000), timer = setInterval(() => void run(), TRACKER_COLLECTION_MS);
  initial.unref(); timer.unref();
  return () => { clearTimeout(initial); clearInterval(timer); };
}
