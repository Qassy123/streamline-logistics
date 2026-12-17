import crypto from "crypto";

export type TrackerUnit = {
  unitId: string; registration: string; imei: string | null; state: string;
  latestLocation: { latitude: number; longitude: number; heading: number | null; speed: number | null; accuracy: null; capturedAt: string; createdAt: string } | null;
};
export type TrackerSnapshot = { status: "CONNECTED" | "UNAVAILABLE" | "NOT_CONFIGURED"; message: string; checkedAt: string | null; units: TrackerUnit[] };
type Vehicle = { registration?: string | null; gpsDeviceId?: string | null };
const object = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const text = (v: unknown) => typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, 120) : "";
export const trackerRegistration = (v: unknown) => text(v).toUpperCase().replace(/[\s-]/g, "");
function number(v: unknown, min: number, max: number) {
  if (v == null || v === "" || typeof v === "boolean") return null;
  const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null;
}
export function parseTrackerUnits(body: unknown, now = Date.now()): TrackerUnit[] {
  const rows = object(object(body).data).units;
  if (!Array.isArray(rows)) throw Error("Invalid tracker response");
  return rows.slice(0, 10000).flatMap(value => {
    const row = object(value), unitId = text(row.unit_id);
    if (!/^\d+$/.test(unitId)) return [];
    const latitude = number(row.lat, -90, 90), longitude = number(row.lng, -180, 180);
    const rawTime = text(row.last_update), time = /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(rawTime) ? Date.parse(rawTime) : NaN;
    const valid = latitude !== null && longitude !== null && !(latitude === 0 && longitude === 0)
      && Number.isFinite(time) && time <= now + 30000 && time >= now - 30 * 86400000;
    return [{ unitId, registration: text(row.number), imei: text(object(row.device).imei) || null,
      state: text(object(row.state).name).toLowerCase(),
      // Fleetalyse speed is km/h; the existing tracking response uses m/s.
      latestLocation: valid ? { latitude, longitude, heading: number(row.direction, 0, 360),
        speed: number(row.speed, 0, 720) === null ? null : Number(row.speed) / 3.6,
        accuracy: null, capturedAt: new Date(time).toISOString(), createdAt: new Date(time).toISOString() } : null }];
  });
}
export function matchTracker(vehicle: Vehicle | null | undefined, units: TrackerUnit[]) {
  const registration = trackerRegistration(vehicle?.registration);
  if (!registration) return null;
  const matches = units.filter(unit => trackerRegistration(unit.registration) === registration);
  if (matches.length !== 1) return null;
  const unit = matches[0], configured = vehicle?.gpsDeviceId?.trim();
  // A moved tracker must also agree with the vehicle registration.
  return !configured || configured === unit.unitId || configured === unit.imei ? unit : null;
}
export function createFleetalyseClient(options: { getKey?: () => string; fetcher?: typeof fetch; now?: () => number } = {}) {
  const now = options.now || Date.now, getKey = options.getKey || (() => process.env.FLEETALYSE_API_KEY?.trim() || "");
  let cached: TrackerSnapshot | null = null, fingerprint = "", nextRead = 0, pending: Promise<TrackerSnapshot> | null = null;
  return async function read(): Promise<TrackerSnapshot> {
    const key = getKey();
    if (!key) return { status: "NOT_CONFIGURED", message: "Fleetalyse API key has not been configured on the server.", checkedAt: null, units: [] };
    const hash = crypto.createHash("sha256").update(key).digest("hex");
    if (fingerprint !== hash) { fingerprint = hash; cached = null; nextRead = 0; pending = null; }
    if (cached && now() < nextRead) return cached;
    if (pending) return pending;
    const work = (async (): Promise<TrackerSnapshot> => {
      nextRead = now() + 60000;
      try {
        const response = await (options.fetcher || fetch)("https://login.fleetalyse.co.uk/api/v1/unit/list.json?include[]=device", {
          headers: { key, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw Error("Tracker request failed");
        const body: unknown = await response.json();
        if (object(body).error) throw Error("Tracker access rejected");
        return { status: "CONNECTED", message: "Fleetalyse account connected. Location availability depends on the tracker reporting.",
          checkedAt: new Date(now()).toISOString(), units: parseTrackerUnits(body, now()) };
      } catch {
        return { status: "UNAVAILABLE", message: "Unable to read Fleetalyse. Check the API key, selected vehicles and unit/list permission, then retry in a minute.",
          checkedAt: cached?.checkedAt || null, units: [] };
      }
    })();
    pending = work;
    try { const result = await work; if (fingerprint === hash) cached = result; return result; }
    finally { if (pending === work) pending = null; }
  };
}
export const readFleetalyse = createFleetalyseClient();
