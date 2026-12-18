import { matchTracker, readFleetalyse, type TrackerSnapshot, type TrackerUnit } from "./fleetalyse";
export const TRACKING_FRESH_MS = 120_000;
export const TRACKING_RETENTION_DAYS = 366;
export const TRACKING_MAP_HISTORY_DAYS = 30;
export const TRACKING_SHARE_MS = 24 * 60 * 60 * 1000;
export type TrackingSubject = { driverId?: string | null; vehicleId?: string | null; driverAssignedAt?: Date | null;
  driverJourneyStartedAt?: Date | null; status: string; trackingStartedAt?: Date | null; trackingEndedAt?: Date | null;
  driverCompletionReportedAt?: Date | null; driverStops?: Array<{ status: string }>;
  vehicle?: { registration?: string | null; gpsDeviceId?: string | null } | null };
export function retentionCutoff(now = new Date()) { return new Date(now.getTime() - TRACKING_RETENTION_DAYS * 86400000); }
export function trackerLocationState(unit: TrackerUnit | null, snapshot: TrackerSnapshot, now = new Date()) {
  const point = unit?.latestLocation || null;
  const stale = !!point && now.getTime() - Date.parse(point.capturedAt) > TRACKING_FRESH_MS;
  const live = snapshot.status === "CONNECTED" && !!point && !stale && ["driving", "standing"].includes(unit?.state || "");
  return { trackingLive: live, latestLocation: point, lastLocationAt: point ? new Date(point.capturedAt) : null,
    locationStale: stale || (!!point && !live), locationState: snapshot.status !== "CONNECTED" ? snapshot.status : !unit ? "UNLINKED" : !point ? "WAITING" : live ? "RECENT" : "STALE",
    source: "FLEETALYSE", sourceLabel: "Vehicle tracker", hardwareTrackerConnected: !!unit && snapshot.status === "CONNECTED",
    eta: null, serverTime: now, freshForSeconds: TRACKING_FRESH_MS / 1000 };
}
export async function trackingState(booking: TrackingSubject, eligible: boolean, now = new Date()) {
  const startedAt = booking.driverJourneyStartedAt || booking.trackingStartedAt;
  const finishedStops = !!booking.driverStops?.length && booking.driverStops.every(stop => stop.status === "COMPLETED");
  const enabled = booking.status === "IN_PROGRESS" && !!startedAt && !booking.trackingEndedAt && !booking.driverCompletionReportedAt && !finishedStops;
  const snapshot = enabled && eligible ? await readFleetalyse() : { status: "CONNECTED" as const, message: "", checkedAt: null, units: [] };
  const unit = matchTracker(booking.vehicle, snapshot.units), state = trackerLocationState(unit, snapshot, now);
  const since = Math.max(startedAt?.getTime() || 0, booking.driverAssignedAt?.getTime() || 0);
  const point = enabled && eligible && state.latestLocation && Date.parse(state.latestLocation.capturedAt) >= since ? state.latestLocation : null;
  return { ...state, trackingActive: enabled, trackingLive: !!point && state.trackingLive,
    latestLocation: point, lastLocationAt: point ? new Date(point.capturedAt) : null,
    locationState: !enabled ? "STOPPED" : !eligible ? "PAUSED" : !point && state.latestLocation ? "WAITING" : state.locationState };
}
export function driverEligible(booking: { driverId?: string | null; vehicleId?: string | null; driver?: { id: string; active: boolean; portalOnDuty: boolean; vehicleId: string | null } | null }, workingDriverIds: Set<string>) {
  return !!booking.driverId && !!booking.vehicleId && booking.driver?.id === booking.driverId && booking.driver.active
    && booking.driver.portalOnDuty && booking.driver.vehicleId === booking.vehicleId && workingDriverIds.has(booking.driverId);
}
export const customerTracking = trackingState;
