import express from "express";
import crypto from "crypto";
import { BookingStatus, Prisma } from "@prisma/client";
import {
  authenticateDriver, DriverAction, DriverPortalError, driverJobInclude,
  performDriverAction, requireAssignmentVersion, requireOpenJob, safeDriverJob, text, withBookingLock,
} from "../lib/driverPortal";

import { trackingState, TRACKING_SHARE_MS } from "../lib/trackingState";

const router = express.Router();
const trackingInclude = {
  ...driverJobInclude,
};
type TrackingBooking = Prisma.BookingGetPayload<{ include: typeof trackingInclude }>;
type Tx = Prisma.TransactionClient;
type Handler = (req: express.Request, res: express.Response, driverId: string) => Promise<unknown>;

function driverRoute(handler: Handler): express.RequestHandler {
  return async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const driver = await authenticateDriver(req.headers.authorization);
      if (!driver) return void res.status(401).json({ error: "Please sign in to the driver portal." });
      await handler(req, res, driver.id);
    } catch (error) {
      if (error instanceof DriverPortalError) return void res.status(error.status).json({ error: error.message });
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
        return void res.status(409).json({ error: "This job changed. Refresh and retry using the same request identifier." });
      }
      console.error("Driver tracking error:", error);
      res.status(500).json({ error: "Unable to confirm the tracking update. Please retry." });
    }
  };
}

function bookingId(req: express.Request) {
  const id = text(req.params.bookingId, 100);
  if (!id) throw new DriverPortalError(400, "Booking identifier is required.");
  return id;
}

async function assignedBooking(tx: Tx, id: string, driverId: string) {
  const booking = await tx.booking.findFirst({ where: { id, driverId }, include: trackingInclude });
  if (!booking) throw new DriverPortalError(404, "This job is no longer assigned to you.");
  return booking;
}

async function requireTrackingJourney(tx: Tx, booking: TrackingBooking, driverId: string) {
  requireOpenJob(booking);
  if (!booking.driverAcknowledgedAt || !booking.driverJourneyStartedAt || booking.status !== BookingStatus.IN_PROGRESS) {
    throw new DriverPortalError(409, "Accept the job and start its journey before tracking can continue.");
  }
  const driver = await tx.driver.findUnique({ where: { id: driverId } });
  const shift = await tx.driverShift.findFirst({ where: { driverId, endedAt: null }, include: { activities: { where: { active: true, endedAt: null } } } });
  if (!shift || !shift.activities.some(activity => ["WORK", "DRIVING", "OTHER_WORK"].includes(activity.kind))) throw new DriverPortalError(409, "Clock in and end your break/rest before sharing location.");
  if (!driver?.active || !driver.portalOnDuty) throw new DriverPortalError(409, "You must be on duty to share this job location.");
  if (!booking.vehicleId || driver.vehicleId !== booking.vehicleId) {
    throw new DriverPortalError(409, "Dispatch must check your assigned van before tracking can continue.");
  }
}

// Reject uploads from previously cached phone clients as well as the new portal.
for (const action of ["location", "start", "stop"]) {
  router.post("/:bookingId/" + action, driverRoute(async (_req, res) => {
    res.status(410).json({ error: "Phone GPS is retired. Tracking now uses the assigned vehicle's Fleetalyse tracker." });
  }));
}
router.get("/:bookingId", driverRoute(async (req, res, driverId) => {
  const result = await withBookingLock(bookingId(req), async tx => {
    const booking = await assignedBooking(tx, bookingId(req), driverId);
    let eligible = true;
    try { await requireTrackingJourney(tx, booking, driverId); } catch (error) { if (!(error instanceof DriverPortalError)) throw error; eligible = false; }
    return { booking, eligible };
  });
  const state = await trackingState(result.booking, result.eligible);
  res.json({ ...state, job: safeDriverJob(result.booking), message: "Location comes from the assigned vehicle tracker. Phone GPS is disabled." });
}));

router.post("/:bookingId/share", driverRoute(async (req, res, driverId) => {
  const id = bookingId(req);
  const result = await withBookingLock(id, async tx => {
    const booking = await assignedBooking(tx, id, driverId);
    requireAssignmentVersion(booking, req.body?.expectedAssignedAt, req.body?.expectedVehicleId);
    await requireTrackingJourney(tx, booking, driverId);
    if (!(booking.driverJourneyStartedAt || booking.trackingStartedAt) || booking.trackingEndedAt) throw new DriverPortalError(409, "Enable tracking first.");
    const token = crypto.randomBytes(32).toString("hex"), expiresAt = new Date(Date.now() + TRACKING_SHARE_MS);
    await tx.booking.update({ where: { id }, data: { trackingShareTokenHash: crypto.createHash("sha256").update(token).digest("hex"), trackingShareExpiresAt: expiresAt } });
    return { trackingUrl: `/tracking/${encodeURIComponent(booking.reference)}?token=${token}`, expiresAt };
  });
  res.json(result);
}));

// Legacy URL now delegates to the ordered workflow; free-text events cannot set arbitrary job state.
router.post("/:bookingId/event", driverRoute(async (req, res, driverId) => {
  const status = text(req.body?.status, 40);
  if (status === BookingStatus.COMPLETED) throw new DriverPortalError(409, "Complete each delivery stop with its required evidence.");
  if (status === BookingStatus.CANCELLED) throw new DriverPortalError(409, "Report the problem to dispatch. Only admin can cancel a booking.");
  const knownTitles: Record<string, DriverAction> = {
    "Job accepted": "ACCEPT", "Driver en route": "START", "Arrived at collection": "ARRIVE",
    "Goods collected": "COMPLETE_COLLECTION", "En route to delivery": "EN_ROUTE", "Arrived at delivery": "ARRIVE",
  };
  const action = text(req.body?.action, 30) as DriverAction || knownTitles[text(req.body?.title, 100)];
  if (!action) throw new DriverPortalError(400, "Use the current stop's available action.");
  const job = await performDriverAction({ bookingId: bookingId(req), driverId,
    expectedAssignedAt: req.body?.expectedAssignedAt, expectedVehicleId: req.body?.expectedVehicleId, requestId: req.body?.requestId, action, stopId: text(req.body?.stopId, 100) || undefined, capturedAt: req.body?.capturedAt });
  res.json({ job, booking: job, message: "Job progress saved." });
}));

export default router;
