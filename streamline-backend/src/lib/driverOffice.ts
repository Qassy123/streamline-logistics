import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { DriverPortalError, reconcileDriverActivity } from "./driverPortal";
import { getReservationWindow } from "./reservationWindow";
import { fleetMutation } from "./fleetOperations";

const short = z.string().trim().max(200).default("");
const day = z.string().refine(v => !v || /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v, "Choose a valid date.").default("");
export const licenceGroups = ["B", "C1", "C", "CE"] as const;
export const documentSlots = ["licenceFront", "licenceBack", "dqcFront", "dqcBack", "tachoFront", "tachoBack", "passportPicture", "passportCover", "proofAddress", "proofNI"] as const;
export const officeProfileSchema = z.object({
  title: short, firstName: z.string().trim().min(1).max(100), middleName: short, lastName: z.string().trim().min(1).max(100),
  dateOfBirth: day, licenceNumber: short, licenceIssueNumber: short, addressLine1: short, addressLine2: short,
  addressLine3: short, postcode: short, nationalInsuranceNumber: short,
  phone: short, email: z.string().trim().email().max(254), nextOfKin: short, relationship: short, nextOfKinPhone: short,
  licenceGroups: z.array(z.enum(licenceGroups)).min(1).max(4), licenceValidFrom: day, licenceExpiry: day,
  dqcValidFrom: day, dqcExpiry: day, dqcNumber: short, tachoValidFrom: day, tachoExpiry: day, tachoNumber: short,
  employmentStatus: z.enum(["ACTIVE", "SUSPENDED", "LEFT"]).default("ACTIVE"),
  documents: z.partialRecord(z.enum(documentSlots), z.string().max(100)).default({}),
}).superRefine((p, ctx) => {
  for (const [start, end] of [[p.licenceValidFrom, p.licenceExpiry], [p.dqcValidFrom, p.dqcExpiry], [p.tachoValidFrom, p.tachoExpiry]]) {
    if (start && end && start > end) ctx.addIssue({ code: "custom", message: "A document expiry must follow its valid-from date." });
  }
});
export { jsonValue, profileGroups, licensedFor } from "./driverOfficeRules";
export const commercialWhere: Prisma.BookingWhereInput = { OR: [{ commercialAllocation: { not: Prisma.DbNull } }, { commercialContractShift: { isNot: null } }] };
export const businessWhere: Prisma.BookingWhereInput = {
  AND: [{ commercialAllocation: { equals: Prisma.DbNull } }, { commercialContractShift: { is: null } },
    { OR: [{ billingAccountType: { in: ["BUSINESS", "TRADE"] } }, { billingAccountType: null, user: { accountType: { in: ["BUSINESS", "TRADE"] } } }] }],
};
export function businessDueAt(booking: { collectionDate: Date; collectionWindow: string; estimatedStartTime: Date | null }) {
  const start = booking.estimatedStartTime || getReservationWindow(booking.collectionDate, booking.collectionWindow, 6).reservedFrom;
  return new Date(+start + 6 * 3600000);
}
export async function completeOfficeBooking(tx: Prisma.TransactionClient, id: string, actor: string) {
  await fleetMutation(tx, { label: actor }, "December booking completion review");
  await tx.$queryRaw`SELECT id FROM "Booking" WHERE id = ${id} FOR UPDATE`;
  const b = await tx.booking.findUniqueOrThrow({ where: { id }, include: { user: { select: { accountType: true } }, payments: true, commercialContractShift: { select: { id: true } } } });
  if (b.status === "COMPLETED") return b;
  if (["CANCELLED", "EXPIRED", "PENDING_PAYMENT"].includes(b.status)) throw new DriverPortalError(409, "This booking cannot be completed from this queue.");
  if (b.user?.accountType === "BUSINESS" && b.billingAccountType !== "TRADE" && !b.commercialAllocation && !b.commercialContractShift) {
    const paid = b.payments.filter(p => p.status === "PAID").reduce((sum, p) => sum.add(p.amount), new Prisma.Decimal(0));
    if (paid.lessThan(b.totalPrice)) throw new DriverPortalError(409, "Confirm the Business booking payment before completion.");
  }
  const now = new Date();
  const saved = await tx.booking.update({ where: { id }, data: { status: "COMPLETED", officeCompletedAt: now, trackingEndedAt: b.trackingEndedAt || now, vehicleAvailableAt: now } });
  await tx.vehicleReservation.updateMany({ where: { bookingId: id }, data: { status: "CANCELLED", expiresAt: null } });
  await tx.bookingTrackingEvent.create({ data: { bookingId: id, status: "COMPLETED", title: "Booking completed", description: "Completion recorded by the office.", userVisible: true } });
  await tx.auditLog.create({ data: { action: "OFFICE_BOOKING_COMPLETED", entityType: "Booking", entityId: id, reason: actor } });
  if (b.driverId) await reconcileDriverActivity(tx, b.driverId);
  if (b.vehicleId && !await tx.booking.count({ where: { vehicleId: b.vehicleId, id: { not: id }, status: { in: ["ASSIGNED", "IN_PROGRESS"] } } })) {
    await tx.vehicle.updateMany({ where: { id: b.vehicleId, active: true, status: { in: ["BOOKED", "OUT_ON_JOB"] } }, data: { status: "AVAILABLE" } });
  }
  return saved;
}
let sweepRunning = false;
export async function processOfficeCompletions() {
  if (sweepRunning) return;
  sweepRunning = true;
  try {
    // Never auto-complete undelivered goods: the six-hour release is only for driver-reported finished jobs.
    const rows = await prisma.booking.findMany({ where: { AND: [businessWhere], status: "IN_PROGRESS", driverCompletionReportedAt: { not: null } }, take: 500 });
    for (const row of rows) if (businessDueAt(row) <= new Date()) await prisma.$transaction(tx => completeOfficeBooking(tx, row.id, "Automatic six-hour collection window"));
  } finally { sweepRunning = false; }
}

export const payRateSchema = z.object({ name: z.string().trim().min(1).max(100), category: short,
  dayHourly: z.number().min(0).max(10000), nightHourly: z.number().min(0).max(10000),
  niPercent: z.number().min(0).max(100), lowerTaxPercent: z.number().min(0).max(100), higherTaxPercent: z.number().min(0).max(100),
  pensionPercent: z.number().min(0).max(100), taxCode: short });
export const timeRowSchema = z.object({ day: day.refine(Boolean), start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal("")), finish: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).or(z.literal("")), breakMinutes: z.number().int().min(0).max(1440).default(0) });
export function timeTotals(rows: z.infer<typeof timeRowSchema>[], dayRate: number, nightRate: number) {
  let dayMinutes = 0, nightMinutes = 0;
  for (const row of rows) {
    if (!row.start && !row.finish) continue;
    if (!row.start || !row.finish) throw new DriverPortalError(400, "Enter both start and finish, or leave both blank for a day off.");
    const mins = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
    const start = mins(row.start); let end = mins(row.finish); if (end < start) end += 1440;
    if (end === start) throw new DriverPortalError(400, "Start and finish cannot be identical. Split a 24-hour entry.");
    if (row.breakMinutes >= end - start) throw new DriverPortalError(400, "Break time must be shorter than the shift.");
    let night = 0;
    for (let m = start; m < end; m++) if (m % 1440 < 360 || m % 1440 >= 1320) night++;
    // Unpaid breaks are proportionally apportioned because these notes provide a duration, not break clock times.
    const paid = (end - start - row.breakMinutes) / (end - start);
    nightMinutes += night * paid; dayMinutes += (end - start - night) * paid;
  }
  return { dayMinutes, nightMinutes, totalHours: (dayMinutes + nightMinutes) / 60,
    gross: Math.round((dayMinutes * dayRate + nightMinutes * nightRate) / 60 * 100) / 100 };
}
