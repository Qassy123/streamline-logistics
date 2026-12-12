import { deliveryProofGroups } from "../lib/deliveryProof";
import {centralAdminAccess} from "../lib/centralAdmin";
import {newNotices,checkNewNotice} from "../lib/adminNewNotices";
import { assertFutureCollection } from "../lib/collectionSchedule";
import { bookingSectionWhere } from "../lib/bookingSections";
import {approveBookingRefund,completeManualBookingRefund} from "../lib/bookingRefunds";
import {editBooking,bookingEditInclude} from "../lib/bookingChanges";
import { reviewJob } from "../lib/completedJobs";
import { officeTracking, OfficeTrackingError } from "../lib/driverOfficeTracking";
import { calendarBookingRange } from "../lib/calendarBookingRange";
import { ukMidnight } from "../lib/driverPayroll";
import { readFleetAvailability, findFleetVehicle } from "../lib/fleetAvailability";
import {
  BookingStatus,
  Prisma,
  ReservationStatus,
} from "@prisma/client";
import { Router } from "express";
import crypto from "crypto";
import { prisma } from "../lib/prisma";
import { getReservationWindow } from "../lib/reservationWindow";

const router = Router();

const PAYMENT_RESERVATION_MINUTES = 30;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

export async function generateBookingReference(
  transaction: Prisma.TransactionClient | typeof prisma = prisma,
) {
  const latestBooking = await transaction.booking.findFirst({
    orderBy: {
      createdAt: "desc",
    },
    select: {
      createdAt: true,
    },
  });

  const now = new Date();
  const referenceDate =
    latestBooking && latestBooking.createdAt > now
      ? latestBooking.createdAt
      : now;

  const datePart = [
    referenceDate.getUTCFullYear(),
    String(referenceDate.getUTCMonth() + 1).padStart(2, "0"),
    String(referenceDate.getUTCDate()).padStart(2, "0"),
  ].join("");

  const prefix = `SL-${datePart}-`;

  const existingReferences = await transaction.booking.findMany({
    where: {
      reference: {
        startsWith: prefix,
      },
    },
    select: {
      reference: true,
    },
  });

  const highestSequence = existingReferences.reduce((highest, booking) => {
    const sequence = booking.reference.slice(prefix.length);

    if (!/^\d+$/.test(sequence)) {
      return highest;
    }

    const numericSequence = Number.parseInt(sequence, 10);

    return Number.isSafeInteger(numericSequence)
      ? Math.max(highest, numericSequence)
      : highest;
  }, 0);

  return `${prefix}${String(highestSequence + 1).padStart(6, "0")}`;
}

function getString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function getOptionalString(value: unknown) {
  const cleanValue = getString(value);
  return cleanValue || null;
}

function getPositiveInteger(value: unknown, fallback: number) {
  const parsedValue = Number.parseInt(String(value ?? ""), 10);

  if (!Number.isFinite(parsedValue) || parsedValue < 1) {
    return fallback;
  }

  return parsedValue;
}

function getAuthToken(req: { headers: { authorization?: string } }) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    return "";
  }

  return header.replace("Bearer ", "").trim();
}

function hashToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function requireAdmin(req: { headers: { [key: string]: unknown } }) { return centralAdminAccess(req); }

async function getAuthenticatedUser(req: {
  headers: { authorization?: string };
}) {
  const token = getAuthToken(req);

  if (!token) return null;

  const session = await prisma.userSession.findUnique({
    where: {
      tokenHash: hashToken(token),
    },
    include: {
      user: { include: { commercialTariffAssignment: { select: { customerId: true } } } },
    },
  });

  if (!session || session.expiresAt <= new Date()) {
    if (session) {
      await prisma.userSession.delete({
        where: {
          id: session.id,
        },
      });
    }

    return null;
  }

  return session.user;
}

async function autoSaveRouteFromConfirmedBooking(bookingId: string) {
  const booking = await prisma.booking.findUnique({
    where: {
      id: bookingId,
    },
    include: {
      quote: true,
    },
  });

  if (!booking || !booking.userId || !booking.quote) return;

  const quote = booking.quote;

  const existingSavedRoute = await prisma.savedRoute.findFirst({
    where: {
      userId: booking.userId,
      collectionAddress: quote.collectionAddress,
      deliveryAddress: quote.deliveryAddress,
      deliveryType: quote.deliveryType,
      journeyType: quote.journeyType,
      vehicleSize: quote.vehicleSize,
    },
  });

  if (existingSavedRoute) return;

  await prisma.savedRoute.create({
    data: {
      userId: booking.userId,
      name: `${quote.collectionAddress} to ${quote.deliveryAddress}`,
      deliveryType: quote.deliveryType,
      journeyType: quote.journeyType,
      capacityPercent: quote.capacityPercent,
      vehicleSize: quote.vehicleSize,
      collectionAddress: quote.collectionAddress,
      collectionAddressDetails:
        quote.collectionAddressDetails === null
          ? Prisma.JsonNull
          : quote.collectionAddressDetails,
      deliveryAddress: quote.deliveryAddress,
      deliveryAddressDetails:
        quote.deliveryAddressDetails === null
          ? Prisma.JsonNull
          : quote.deliveryAddressDetails,
      returnAddress: quote.returnAddress,
      extraDrops:
        quote.extraDrops === null ? Prisma.JsonNull : quote.extraDrops,
      whatAreWeCollecting: quote.whatAreWeCollecting,
      loadDescription: quote.loadDescription,
      specialInstructions: quote.specialInstructions,
      contactPreference: quote.contactPreference,
    },
  });
}

function adminBookingInclude() {
  return {
    commercialContractShift: { select: { id: true, contractId: true } },
    refundRequests: true,
    quote: true,
    user: true,
    vehicle: true,
    driver: true,
    payments: true,
    invoices: true,
    pod: true,
    reservation: { include: { vehicle: true } },
    trackingEvents: {
      orderBy: {
        createdAt: "asc",
      },
    },
  } satisfies Prisma.BookingInclude;
}

async function getTradeCreditPosition(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      billingProfile: true,
      tradeAccount: true,
    },
  });

  if (!user) {
    throw new Error("Customer account not found.");
  }

  const invoices = await prisma.invoice.findMany({
    where: {
      userId,
      status: {
        notIn: ["PAID", "VOID", "CREDITED", "CANCELLED"],
      },
    },
    include: {
      allocations: true,
      creditNotes: true,
    },
  });

  const outstandingInvoices = invoices.reduce((sum, invoice) => {
    const amountPaid = invoice.allocations.reduce(
      (paid, allocation) => paid.add(allocation.amount),
      new Prisma.Decimal(0),
    );
    const creditedAmount = invoice.creditNotes
      .filter((creditNote) => creditNote.status === "ISSUED")
      .reduce(
        (credited, creditNote) => credited.add(creditNote.amount),
        new Prisma.Decimal(0),
      );
    const remaining = invoice.total.sub(amountPaid).sub(creditedAmount);

    return sum.add(remaining.greaterThan(0) ? remaining : 0);
  }, new Prisma.Decimal(0));

  const [completedUninvoicedResult, committedPayLaterResult] =
    await Promise.all([
      prisma.booking.aggregate({
        where: {
          userId,
          status: BookingStatus.COMPLETED,
          invoices: { none: {} },
          invoiceBookings: { none: {} },
        },
        _sum: { totalPrice: true },
      }),
      prisma.booking.aggregate({
        where: {
          userId,
          status: {
            in: [
              BookingStatus.CONFIRMED,
              BookingStatus.ASSIGNED,
              BookingStatus.IN_PROGRESS,
            ],
          },
          invoices: { none: {} },
          invoiceBookings: { none: {} },
        },
        _sum: { totalPrice: true },
      }),
    ]);

  const completedUninvoiced = new Prisma.Decimal(
    completedUninvoicedResult._sum.totalPrice || 0,
  );
  const committedPayLater = new Prisma.Decimal(
    committedPayLaterResult._sum.totalPrice || 0,
  );
  const exposure = outstandingInvoices
    .add(completedUninvoiced)
    .add(committedPayLater)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const creditLimit = new Prisma.Decimal(
    user.billingProfile?.creditLimit ?? user.tradeAccount?.creditLimit ?? 0,
  );
  const availableCredit = creditLimit
    .sub(exposure)
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

  return {
    user,
    billingProfile: user.billingProfile,
    tradeAccount: user.tradeAccount,
    creditLimit,
    outstandingInvoices,
    completedUninvoiced,
    committedPayLater,
    exposure,
    availableCredit,
    creditFacilityOnHold:
      user.billingProfile?.creditFacilityOnHold ??
      user.tradeAccount?.creditFacilityOnHold ??
      false,
    holdReason:
      user.billingProfile?.holdReason ??
      user.tradeAccount?.creditHoldReason ??
      null,
    paymentTermsDays:
      user.billingProfile?.paymentTermsDays ??
      user.tradeAccount?.paymentTermsDays ??
      30,
    poRequired: user.billingProfile?.poRequired ?? false,
  };
}

async function findAvailableVehicleForWindow(params: {
  vehicleType: string;
  reservedFrom: Date;
  reservedUntil: Date;
  excludeBookingId?: string;
}) {
  return findFleetVehicle(prisma, params);
}

/* ---------------------------------
   Admin Booking Management
---------------------------------- */

router.get("/admin/new-notices",async(req,res)=>{const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});try{res.setHeader("Cache-Control","no-store");res.json({notices:await newNotices("BOOKING")});}catch{res.status(500).json({error:"Unable to load new records."});}});
router.post("/admin/new-notices/:id/check",async(req,res)=>{const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});try{await checkNewNotice("BOOKING",req.params.id);res.json({success:true});}catch{res.status(500).json({error:"Unable to mark record checked."});}});
router.get("/admin/completed-jobs", async (req, res) => {
  const admin = requireAdmin(req); if (!admin.authorised) return res.status(admin.status).json({ error: admin.error });
  try {
    const page = Math.min(100000, Math.max(1, Math.floor(Number(req.query.page)) || 1)), q = getString(req.query.search).slice(0,120), filter = getString(req.query.status);
    const customerId = getString(req.query.customerId);
    if (req.query.customerId !== undefined && (!customerId || customerId.length > 128)) return res.status(400).json({ error: "Choose a valid customer account." });
    if (customerId && !await prisma.user.findUnique({ where: { id: customerId }, select: { id: true } })) return res.status(404).json({ error: "Customer account not found." });
    const where: Prisma.BookingWhereInput = { archivedCustomerId: null, ...(customerId ? { userId: customerId } : {}), status: filter === "COMPLETED" ? "COMPLETED" : filter === "CANCELLED" ? "CANCELLED" : filter === "OPEN" ? { in: ["CONFIRMED", "ASSIGNED", "IN_PROGRESS"] } : { not: "PENDING_PAYMENT" }, ...(q ? { OR: [{ reference: { contains: q, mode: "insensitive" } }, { user: { is: { companyName: { contains: q, mode: "insensitive" } } } }] } : {}) };
    if(["CURRENT","FUTURE"].includes(filter)){delete where.status;where.AND=[bookingSectionWhere(filter)];}
    const [jobs,total] = await Promise.all([prisma.booking.findMany({ where, orderBy: [{ collectionDate: "desc" }, { id: "asc" }], skip: (page-1)*50, take: 50, include: { quote: { select: { companyName: true, customerName: true } }, user: { select: { id: true, companyName: true, name: true, accountType: true } }, driver: { select: { name: true } }, invoices: { select: { id: true, invoiceNumber: true } }, invoiceBookings: { select: { invoiceId: true } }, trackingEvents: { where: { status: "COMPLETED" }, orderBy: { createdAt: "asc" }, take: 1, select: { createdAt: true } }, pod: { select: { deliveredAt: true } } } }), prisma.booking.count({ where })]);
    res.setHeader("Cache-Control", "no-store"); res.json({ jobs: jobs.map(job => ({ ...job, completedAt: job.status === "COMPLETED" ? job.trackingEvents?.[0]?.createdAt || job.pod?.deliveredAt || null : null })),total,page,pages: Math.max(1,Math.ceil(total/50)) });
  } catch { res.status(500).json({ error: "Unable to load completed jobs." }); }
});
router.post("/admin/completed-jobs/:id/review", async (req,res) => {
  const admin = requireAdmin(req); if (!admin.authorised) return res.status(admin.status).json({ error: admin.error });
  if (!["COMPLETE","CANCEL"].includes(req.body.action)) return res.status(400).json({ error: "Choose Complete or Cancel." });
  const customerId = getString(req.body.customerId);
  if (req.body.customerId !== undefined && (!customerId || customerId.length > 128)) return res.status(400).json({ error: "Choose a valid customer account." });
  try {
    if (customerId && !await prisma.booking.findFirst({ where: { id: getString(req.params.id), userId: customerId, archivedCustomerId: null }, select: { id: true } })) return res.status(404).json({ error: "Job not found in this customer account." });
    res.json({ booking: await reviewJob(getString(req.params.id), req.body.action, getString(req.body.reason)) }); }
  catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "Unable to review job." }); }
});

router.get("/admin/overdue", async (req, res) => {
  const admin = requireAdmin(req);
  if (!admin.authorised) return res.status(admin.status).json({ error: admin.error });
  try {
    const where: Prisma.BookingWhereInput = {
      archivedCustomerId: null,
      estimatedEndTime: { lt: new Date() },
      status: { in: [BookingStatus.CONFIRMED, BookingStatus.ASSIGNED, BookingStatus.IN_PROGRESS] },
    };
    const page = getPositiveInteger(req.query.page, 1);
    const pageSize = 20;
    const [bookings, total] = await Promise.all([
      prisma.booking.findMany({
        where,
        select: { id: true, reference: true, estimatedEndTime: true },
        orderBy: [{ estimatedEndTime: "desc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.booking.count({ where }),
    ]);
    return res.json({ bookings, total, pageSize });
  } catch (error) {
    console.error("Overdue booking alert error:", error);
    return res.status(500).json({ error: "Unable to load overdue bookings." });
  }
});

router.get("/admin/list", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const page = getPositiveInteger(req.query.page, 1);
    const pageSize = Math.min(
      getPositiveInteger(req.query.pageSize, DEFAULT_PAGE_SIZE),
      MAX_PAGE_SIZE,
    );
    const search = getString(req.query.search);
    const status = getString(req.query.status).toUpperCase();
    const dateFrom = getString(req.query.dateFrom);
    const dateTo = getString(req.query.dateTo);
    const vehicleId = getString(req.query.vehicleId);
    const driverId = getString(req.query.driverId);

    const where: Prisma.BookingWhereInput = { NOT: { status: "CANCELLED", commercialAllocation: { not: Prisma.DbNull } } };

    if (search) {
      where.OR = [
        {
          reference: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          collectionAddress: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          deliveryAddress: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          customerReference: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          purchaseOrderNumber: {
            contains: search,
            mode: "insensitive",
          },
        },
        {
          user: {
            is: {
              name: {
                contains: search,
                mode: "insensitive",
              },
            },
          },
        },
        {
          user: {
            is: {
              companyName: {
                contains: search,
                mode: "insensitive",
              },
            },
          },
        },
        {
          user: {
            is: {
              email: {
                contains: search,
                mode: "insensitive",
              },
            },
          },
        },
      ];
    }

    if (status && status !== "ALL") {
      if (!Object.values(BookingStatus).includes(status as BookingStatus)) {
        return res.status(400).json({
          error: "Invalid booking status filter.",
        });
      }

      where.status = status as BookingStatus;
    }

    if (req.query.calendar === "true" && dateFrom && dateTo) {
      const rangeStart = ukMidnight(dateFrom);
      ukMidnight(dateTo);
      const next = new Date(dateTo + "T00:00:00Z"); next.setUTCDate(next.getUTCDate() + 1);
      const rangeEnd = ukMidnight(next.toISOString().slice(0, 10));
      if (+rangeEnd <= +rangeStart) return res.status(400).json({ error: "Choose a valid calendar range." });
      where.AND = [calendarBookingRange(rangeStart, rangeEnd, new Date(dateFrom + "T00:00:00Z"), next)];
    } else {
    if (dateFrom || dateTo) {
      where.collectionDate = {};

      if (dateFrom) {
        where.collectionDate.gte = new Date(`${dateFrom}T00:00:00.000Z`);
      }

      if (dateTo) {
        where.collectionDate.lte = new Date(`${dateTo}T23:59:59.999Z`);
      }
    }

    }

    if (vehicleId && vehicleId !== "ALL") {
      where.vehicleId = vehicleId;
    }

    if (driverId && driverId !== "ALL") {
      where.driverId = driverId;
    }

    if(req.query.confirmedOnly==="true")where.AND=[...(Array.isArray(where.AND)?where.AND:where.AND?[where.AND]:[]),{status:{in:[BookingStatus.CONFIRMED,BookingStatus.ASSIGNED,BookingStatus.IN_PROGRESS]}}];

    const [bookings, total, statusTotals, vehicles, drivers] =
      await Promise.all([
        prisma.booking.findMany({
          where,
          orderBy: [{ collectionDate: "desc" }, { id: "asc" }],
          include: adminBookingInclude(),
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.booking.count({
          where,
        }),
        prisma.booking.groupBy({
          by: ["status"],
          _count: {
            _all: true,
          },
        }),
        prisma.vehicle.findMany({
          where: {
            active: true,
          },
          orderBy: {
            name: "asc",
          },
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
      ]);

    res.json({
      bookings,
      vehicles,
      drivers,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
      summary: {
        byStatus: Object.fromEntries(
          statusTotals.map((item) => [
            item.status,
            item._count._all,
          ]),
        ),
      },
    });
  } catch (error) {
    console.error("Admin booking list error:", error);

    res.status(500).json({
      error: "Unable to load bookings.",
    });
  }
});

router.get("/admin/:id", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const booking = await prisma.booking.findUnique({
      where: {
        id: req.params.id,
      },
      include: adminBookingInclude(),
    });

    if (!booking) {
      return res.status(404).json({
        error: "Booking not found.",
      });
    }

    res.json({
      booking,
    });
  } catch (error) {
    console.error("Admin booking detail error:", error);

    res.status(500).json({
      error: "Unable to load booking.",
    });
  }
});

router.post("/admin/:id/cancel", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({ error: admin.error });
  }

  try {
    const current = await prisma.booking.findUnique({
      where: { id: req.params.id },
      include: { reservation: true, commercialContractShift: { include: { contract: true } } },
    });

    if (!current) {
      return res.status(404).json({ error: "Booking not found." });
    }

    if (current.status === BookingStatus.COMPLETED) {
      return res.status(409).json({
        error: "A completed booking cannot be cancelled.",
      });
    }

    if (current.status === BookingStatus.CANCELLED) {
      const booking = await prisma.booking.findUnique({
        where: { id: current.id },
        include: adminBookingInclude(),
      });

      return res.json({ success: true, booking });
    }

    const booking = await prisma.$transaction(async (transaction) => {
      const shift = current.commercialContractShift;
      let draftInvoiceId: string | undefined;
      const month = shift?.serviceDate.toISOString().slice(0, 7);
      if (shift && month) {
        const [{ fleetMutation }, { DriverPortalError }] = await Promise.all([
          import("../lib/fleetOperations"), import("../lib/driverPortal"),
        ]);
        await fleetMutation(transaction, admin.admin ? { id: admin.admin.id, label: admin.admin.name } : undefined, "Commercial contract shift cancelled");
        await transaction.$executeRaw`SELECT pg_advisory_xact_lock(73121012)`;
        await transaction.$queryRaw`SELECT id FROM "Booking" WHERE id = ${current.id} FOR UPDATE`;
        const fresh = await transaction.booking.findUniqueOrThrow({ where: { id: current.id }, select: { updatedAt: true, status: true, driverJourneyStartedAt: true } });
        if (+fresh.updatedAt !== +current.updatedAt || !["CONFIRMED", "ASSIGNED"].includes(fresh.status) || fresh.driverJourneyStartedAt) {
          throw new DriverPortalError(409, "Only an unstarted shift can be cancelled here. Refresh the booking before retrying.");
        }
        const linked = await transaction.commercialContractInvoice.findUnique({
          where: { contractId_month: { contractId: shift.contractId, month } }, include: { invoice: { select: { status: true } } },
        });
        if (linked && linked.invoice.status !== "DRAFT") throw new DriverPortalError(409, "This shift’s invoice has already been finalised.");
        draftInvoiceId = linked?.invoiceId;
        await transaction.commercialContractShift.update({ where: { id: shift.id }, data: { decision: null } });
      }
      const updated = await transaction.booking.update({
        where: { id: current.id },
        data: {
          status: BookingStatus.CANCELLED,
          reservation: current.reservation
            ? {
                update: {
                  status: ReservationStatus.CANCELLED,
                  expiresAt: null,
                },
              }
            : undefined,
          trackingEvents: {
            create: {
              status: BookingStatus.CANCELLED,
              title: "Booking cancelled",
              description: "Booking cancelled by the administration team.",
              userVisible: true,
            },
          },
        },
        include: adminBookingInclude(),
      });

      if (current.driverId) {
        const otherDriverBooking = await transaction.booking.findFirst({
          where: {
            id: { not: current.id },
            driverId: current.driverId,
            status: {
              in: [
                BookingStatus.CONFIRMED,
                BookingStatus.ASSIGNED,
                BookingStatus.IN_PROGRESS,
              ],
            },
          },
          select: { id: true },
        });

        if (!otherDriverBooking) {
          await transaction.driver.update({
            where: { id: current.driverId },
            data: { availability: "AVAILABLE" },
          });
        }
      }

      if (current.vehicleId) {
        const [otherVehicleBooking, otherVehicleReservation] = await Promise.all([
          transaction.booking.findFirst({
            where: {
              id: { not: current.id },
              vehicleId: current.vehicleId,
              status: {
                in: [
                  BookingStatus.PENDING_PAYMENT,
                  BookingStatus.CONFIRMED,
                  BookingStatus.ASSIGNED,
                  BookingStatus.IN_PROGRESS,
                ],
              },
            },
            select: { id: true },
          }),
          transaction.vehicleReservation.findFirst({
            where: {
              bookingId: { not: current.id },
              vehicleId: current.vehicleId,
              status: {
                in: [ReservationStatus.ACTIVE, ReservationStatus.CONFIRMED],
              },
            },
            select: { id: true },
          }),
        ]);

        if (!otherVehicleBooking && !otherVehicleReservation) {
          await transaction.vehicle.update({
            where: { id: current.vehicleId },
            data: { status: "AVAILABLE" },
          });
        }
      }

      if (shift && month && draftInvoiceId) {
        const { refreshContractDraft } = await import("../lib/commercialContracts");
        await refreshContractDraft(transaction, shift.contract, month, draftInvoiceId);
      }
      return updated;
    });

    return res.json({ success: true, booking });
  } catch (error) {
    if (error instanceof Error && error.name === "DriverPortalError" && "status" in error && typeof error.status === "number") {
      return res.status(error.status).json({ error: error.message });
    }
    console.error("Admin booking cancellation error:", error);

    return res.status(500).json({
      error: "Unable to cancel booking.",
    });
  }
});

router.post("/admin/:id/refunds/:refundId/approve",async(req,res)=>{
 const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});
 try{const refund=await approveBookingRefund(getString(req.params.id),getString(req.params.refundId));res.json({success:true,refund,booking:await prisma.booking.findUnique({where:{id:getString(req.params.id)},include:bookingEditInclude})});}
 catch(error){res.status(409).json({error:error instanceof Error?error.message:"Unable to approve refund."});}
});
router.post("/admin/:id/refunds/:refundId/record-manual",async(req,res)=>{
 const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});
 try{const refund=await completeManualBookingRefund(getString(req.params.id),getString(req.params.refundId),getString(req.body.reference));res.json({success:true,refund,booking:await prisma.booking.findUnique({where:{id:getString(req.params.id)},include:bookingEditInclude})});}
 catch(error){res.status(409).json({error:error instanceof Error?error.message:"Unable to record refund."});}
});
router.patch("/admin/:id", async(req,res)=>{
 const admin=requireAdmin(req);if(!admin.authorised)return res.status(admin.status).json({error:admin.error});
 const status=getString(req.body?.status).toUpperCase();
 if(status && !["COMPLETED","CANCELLED"].includes(status))return res.status(400).json({error:"Change booking status using the planning or completed-jobs controls."});
 try{
  if(status){const id=getString(req.params.id);await reviewJob(id,status==="COMPLETED"?"COMPLETE":"CANCEL",getString(req.body.reason));return res.json({success:true,booking:await prisma.booking.findUnique({where:{id},include:bookingEditInclude})});}
  const booking=await editBooking(getString(req.params.id),req.body||{});res.json({success:true,booking});
 }catch(error){res.status(409).json({error:error instanceof Error?error.message:"Unable to update booking."});}
});

/*
 * Tab 4 - Planning / Create Booking
 *
 * Admin-only booking creation from an already calculated quote.
 *
 * The booking remains operationally unassigned (no exact vehicle/driver),
 * but fleet capacity is reserved immediately against a physical vehicle slot.
 * Planning can later move that reservation to the exact vehicle selected by
 * the admin, without allowing the same capacity to be sold twice.
 */
router.post("/admin/from-quote/:quoteId", async (req, res) => {
  const admin = requireAdmin(req);

  if (!admin.authorised) {
    return res.status(admin.status).json({
      error: admin.error,
    });
  }

  try {
    const quote = await prisma.quote.findUnique({
      where: {
        id: req.params.quoteId,
      },
      include: {
        booking: true,
        user: {
          include: {
            billingProfile: true,
            tradeAccount: true,
          },
        },
      },
    });

    if (!quote || quote.archivedCustomerId) {
      return res.status(404).json({
        error: "Quote not found",
      });
    }
    if (!quote.booking && quote.userId && await prisma.commercialTariffAssignment.findUnique({ where: { customerId: quote.userId } })) {
      return res.status(403).json({ error: "New commercial bookings must be allocated as shifts." });
    }
    if(!quote.booking)assertFutureCollection(quote.collectionDate,quote.collectionWindow);

    if ((!quote.userId || !quote.user) && quote.booking) {
      return res.status(409).json({ error: "Booking already exists for this quote. Refresh Planning before trying again.", code: "BOOKING_ALREADY_EXISTS" });
    }
    if (!quote.userId || !quote.user) {
      const { reservedFrom, reservedUntil } = getReservationWindow(
        quote.collectionDate,
        quote.collectionWindow,
      );

      const reservedVehicle = await findAvailableVehicleForWindow({
        vehicleType: quote.vehicleSize,
        reservedFrom,
        reservedUntil,
      });

      if (!reservedVehicle) {
        return res.status(409).json({
          error: "No vehicle available for this collection window.",
          code: "NO_VEHICLE_CAPACITY",
        });
      }

      const guestBooking = await prisma.$transaction(async (transaction) => {
        const createdBooking = await transaction.booking.create({
          data: {
            reference: await generateBookingReference(transaction),
            status: BookingStatus.CONFIRMED,
            quoteId: quote.id,
            userId: null,
            vehicleId: null,
            driverId: null,
            vehicleType: quote.vehicleSize,
            collectionDate: quote.collectionDate,
            collectionWindow: quote.collectionWindow,
            collectionAddress: quote.collectionAddress,
            deliveryAddress: quote.deliveryAddress,
            extraDrops:
              quote.extraDrops === null ? Prisma.JsonNull : quote.extraDrops,
            estimatedStartTime: reservedFrom,
            estimatedEndTime: reservedUntil,
            vehicleAvailableAt: reservedUntil,
            totalPrice: quote.totalPrice!,
            customerReference: getOptionalString(req.body.customerReference),
            reservation: {
              create: {
                vehicleId: reservedVehicle.id,
                quoteId: quote.id,
                status: ReservationStatus.CONFIRMED,
                reservedFrom,
                reservedUntil,
                expiresAt: null,
              },
            },
            trackingEvents: {
              create: {
                status: BookingStatus.CONFIRMED,
                title: "Guest Booking Created",
                description:
                  "Guest booking created by the administration team and awaiting planning assignment.",
                userVisible: false,
              },
            },
          },
          include: adminBookingInclude(),
        });

        await transaction.quote.update({
          where: { id: quote.id },
          data: {
            status: "Converted to Booking",
            convertedAt: new Date(),
          },
        });

        return createdBooking;
      });

      return res.status(201).json({
        success: true,
        action: "GUEST_BOOKING_CREATED",
        accountType: "GUEST",
        booking: guestBooking,
      });
    }

    if (quote.user.accountStatus !== "ACTIVE") {
      return res.status(403).json({
        error:
          "This customer account is not active. New bookings cannot be created.",
      });
    }

    if (quote.booking) {
      return res.status(409).json({
        error: "Booking already exists for this quote",
      });
    }

    if (!quote.totalPrice) {
      return res.status(400).json({
        error: "Quote has no total price",
      });
    }

    if (!quote.collectionWindow || quote.collectionWindow === "ASAP") {
      return res.status(400).json({
        error: "A fixed collection window is required before booking",
      });
    }

    /*
     * Business accounts remain pay-now.
     * The admin Planning/Create Booking page should use this response to
     * redirect to the existing Payments page for the selected quote.
     * No booking is created here, so the existing Stripe flow remains the
     * source of truth for pay-now confirmation.
     */
    if (quote.user.accountType !== "TRADE") {
      return res.status(200).json({
        success: true,
        action: "PAYMENT_REQUIRED",
        accountType: quote.user.accountType,
        quoteId: quote.id,
        paymentUrl: `/payments?quoteId=${encodeURIComponent(quote.id)}&adminCheckout=1`,
      });
    }

    if (!quote.user.tradeAccount || quote.user.tradeAccount.status !== "APPROVED") {
      return res.status(403).json({
        error: "This trade account is not approved for pay-later bookings.",
      });
    }

    const creditPosition = await getTradeCreditPosition(quote.userId);
    const paymentTermsDays = [7, 14, 30].includes(creditPosition.paymentTermsDays)
      ? creditPosition.paymentTermsDays
      : 30;
    const purchaseOrderNumber = getOptionalString(req.body.purchaseOrderNumber);
    const customerReference = getOptionalString(req.body.customerReference);
    const creditOverrideReason = getString(req.body.creditOverrideReason);
    const approvedByAdminId = centralAdminAccess(req).admin!.id;
    const bookingAmount = new Prisma.Decimal(quote.totalPrice).toDecimalPlaces(
      2,
      Prisma.Decimal.ROUND_HALF_UP,
    );

    if (creditPosition.creditFacilityOnHold) {
      return res.status(409).json({
        error: creditPosition.holdReason
          ? `This customer's trade credit facility is on hold: ${creditPosition.holdReason}`
          : "This customer's trade credit facility is on hold.",
        code: "CREDIT_FACILITY_ON_HOLD",
        credit: {
          creditLimit: creditPosition.creditLimit,
          exposure: creditPosition.exposure,
          availableCredit: creditPosition.availableCredit,
        },
      });
    }

    if (creditPosition.poRequired && !purchaseOrderNumber) {
      return res.status(400).json({
        error: "A PO/order reference is required for this trade account.",
        code: "PO_REQUIRED",
      });
    }

    const exceedsCreditLimit = bookingAmount.greaterThan(
      creditPosition.availableCredit,
    );

    if (exceedsCreditLimit && (!creditOverrideReason || !approvedByAdminId)) {
      return res.status(409).json({
        error:
          "This booking would exceed the customer's available trade credit. An authorised admin override with a reason is required to continue.",
        code: "CREDIT_LIMIT_EXCEEDED",
        credit: {
          creditLimit: creditPosition.creditLimit,
          outstandingInvoices: creditPosition.outstandingInvoices,
          completedUninvoiced: creditPosition.completedUninvoiced,
          committedPayLater: creditPosition.committedPayLater,
          exposure: creditPosition.exposure,
          availableCredit: creditPosition.availableCredit,
          requestedAmount: bookingAmount,
        },
      });
    }

    const { reservedFrom, reservedUntil } = getReservationWindow(
      quote.collectionDate,
      quote.collectionWindow,
    );

    const reservedVehicle = await findAvailableVehicleForWindow({
      vehicleType: quote.vehicleSize,
      reservedFrom,
      reservedUntil,
    });

    if (!reservedVehicle) {
      return res.status(409).json({
        error: "No vehicle available for this collection window.",
        code: "NO_VEHICLE_CAPACITY",
      });
    }

    const booking = await prisma.$transaction(async (transaction) => {
      const createdBooking = await transaction.booking.create({
        data: {
          reference: await generateBookingReference(transaction),
          status: BookingStatus.CONFIRMED,
          quoteId: quote.id,
          userId: quote.userId,

          /*
           * Deliberately unassigned.
           * Tab 4 drag-and-drop chooses the exact vehicle afterwards.
           */
          vehicleId: null,
          driverId: null,
          vehicleType: quote.vehicleSize,

          collectionDate: quote.collectionDate,
          collectionWindow: quote.collectionWindow,
          collectionAddress: quote.collectionAddress,
          deliveryAddress: quote.deliveryAddress,
          extraDrops:
            quote.extraDrops === null ? Prisma.JsonNull : quote.extraDrops,

          estimatedStartTime: reservedFrom,
          estimatedEndTime: reservedUntil,
          vehicleAvailableAt: reservedUntil,

          totalPrice: quote.totalPrice!,
          purchaseOrderNumber,
          customerReference,

          reservation: {
            create: {
              vehicleId: reservedVehicle.id,
              quoteId: quote.id,
              status: ReservationStatus.CONFIRMED,
              reservedFrom,
              reservedUntil,
              expiresAt: null,
            },
          },

          trackingEvents: {
            create: {
              status: BookingStatus.CONFIRMED,
              title: "Trade Booking Created",
              description:
                "Trade pay-later booking created by the administration team and awaiting planning assignment.",
              userVisible: false,
            },
          },
        },
        include: adminBookingInclude(),
      });

      await transaction.quote.update({
        where: {
          id: quote.id,
        },
        data: {
          status: "Converted to Booking",
          convertedAt: new Date(),
        },
      });

      if (exceedsCreditLimit) {
        await transaction.creditOverride.create({
          data: {
            userId: quote.userId!,
            bookingId: createdBooking.id,
            requestedAmount: bookingAmount,
            reason: creditOverrideReason,
            approvedByAdminId,
          },
        });
      }

      return createdBooking;
    });

    return res.status(201).json({
      success: true,
      action: "TRADE_BOOKING_CREATED",
      accountType: "TRADE",
      booking,
      billing: {
        paymentMode: "PAY_LATER",
        paymentTermsDays,
        poRequired: creditPosition.poRequired,
        billingFrequency:
          creditPosition.billingProfile?.billingFrequency || "PER_BOOKING",
        invoiceMode:
          creditPosition.billingProfile?.invoiceMode || "PER_BOOKING",
        creditLimit: creditPosition.creditLimit,
        previousExposure: creditPosition.exposure,
        bookingAmount,
        exposureAfterBooking: creditPosition.exposure.add(bookingAmount),
        availableCreditAfterBooking: creditPosition.availableCredit.sub(bookingAmount),
        creditOverrideUsed: exceedsCreditLimit,
      },
    });
  } catch (error) {
    if(error instanceof Error && error.name==="CollectionScheduleError")return res.status(400).json({error:error.message});
    console.error("Admin booking creation from quote error:", error);

    const refusal = error instanceof Error && error.name === "DriverPortalError" && "status" in error && typeof error.status === "number" && error.status >= 400 && error.status < 500;
    if (refusal) return res.status(error.status as number).json({ error: error.message, code: "BOOKING_UNAVAILABLE" });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return res.status(409).json({ error: "This booking was already created or changed. Refresh Planning before trying again.", code: "BOOKING_CONFLICT" });
    return res.status(500).json({ error: "Unable to create planning booking. Please try again; if it continues, contact the office with the quote reference." });
  }
});

/* ---------------------------------
   Existing Booking Routes
---------------------------------- */

router.get("/", async (req, res) => {
  const access=requireAdmin(req);if(!access.authorised)return res.status(access.status).json({error:access.error});
  try {
    const bookings = await prisma.booking.findMany({
      orderBy: {
        createdAt: "desc",
      },
      include: {
        quote: true,
        user: true,
        vehicle: true,
        driver: true,
        payments: true,
        invoices: { where: { status: { not: "DRAFT" }, archivedCustomerId: null, OR: [{billingAccountType:"TRADE"},{userId:null},{user:{is:{accountType:{not:"BUSINESS"}}}},{status:"PAID"}] } },
        pod: true,
        reservation: true,
      },
    });

    res.json(bookings);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to fetch bookings",
    });
  }
});

router.get("/me/:bookingId/progress", async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated." });
    return res.json(await officeTracking(String(req.params.bookingId), user.id));
  } catch (error) { return res.status(error instanceof OfficeTrackingError ? error.status : 500).json({ error: error instanceof OfficeTrackingError ? error.message : "Unable to load delivery progress." }); }
});
router.get("/me/:bookingId/delivery-proof", async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ error: "Not authenticated." });
    const booking = await prisma.booking.findFirst({ where: { id: String(req.params.bookingId), userId: user.id, status: "COMPLETED" }, select: {
      reference: true, pod: { select: { recipientName: true, signatureUrl: true, photoUrl: true, deliveredAt: true } },
      driverStops: { orderBy: { sequence: "asc" }, select: { id: true, type: true, label: true, address: true, completedAt: true, evidence: { select: { recipientName: true, signatureUrl: true, photoUrls: true } } } },
    } });
    if (!booking) return res.status(404).json({ error: "Delivery proof not found for your account." });
    res.setHeader("Cache-Control", "no-store"); return res.json({ booking: { ...booking, proofGroups: deliveryProofGroups(booking.driverStops) } });
  } catch { return res.status(500).json({ error: "Unable to load delivery proof." }); }
});

router.get("/me", async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Not authenticated.",
      });
    }

    const commercial = Boolean(user.commercialTariffAssignment);
    const bookings = await prisma.booking.findMany({
      where: {
        userId: user.id,
        ...(commercial ? { status: { notIn: ["CANCELLED", "EXPIRED"] }, OR: [
          { commercialAllocation: { not: Prisma.DbNull } }, { commercialContractShift: { isNot: null } },
        ] } : {}),
      },
      orderBy: {
        createdAt: "desc",
      },
      include: {
        quote: true,
        vehicle: true,
        payments: true,
        invoices: { where: { status: { not: "DRAFT" }, archivedCustomerId: null, OR: [{billingAccountType:"TRADE"},{userId:null},{user:{is:{accountType:{not:"BUSINESS"}}}},{status:"PAID"}] } },
        pod: true,
        reservation: true,
        trackingEvents: {
          orderBy: {
            createdAt: "desc",
          },
        },
      },
    });

    res.setHeader("Cache-Control","no-store");
    res.json({ bookings: bookings.map(({ commercialAllocation: _allocation, ...booking }) => booking), ...(commercial ? { commercial: true } : {}), accountName: user.companyName || user.legalEntity || user.name, serverTime: new Date().toISOString() });
  } catch (error) {
    console.error("Fetch user bookings error:", error);

    res.status(500).json({
      error: "Failed to fetch your bookings.",
    });
  }
});

router.get("/me/tracking", async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Not authenticated.",
      });
    }

    const bookings = await prisma.booking.findMany({
      where: {
        userId: user.id,
        NOT: { status: "CANCELLED", commercialAllocation: { not: Prisma.DbNull } },
      },
      orderBy: {
        createdAt: "desc",
      },
      include: {
        quote: true,
        vehicle: true,
        trackingEvents: {
          where: {
            userVisible: true,
          },
          orderBy: {
            createdAt: "asc",
          },
        },
      },
    });

    res.json({
      bookings: bookings.map(({ commercialAllocation: _allocation, ...booking }) => booking),
    });
  } catch (error) {
    console.error("Fetch tracking error:", error);

    res.status(500).json({
      error: "Failed to fetch tracking.",
    });
  }
});

router.get("/me/invoices", async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);

    if (!user) {
      return res.status(401).json({
        error: "Not authenticated.",
      });
    }

    const invoices = await prisma.invoice.findMany({
      where: {
        userId: user.id,
        archivedCustomerId: null,
        status: {not:"DRAFT"}, NOT: { commercialPeriod: { not: null }, status: "VOID" }, ...(user.accountType === "BUSINESS" ? {OR:[{status:"PAID" as const},{billingAccountType:"TRADE" as const},...(user.commercialTariffAssignment ? [{commercialPeriod:{not:null}}] : [])]} : {}),
      },
      orderBy: {
        createdAt: "desc",
      },
      include: {
        booking: {
          include: {
            quote: true,
            pod: true,
            documents: true,
          },
        },
        invoiceBookings: {
          orderBy: {
            bookingDate: "asc",
          },
          include: {
            booking: {
              include: {
                quote: true,
                pod: true,
                documents: true,
              },
            },
          },
        },
        lines: {
          orderBy: {
            createdAt: "asc",
          },
        },
        allocations: {
          orderBy: {
            allocatedAt: "asc",
          },
          include: {
            payment: true,
          },
        },
        creditNotes: {
          orderBy: {
            issuedAt: "asc",
          },
        },
        documents: {
          orderBy: {
            createdAt: "asc",
          },
        },
      },
    });

    const now = new Date();

    const customerInvoices = invoices.map((invoice) => {
      const amountPaid = invoice.commercialPeriod && invoice.status === "PAID"
        ? invoice.total
        : invoice.allocations.reduce((sum, allocation) => sum.add(allocation.amount), new Prisma.Decimal(0));
      const creditedAmount = invoice.creditNotes
        .filter((creditNote) => creditNote.status !== "CANCELLED")
        .reduce(
          (sum, creditNote) => sum.add(creditNote.amount),
          new Prisma.Decimal(0),
        );
      const outstanding = Prisma.Decimal.max(
        new Prisma.Decimal(0),
        invoice.total.sub(amountPaid).sub(creditedAmount),
      );

      let effectiveStatus = invoice.status;

      if (outstanding.equals(0) && amountPaid.greaterThan(0)) {
        effectiveStatus = "PAID";
      } else if (amountPaid.greaterThan(0) && outstanding.greaterThan(0)) {
        effectiveStatus = "PARTIALLY_PAID";
      } else if (
        invoice.dueDate &&
        invoice.dueDate < now &&
        outstanding.greaterThan(0) &&
        !["DRAFT", "VOID", "CREDITED", "CANCELLED"].includes(invoice.status)
      ) {
        effectiveStatus = "OVERDUE";
      }

      return {
        ...invoice,
        status: effectiveStatus,
        amountPaid,
        creditedAmount,
        outstanding,
      };
    });

    res.setHeader("Cache-Control", "no-store");
    res.json({
      invoices: customerInvoices,
    });
  } catch (error) {
    console.error("Fetch invoices error:", error);

    res.status(500).json({
      error: "Failed to fetch invoices.",
    });
  }
});

router.get("/:id", async (req, res) => {
  const access=requireAdmin(req);if(!access.authorised)return res.status(access.status).json({error:access.error});
  try {
    const booking = await prisma.booking.findUnique({
      where: {
        id: req.params.id,
      },
      include: {
        quote: true,
        user: true,
        vehicle: true,
        driver: true,
        payments: true,
        invoices: { where: { status: { not: "DRAFT" }, archivedCustomerId: null, OR: [{billingAccountType:"TRADE"},{userId:null},{user:{is:{accountType:{not:"BUSINESS"}}}},{status:"PAID"}] } },
        pod: true,
        reservation: true,
        trackingEvents: {
          orderBy: {
            createdAt: "asc",
          },
        },
      },
    });

    if (!booking || booking.archivedCustomerId) {
      return res.status(404).json({
        error: "Booking not found",
      });
    }

    res.json(booking);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to fetch booking",
    });
  }
});

router.post("/expire-reservations", async (req, res) => {
  const access=requireAdmin(req);if(!access.authorised)return res.status(access.status).json({error:access.error});
  try {
    const now = new Date();

    const expiredReservations = await prisma.vehicleReservation.updateMany({
      where: {
        status: ReservationStatus.ACTIVE,
        expiresAt: {
          lte: now,
        },
      },
      data: {
        status: ReservationStatus.EXPIRED,
      },
    });

    const expiredBookings = await prisma.booking.updateMany({
      where: {
        status: BookingStatus.PENDING_PAYMENT,
        reservation: {
          status: ReservationStatus.EXPIRED,
        },
      },
      data: {
        status: BookingStatus.EXPIRED,
      },
    });

    await prisma.quote.updateMany({
      where: {
        status: "payment_pending",
        expiresAt: {
          lte: now,
        },
      },
      data: {
        status: "expired",
      },
    });

    res.json({
      success: true,
      expiredReservations: expiredReservations.count,
      expiredBookings: expiredBookings.count,
    });
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to expire reservations",
    });
  }
});

router.post("/from-quote/:quoteId", async (req, res) => {
  try {
    const quote = await prisma.quote.findUnique({
      where: {
        id: req.params.quoteId,
      },
      include: {
        booking: true,
        user: {
          select: {
            accountStatus: true,
          },
        },
      },
    });

    if (!quote || quote.archivedCustomerId) {
      return res.status(404).json({
        error: "Quote not found",
      });
    }
    if (!quote.booking && quote.userId && await prisma.commercialTariffAssignment.findUnique({ where: { customerId: quote.userId } })) {
      return res.status(403).json({ error: "New commercial bookings must be allocated as shifts." });
    }
    if(!quote.booking)assertFutureCollection(quote.collectionDate,quote.collectionWindow);

    if (quote.user && quote.user.accountStatus !== "ACTIVE") {
      return res.status(403).json({
        error:
          "This customer account is not active. New bookings cannot be created.",
      });
    }

    if (quote.booking) {
      return res.status(409).json({
        error: "Booking already exists for this quote",
      });
    }

    if (!quote.totalPrice) {
      return res.status(400).json({
        error: "Quote has no total price",
      });
    }

    if (!quote.collectionWindow || quote.collectionWindow === "ASAP") {
      return res.status(400).json({
        error: "A fixed collection window is required before booking",
      });
    }

    const { reservedFrom, reservedUntil } = getReservationWindow(
      quote.collectionDate,
      quote.collectionWindow,
    );

    const vehicleAvailableAt = reservedUntil;

    const availableVehicle = await findFleetVehicle(prisma, { vehicleType: quote.vehicleSize, reservedFrom, reservedUntil });

    if (!availableVehicle) {
      return res.status(409).json({
        error: "No vehicle available for this collection window",
      });
    }

    const expiresAt = new Date();

    expiresAt.setMinutes(
      expiresAt.getMinutes() + PAYMENT_RESERVATION_MINUTES,
    );

    const booking = await prisma.booking.create({
      data: {
        reference: await generateBookingReference(),
        status: BookingStatus.PENDING_PAYMENT,
        quoteId: quote.id,
        userId: quote.userId,
        vehicleId: null,
        vehicleType: quote.vehicleSize,
        collectionDate: quote.collectionDate,
        collectionWindow: quote.collectionWindow,
        collectionAddress: quote.collectionAddress,
        deliveryAddress: quote.deliveryAddress,
        extraDrops:
          quote.extraDrops === null ? Prisma.JsonNull : quote.extraDrops,
        estimatedStartTime: reservedFrom,
        estimatedEndTime: reservedUntil,
        vehicleAvailableAt,
        totalPrice: quote.totalPrice,
        reservation: {
          create: {
            vehicleId: availableVehicle.id,
            quoteId: quote.id,
            status: ReservationStatus.ACTIVE,
            reservedFrom,
            reservedUntil,
            expiresAt,
          },
        },
        trackingEvents: {
          create: {
            status: BookingStatus.PENDING_PAYMENT,
            title: "Booking Created",
            description:
              "Your booking has been created and is pending payment.",
          },
        },
      },
      include: {
        quote: true,
        vehicle: true,
        user: true,
        reservation: true,
        trackingEvents: true,
      },
    });

    await prisma.quote.update({
      where: {
        id: quote.id,
      },
      data: {
        status: "payment_pending",
        expiresAt,
      },
    });

    res.status(201).json(booking);
  } catch (error) {
    if(error instanceof Error && error.name==="CollectionScheduleError")return res.status(400).json({error:error.message});
    console.error(error);

    res.status(500).json({
      error: "Failed to create booking from quote",
    });
  }
});

router.post("/:id/confirm-payment", async (req, res) => {
  const access=requireAdmin(req);if(!access.authorised)return res.status(access.status).json({error:access.error});
  try {
    const booking = await prisma.booking.findUnique({
      where: {
        id: req.params.id,
      },
      include: {
        quote: true,
        reservation: true,
      },
    });

    if (!booking) {
      return res.status(404).json({
        error: "Booking not found",
      });
    }

    if (!booking.reservation) {
      return res.status(400).json({
        error: "Booking has no reservation",
      });
    }

    const updatedBooking = await prisma.booking.update({
      where: {
        id: booking.id,
      },
      data: {
        status: BookingStatus.CONFIRMED,
        reservation: {
          update: {
            status: ReservationStatus.CONFIRMED,
            expiresAt: null,
          },
        },
        quote: booking.quote
          ? {
              update: {
                status: "paid",
              },
            }
          : undefined,
        trackingEvents: {
          create: {
            status: BookingStatus.CONFIRMED,
            title: "Payment Confirmed",
            description:
              "Your payment has been received and your booking is confirmed.",
          },
        },
      },
      include: {
        quote: true,
        vehicle: true,
        user: true,
        reservation: true,
        trackingEvents: {
          orderBy: {
            createdAt: "asc",
          },
        },
      },
    });

    await autoSaveRouteFromConfirmedBooking(updatedBooking.id);

    const finalBooking = await prisma.booking.findUnique({
      where: {
        id: updatedBooking.id,
      },
      include: {
        quote: true,
        vehicle: true,
        user: true,
        driver: true,
        reservation: true,
        trackingEvents: {
          orderBy: {
            createdAt: "asc",
          },
        },
      },
    });

    res.json(finalBooking || updatedBooking);
  } catch (error) {
    console.error(error);

    res.status(500).json({
      error: "Failed to confirm booking payment",
    });
  }
});

router.patch("/:id/status", async (req, res) => {
  const admin = requireAdmin(req); if (!admin.authorised) return res.status(admin.status).json({ error: admin.error });
  if (!["COMPLETED", "CANCELLED"].includes(req.body.status)) return res.status(400).json({ error: "Use the planning controls for non-final job statuses." });
  try { res.json(await reviewJob(getString(req.params.id), req.body.status === "COMPLETED" ? "COMPLETE" : "CANCEL", getString(req.body.reason))); }
  catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "Unable to update job." }); }
});

export default router;
