import {centralAdminAccess} from "../lib/centralAdmin";
import { vehicleComplianceBlocks } from "../lib/vehicleCompliance";
import { calendarBookingRange } from "../lib/calendarBookingRange";
import { ukMidnight } from "../lib/driverPayroll";
import { readFleetAvailability } from "../lib/fleetAvailability";
import { getReservationWindow } from "../lib/reservationWindow";
import {
  BookingStatus,
  Prisma,
  ReservationStatus,
} from "@prisma/client";
import { Router } from "express";
import { prisma } from "../lib/prisma";

import { assertPlan, assertVanChange, bookingWindow, fleetMutation } from "../lib/fleetOperations";
import { DriverPortalError } from "../lib/driverPortal";
const router = Router();

const DEFAULT_DAYS = 7;
const MAX_DAYS = 31;

function getString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function getBoolean(value: unknown) {
  if (typeof value === "boolean") return value;

  if (typeof value === "string") {
    return value.toLowerCase() === "true";
  }

  return false;
}

function getPositiveInteger(value: unknown, fallback: number) {
  const parsedValue = Number.parseInt(String(value ?? ""), 10);

  if (!Number.isFinite(parsedValue) || parsedValue < 1) {
    return fallback;
  }

  return parsedValue;
}

function requireAdmin(req: {
  headers: {
    [key: string]: unknown;
  };
}) { return centralAdminAccess(req); }

function startOfDayUtc(value: string) {
  const parsed = value
    ? new Date(`${value}T00:00:00.000Z`)
    : new Date();

  parsed.setUTCHours(0, 0, 0, 0);

  return parsed;
}

function endOfRange(startDate: Date, days: number) {
  const result = new Date(startDate);

  result.setUTCDate(result.getUTCDate() + days);

  return result;
}

function isBookingStatus(
  value: string,
): value is BookingStatus {
  return Object.values(BookingStatus).includes(
    value as BookingStatus,
  );
}

function complianceDaysUntil(value: Date | null | undefined) {
  if (!value) return null;

  const due = new Date(value);
  if (Number.isNaN(due.getTime())) return null;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  due.setHours(0, 0, 0, 0);

  return Math.ceil((due.getTime() - today.getTime()) / 86_400_000);
}

function vehicleComplianceWarnings(vehicle: {
  taxDueDate?: Date | null;
  motExpiry?: Date | null;
}) {
  const warnings: Array<{
    type: "TAX" | "MOT";
    dueDate: Date;
    daysUntil: number;
    expired: boolean;
  }> = [];

  const taxDays = complianceDaysUntil(vehicle.taxDueDate);
  if (vehicle.taxDueDate && taxDays !== null && taxDays <= 30) {
    warnings.push({
      type: "TAX",
      dueDate: vehicle.taxDueDate,
      daysUntil: taxDays,
      expired: taxDays < 0,
    });
  }

  const motDays = complianceDaysUntil(vehicle.motExpiry);
  if (vehicle.motExpiry && motDays !== null && motDays <= 30) {
    warnings.push({
      type: "MOT",
      dueDate: vehicle.motExpiry,
      daysUntil: motDays,
      expired: motDays < 0,
    });
  }

  return warnings;
}

function planningBookingInclude() {
  return {
    commercialContractShift: { select: { id: true } },
    refundRequests: true,
    user: true,
    quote: true,
    vehicle: true,
    driver: true,
    reservation: true,
    payments: true,
    invoices: true,
    pod: true,
  } satisfies Prisma.BookingInclude;
}

async function hasVehicleConflict(vehicleId: string, bookingId: string, start: Date | null, end: Date | null, selectedDriverId?: string | null) {
  const own = await prisma.booking.findUnique({ where: { id: bookingId } });
  if (!own) return true;
  const interval = start && end && end > start ? { startsAt: start, endsAt: end } : await bookingWindow(prisma, own);
  const rows = await readFleetAvailability(prisma, { ...interval, vehicleId, bookingId, quoteId: own.quoteId || undefined, driverId: (selectedDriverId === undefined ? own.driverId : selectedDriverId) || undefined, purpose: "BOOKING" });
  return !rows[0]?.available;
}

async function hasDriverConflict(
  driverId: string,
  bookingId: string,
  start: Date | null,
  end: Date | null,
) {
  if (!start || !end) {
    return false;
  }

  const conflict = await prisma.booking.findFirst({
    where: {
      id: {
        not: bookingId,
      },
      driverId,
      status: {
        in: [
          BookingStatus.CONFIRMED,
          BookingStatus.ASSIGNED,
          BookingStatus.IN_PROGRESS,
        ],
      },
      estimatedStartTime: {
        lt: end,
      },
      estimatedEndTime: {
        gt: start,
      },
    },
    select: {
      id: true,
    },
  });

  return Boolean(conflict);
}

router.get("/vehicle-availability", async (req, res) => {
  const admin = requireAdmin(req);
  if (!admin.authorised) return res.status(admin.status).json({ error: admin.error });
  res.setHeader("Cache-Control", "no-store");
  let window;
  try { window = getReservationWindow(getString(req.query.collectionDate), getString(req.query.collectionWindow), 6); }
  catch { return res.status(400).json({ error: "Choose a valid collection date and window." }); }
  try {
    const drivers = await prisma.driver.findMany({ where: { active: true, status: "ACTIVE", vehicleId: { not: null } }, select: { id: true, vehicleId: true } });
    const assignedDrivers = drivers.flatMap(driver => driver.vehicleId ? [{ id: driver.id, vehicleId: driver.vehicleId }] : []);
    const rows = await readFleetAvailability(prisma, {
      startsAt: window.reservedFrom, endsAt: window.reservedUntil, purpose: "BOOKING",
      vehicleType: getString(req.query.vehicleType) || undefined, assignedDrivers,
    });
    res.json({ vehicles: rows.filter(row => row.vehicle.active).map(row => ({
      id: row.vehicle.id, available: row.available, driverBlocked: row.driverReasons.length > 0,
      reason: row.reasons.join(" "),
    })) });
  } catch (error) {
    if (error instanceof DriverPortalError) return res.status(error.status).json({ error: error.message });
    console.error("Planning vehicle/driver availability failed", error);
    res.status(500).json({ error: "Unable to check vehicle and driver availability. Refresh before trying again." });
  }
});

router.get("/", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const startDate = startOfDayUtc(
      getString(req.query.startDate),
    );

    const days = Math.min(
      getPositiveInteger(
        req.query.days,
        DEFAULT_DAYS,
      ),
      MAX_DAYS,
    );

    const endDate = endOfRange(
      startDate,
      days,
    );

    const status = getString(
      req.query.status,
    ).toUpperCase();

    const driverId = getString(
      req.query.driverId,
    );

    const vehicleType = getString(
      req.query.vehicleType,
    );

    const unassignedOnly = getBoolean(
      req.query.unassignedOnly,
    );

    const where: Prisma.BookingWhereInput = {
      AND: [calendarBookingRange(ukMidnight(startDate.toISOString().slice(0, 10)), ukMidnight(endDate.toISOString().slice(0, 10)), startDate, endDate)],
    };

    if (status && status !== "ALL") {
      if (!isBookingStatus(status)) {
        return res.status(400).json({
          error: "Invalid booking status filter.",
        });
      }

      where.status = status;
    }

    if (driverId && driverId !== "ALL") {
      where.driverId = driverId;
    }

    if (
      vehicleType &&
      vehicleType !== "ALL"
    ) {
      where.vehicle = {
        is: {
          vehicleType,
        },
      };
    }

    if (unassignedOnly) {
      where.OR = [
        {
          driverId: null,
        },
        {
          vehicleId: null,
        },
      ];
    }

    const [
      bookings,
      drivers,
      vehicles,
    ] = await Promise.all([
      prisma.booking.findMany({
        where,
        include:
          planningBookingInclude(),
        orderBy: [
          {
            collectionDate: "asc",
          },
          {
            estimatedStartTime: "asc",
          },
          {
            createdAt: "asc",
          },
        ],
      }),

      prisma.driver.findMany({
        where: {
          active: true,
        },
        orderBy: {
          name: "asc",
        },
        include: {
          vehicle: true,
        },
      }),

      prisma.vehicle.findMany({
        where: {
          active: true,
        },
        orderBy: [
          {
            vehicleType: "asc",
          },
          {
            name: "asc",
          },
        ],
      }),
    ]);

    const bookingsWithWarnings =
      await Promise.all(
        bookings.map(
          async (booking) => {
            const [
              vehicleConflict,
              driverConflict,
            ] = await Promise.all([
              booking.vehicleId
                ? hasVehicleConflict(
                    booking.vehicleId,
                    booking.id,
                    booking.estimatedStartTime,
                    booking.estimatedEndTime,
                  )
                : Promise.resolve(
                    false,
                  ),

              booking.driverId
                ? hasDriverConflict(
                    booking.driverId,
                    booking.id,
                    booking.estimatedStartTime,
                    booking.estimatedEndTime,
                  )
                : Promise.resolve(
                    false,
                  ),
            ]);

            return {
              ...booking,

              warnings: {
                vehicleConflict,
                driverConflict,
                missingVehicle:
                  !booking.vehicleId,
                missingDriver:
                  !booking.driverId,
              },
            };
          },
        ),
      );

    const summary =
      bookingsWithWarnings.reduce(
        (totals, booking) => {
          totals.total += 1;

          if (
            !booking.vehicleId ||
            !booking.driverId
          ) {
            totals.unassigned += 1;
          }

          if (
            booking.warnings
              .vehicleConflict ||
            booking.warnings
              .driverConflict
          ) {
            totals.conflicts += 1;
          }

          totals.byStatus[
            booking.status
          ] =
            (totals.byStatus[
              booking.status
            ] || 0) + 1;

          return totals;
        },
        {
          total: 0,
          unassigned: 0,
          conflicts: 0,
          byStatus: {} as Record<
            string,
            number
          >,
        },
      );

    res.json({
      range: {
        startDate,
        endDate,
        days,
      },

      bookings:
        bookingsWithWarnings,

      drivers,
      vehicles,
      summary,
    });
  } catch (error) {
    console.error(
      "Admin planning board error:",
      error,
    );

    res.status(500).json({
      error:
        "Unable to load planning board.",
    });
  }
});

router.patch(
  "/bookings/:bookingId/assignment",
  async (req, res) => {
    const admin = requireAdmin(req);

    if (!admin.authorised) {
      return res
        .status(admin.status)
        .json({
          error: admin.error,
        });
    }

    try {
      const booking =
        await prisma.booking.findUnique({
          where: {
            id: req.params.bookingId,
          },
        });

      if (!booking) {
        return res.status(404).json({
          error: "Booking not found.",
        });
      }

      if (!booking.collectionWindow && await prisma.commercialContractShift.findUnique({ where: { bookingId: booking.id }, select: { id: true } })) {
        return res.status(409).json({ error: "Set the contract shift’s start time in Weekly Rota before assigning a van." });
      }
      if (req.body.driverId !== undefined && (getString(req.body.driverId) || null) !== booking.driverId) {
        return res.status(409).json({ error: "Assign or remove drivers through Admin â†’ Drivers." });
      }
      if (booking.driverId && req.body.vehicleId !== undefined && (getString(req.body.vehicleId) || null) !== booking.vehicleId) {
        return res.status(409).json({ error: "Change an assigned jobâ€™s van through Admin â†’ Drivers." });
      }

      const complianceOverride = getBoolean(
        req.body.complianceOverride,
      );

      const driverId =
        req.body.driverId === undefined
          ? undefined
          : getString(
                req.body.driverId,
              ) || null;

      /*
       * Existing vehicleType assignment support.
       *
       * This is deliberately retained so anything
       * already using the old planning endpoint
       * continues to work.
       */
      const vehicleType =
        req.body.vehicleType === undefined
          ? undefined
          : getString(
                req.body.vehicleType,
              ) || null;

      /*
       * Tab 4 exact vehicle assignment.
       *
       * Drag/drop can send the actual vehicle ID.
       * This does not replace vehicleType support.
       */
      const requestedVehicleId =
        req.body.vehicleId === undefined
          ? undefined
          : getString(
                req.body.vehicleId,
              ) || null;

      let vehicleId:
        | string
        | null
        | undefined = undefined;

      /*
       * Prefer an explicitly supplied vehicle ID.
       * This allows an admin to choose the exact
       * physical fleet vehicle.
       */
      if (
        requestedVehicleId !== undefined
      ) {
        if (
          requestedVehicleId === null
        ) {
          vehicleId = null;
        } else {
          const exactVehicle =
            await prisma.vehicle.findUnique(
              {
                where: {
                  id: requestedVehicleId,
                },
                select: {
                  id: true,
                  active: true,
                  name: true,
                  registration: true,
                  vehicleType: true,
                  taxDueDate: true,
                  motExpiry: true,
                },
              },
            );

          if (
            !exactVehicle ||
            !exactVehicle.active
          ) {
            return res
              .status(404)
              .json({
                error:
                  "The selected vehicle is not available in the active fleet.",
              });
          }

          if (
            booking.vehicleType &&
            exactVehicle.vehicleType !== booking.vehicleType
          ) {
            return res.status(409).json({
              error: `This booking requires ${booking.vehicleType}. Select a vehicle from that category.`,
            });
          }

          const expiryBlocks = vehicleComplianceBlocks(exactVehicle, booking.estimatedEndTime || booking.collectionDate);
          if (expiryBlocks.length) return res.status(409).json({ error: expiryBlocks.join(" "), code: "VEHICLE_COMPLIANCE_EXPIRED", canOverride: false });
          const complianceWarnings =
            vehicleComplianceWarnings(
              exactVehicle,
            );

          if (
            complianceWarnings.length > 0 &&
            !complianceOverride
          ) {
            return res.status(409).json({
              success: false,
              code: "VEHICLE_COMPLIANCE_WARNING",
              error:
                "The selected vehicle has a Tax or MOT compliance warning.",
              vehicle: {
                id: exactVehicle.id,
                name: exactVehicle.name,
                registration:
                  exactVehicle.registration,
                vehicleType:
                  exactVehicle.vehicleType,
              },
              complianceWarnings,
              canOverride: true,
            });
          }

          const conflict =
            await hasVehicleConflict(
              exactVehicle.id,
              booking.id,
              booking.estimatedStartTime,
              booking.estimatedEndTime,
              driverId === undefined ? booking.driverId : driverId,
            );

          if (conflict) {
            return res
              .status(409)
              .json({
                error:
                  "The selected vehicle has an overlapping booking.",
              });
          }

          vehicleId =
            exactVehicle.id;
        }
      } else if (
        vehicleType === null
      ) {
        /*
         * Preserve existing behaviour:
         * sending vehicleType: null
         * clears vehicle assignment.
         */
        vehicleId = null;
      } else if (
        vehicleType !== undefined
      ) {
        /*
         * Preserve existing behaviour:
         * sending a vehicle type finds the first
         * active conflict-free vehicle of that type.
         */
        const candidateVehicles =
          await prisma.vehicle.findMany({
            where: {
              active: true,
              vehicleType,
            },
            orderBy: {
              name: "asc",
            },
            select: {
              id: true,
            },
          });

        for (const candidate of candidateVehicles) {
          const conflict =
            await hasVehicleConflict(
              candidate.id,
              booking.id,
              booking.estimatedStartTime,
              booking.estimatedEndTime,
              driverId === undefined ? booking.driverId : driverId,
            );

          if (!conflict) {
            vehicleId =
              candidate.id;
            break;
          }
        }

        if (!vehicleId) {
          return res
            .status(409)
            .json({
              error: `No available ${vehicleType} vehicle was found for this booking time.`,
            });
        }
      }

      if (
        driverId &&
        (await hasDriverConflict(
          driverId,
          booking.id,
          booking.estimatedStartTime,
          booking.estimatedEndTime,
        ))
      ) {
        return res.status(409).json({
          error:
            "The selected driver has an overlapping booking.",
        });
      }

      /*
       * This second check also protects the
       * existing vehicleType assignment path.
       */
      if (
        vehicleId &&
        (await hasVehicleConflict(
          vehicleId,
          booking.id,
          booking.estimatedStartTime,
          booking.estimatedEndTime,
              driverId === undefined ? booking.driverId : driverId,
            ))
      ) {
        return res.status(409).json({
          error:
            "The selected vehicle has an overlapping booking.",
        });
      }

      const updatedBooking =
        await prisma.$transaction(
          async (transaction) => {
            await fleetMutation(transaction, undefined, "Planning assignment updated");
            const fresh = await transaction.booking.findUniqueOrThrow({
              where: { id: booking.id },
              include: { commercialContractShift: { select: { id: true } } },
            });
            if (+fresh.updatedAt !== +booking.updatedAt) throw new DriverPortalError(409, "Booking changed. Refresh before assigning.");
            if (fresh.commercialContractShift && (!fresh.estimatedStartTime || !fresh.estimatedEndTime)) {
              throw new DriverPortalError(409, "Set the contract shift’s start time in Weekly Rota before assigning a van.");
            }
            if (driverId && fresh.commercialContractShift && !fresh.deliveryAddress.trim()) {
              throw new DriverPortalError(409, "Enter the contract shift’s delivery address before assigning a driver.");
            }
            const planned = await bookingWindow(transaction, fresh);
            await assertPlan(transaction, { bookingId: booking.id, quoteId: booking.quoteId, driverId: driverId === undefined ? fresh.driverId : driverId, vehicleId: vehicleId === undefined ? fresh.vehicleId : vehicleId, ...planned });
            const effectiveDriverId =
              driverId !== undefined
                ? driverId
                : booking.driverId;

            const effectiveVehicleId =
              vehicleId !== undefined
                ? vehicleId
                : booking.vehicleId;

            const updated =
              await transaction.booking.update(
                {
                  where: {
                    id: booking.id,
                  },

                  data: {
                    driverId,
                    vehicleId,

                    driverAssignedAt:
                      driverId !==
                      undefined && driverId !== booking.driverId
                        ? driverId
                          ? new Date()
                          : null
                        : undefined,

                    vehicleAssignedAt:
                      vehicleId !==
                      undefined
                        ? vehicleId
                          ? new Date()
                          : null
                        : undefined,

                    status:
                      effectiveDriverId &&
                      effectiveVehicleId &&
                      (booking.status ===
                        BookingStatus.CONFIRMED ||
                        booking.status ===
                          BookingStatus.PENDING_PAYMENT)
                        ? BookingStatus.ASSIGNED
                        : undefined,

                    trackingEvents: {
                      create: {
                        status:
                          BookingStatus.ASSIGNED,

                        title:
                          "Booking assigned",

                        description:
                          "Driver or vehicle assignment updated by the administration team.",

                        userVisible:
                          false,
                      },
                    },
                  },

                  include:
                    planningBookingInclude(),
                },
              );

            if (vehicleId) await transaction.vehicleReservation.upsert({ where: { bookingId: booking.id },
              create: { bookingId: booking.id, quoteId: booking.quoteId, vehicleId, status: ReservationStatus.CONFIRMED, reservedFrom: planned.startsAt, reservedUntil: planned.endsAt },
              update: { vehicleId, status: ReservationStatus.CONFIRMED, reservedFrom: planned.startsAt, reservedUntil: planned.endsAt, expiresAt: null } });

            if (vehicleId === null) await transaction.vehicleReservation.updateMany({ where: { bookingId: booking.id }, data: { status: ReservationStatus.CANCELLED } });
            if (driverId) {
              // Scheduling future work must not replace a driver's current van.
              const changeCurrentVan = vehicleId !== undefined && planned.startsAt <= new Date() && planned.endsAt > new Date();
              if (changeCurrentVan) await assertVanChange(transaction, driverId, vehicleId || null);
              await transaction.driver.update(
                {
                  where: {
                    id: driverId,
                  },

                  data: {
                    availability:
                      "BUSY",

                    vehicleId: changeCurrentVan ? vehicleId : undefined,
                  },
                },
              );
            }

            return updated;
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );

      res.json({
        success: true,
        booking: updatedBooking,
      });
    } catch (error) {
      if (error instanceof DriverPortalError) return res.status(error.status).json({ error: error.message });
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2010", "P2004", "P2034"].includes(error.code)) return res.status(409).json({ error: "Fleet allocation conflict. Refresh and choose another driver, van or time." });
      console.error(
        "Planning assignment update error:",
        error,
      );

      res.status(500).json({
        error:
          "Unable to update booking assignment.",
      });
    }
  },
);

router.patch(
  "/bookings/:bookingId/schedule",
  async (req, res) => {
    const admin = requireAdmin(req);

    if (!admin.authorised) {
      return res
        .status(admin.status)
        .json({
          error: admin.error,
        });
    }

    try {
      const booking =
        await prisma.booking.findUnique({
          where: {
            id: req.params.bookingId,
          },
        });

      if (!booking) {
        return res.status(404).json({
          error: "Booking not found.",
        });
      }

      const collectionDate =
        getString(
          req.body.collectionDate,
        );

      const estimatedStartTime =
        getString(
          req.body.estimatedStartTime,
        );

      const estimatedEndTime =
        getString(
          req.body.estimatedEndTime,
        );

      const status = getString(
        req.body.status,
      ).toUpperCase();

      if (
        status &&
        !isBookingStatus(status)
      ) {
        return res.status(400).json({
          error:
            "Invalid booking status.",
        });
      }

      const updatedBooking =
        await prisma.$transaction(async tx => {
          await fleetMutation(tx, undefined, "Planning schedule updated");
          const fresh = await tx.booking.findUniqueOrThrow({
            where: { id: booking.id },
            include: { commercialContractShift: { select: { id: true } } },
          });
          if (+fresh.updatedAt !== +booking.updatedAt) throw new DriverPortalError(409, "Booking changed. Refresh before rescheduling.");
          if (fresh.status === BookingStatus.IN_PROGRESS || fresh.driverJourneyStartedAt) throw new DriverPortalError(409, "Resolve the active journey before rescheduling.");
          const prospective = { ...fresh, collectionDate: collectionDate ? new Date(collectionDate) : fresh.collectionDate, collectionWindow: req.body.collectionWindow === undefined ? fresh.collectionWindow : getString(req.body.collectionWindow), estimatedStartTime: estimatedStartTime ? new Date(estimatedStartTime) : fresh.estimatedStartTime, estimatedEndTime: estimatedEndTime ? new Date(estimatedEndTime) : fresh.estimatedEndTime };
          if (!Number.isFinite(+prospective.collectionDate) || !prospective.collectionWindow || (prospective.estimatedStartTime && !Number.isFinite(+prospective.estimatedStartTime)) || (prospective.estimatedEndTime && !Number.isFinite(+prospective.estimatedEndTime))) throw new DriverPortalError(400, "Enter valid booking dates and times.");
          if (fresh.commercialContractShift && (+prospective.collectionDate !== +fresh.collectionDate ||
              prospective.collectionWindow !== fresh.collectionWindow ||
              Number(prospective.estimatedStartTime) !== Number(fresh.estimatedStartTime) ||
              Number(prospective.estimatedEndTime) !== Number(fresh.estimatedEndTime))) {
            throw new DriverPortalError(409, "This shift follows the agreed commercial contract schedule.");
          }
          const planned = await bookingWindow(tx, prospective);
          if (!status || !["CANCELLED", "EXPIRED", "COMPLETED"].includes(status)) await assertPlan(tx, { bookingId: fresh.id, quoteId: fresh.quoteId, driverId: fresh.driverId, vehicleId: fresh.vehicleId, ...planned });
          const result = await tx.booking.update({
          where: {
            id: booking.id,
          },

          data: {
            collectionDate:
              collectionDate
                ? new Date(
                    collectionDate,
                  )
                : undefined,

            estimatedStartTime:
              estimatedStartTime
                ? new Date(
                    estimatedStartTime,
                  )
                : undefined,

            estimatedEndTime:
              estimatedEndTime
                ? new Date(
                    estimatedEndTime,
                  )
                : undefined,

            collectionWindow:
              req.body
                .collectionWindow !==
              undefined
                ? getString(
                    req.body
                      .collectionWindow,
                  )
                : undefined,

            status: status
              ? (status as BookingStatus)
              : undefined,

            dispatchNotes:
              req.body.dispatchNotes !==
              undefined
                ? getString(
                    req.body
                      .dispatchNotes,
                  ) || null
                : undefined,
          },

          include:
            planningBookingInclude(),
        });
          if (fresh.vehicleId) await tx.vehicleReservation.upsert({ where: { bookingId: fresh.id }, create: { bookingId: fresh.id, quoteId: fresh.quoteId, vehicleId: fresh.vehicleId, reservedFrom: planned.startsAt, reservedUntil: planned.endsAt, status: ["CANCELLED", "EXPIRED", "COMPLETED"].includes(status) ? ReservationStatus.CANCELLED : ReservationStatus.CONFIRMED }, update: { reservedFrom: planned.startsAt, reservedUntil: planned.endsAt, status: ["CANCELLED", "EXPIRED", "COMPLETED"].includes(status) ? ReservationStatus.CANCELLED : ReservationStatus.CONFIRMED, expiresAt: null } });
          return result;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

      res.json({
        success: true,
        booking: updatedBooking,
      });
    } catch (error) {
      if (error instanceof DriverPortalError) return res.status(error.status).json({ error: error.message });
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2010", "P2004", "P2034"].includes(error.code)) return res.status(409).json({ error: "Fleet allocation conflict. Refresh and choose another driver, van or time." });
      console.error(
        "Planning schedule update error:",
        error,
      );

      res.status(500).json({
        error:
          "Unable to update booking schedule.",
      });
    }
  },
);

export default router;
