import { prisma } from "./prisma";
import { trackingState, driverEligible, customerTracking } from "./trackingState";
import { calculateGoogleRoute, geocodeGoogleAddress, type GoogleCoordinates } from "./googleMaps";
export class OfficeTrackingError extends Error { constructor(public status: number, message: string) { super(message); } }
type Eta = { stopId: string; arrivalAt: string; minutes: number; latitude: number; longitude: number };
type Cache = { key: string; generatedAt: number; etas: Eta[]; error: string | null };
const cache = new Map<string, Cache>();
const pending = new Map<string, Promise<Cache>>();
export async function officeTracking(bookingId: string, customerId?: string) {
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, ...(customerId ? { userId: customerId } : {}) }, include: {
    driver: { select: { id: true, name: true, active: true, portalOnDuty: true, vehicleId: true } },
    vehicle: { select: { registration: true, gpsDeviceId: true } },
    driverStops: { orderBy: { sequence: "asc" } },
  } });
  if (!booking) throw new OfficeTrackingError(404, "Booking not found.");
  const shift = booking.driverId ? await prisma.driverShift.findFirst({ where: { driverId: booking.driverId, endedAt: null, activities: { some: { active: true, endedAt: null, kind: { in: ["WORK", "DRIVING", "OTHER_WORK"] } } } } }) : null;
  const eligible = driverEligible(booking, new Set(shift && booking.driverId ? [booking.driverId] : []));
  const state = await (customerId ? customerTracking(booking, eligible) : trackingState(booking, eligible));
  const remaining = booking.driverStops.filter(s => s.status !== "COMPLETED");
  let estimates: Cache | undefined;
  if (state.trackingLive && state.latestLocation && remaining.length) {
    const point = state.latestLocation, key = `${booking.driverAssignedAt?.toISOString()}:${remaining.map(s => `${s.id}:${s.address}`).join("|")}`;
    estimates = cache.get(bookingId);
    if (!estimates || estimates.key !== key || Date.now() - estimates.generatedAt >= 60000) {
      const pendingKey = `${bookingId}:${key}`;
      let work = pending.get(pendingKey);
      if (!work) {
        work = (async () => {
          const generatedAt = Date.now();
          try {
            const stops = await Promise.all(remaining.map(s => geocodeGoogleAddress(s.address, s.label)));
            const coordinates: GoogleCoordinates[] = [[point.longitude, point.latitude], ...stops.map(s => s.coordinates)];
            const legs = await Promise.all(stops.map((_, i) => calculateGoogleRoute([coordinates[i], coordinates[i + 1]])));
            let elapsed = 0;
            return { key, generatedAt, error: null, etas: remaining.map((s, i) => { elapsed += legs[i].durationSeconds; return { stopId: s.id, minutes: Math.ceil(elapsed / 60), arrivalAt: new Date(generatedAt + elapsed * 1000).toISOString(), latitude: stops[i].coordinates[1], longitude: stops[i].coordinates[0] }; }) };
          } catch { return { key, generatedAt, etas: [], error: "Route estimates are unavailable. Check the stop addresses and routing service." }; }
        })(); pending.set(pendingKey, work);
      }
      try { estimates = await work; cache.set(bookingId, estimates); } finally { if (pending.get(pendingKey) === work) pending.delete(pendingKey); }
      if (cache.size > 500) cache.delete(cache.keys().next().value!);
    }
  }
  return { reference: booking.reference, driverName: booking.driver?.name || null, registration: booking.vehicle?.registration || null,
    ...state, estimatesAt: estimates ? new Date(estimates.generatedAt) : null, estimateError: estimates?.error || null,
    stops: booking.driverStops.map(s => ({ id: s.id, type: s.type, label: s.label, address: s.address, status: s.status, enRouteAt: s.enRouteAt, arrivedAt: s.arrivedAt, completedAt: s.completedAt, estimate: estimates?.etas.find(e => e.stopId === s.id) || null })),
    estimateNote: "Travel estimates exclude time spent loading, unloading or waiting at stops and do not include live traffic. Later-stop times will change as the journey progresses.",
  };
}
