import { routeFormTemplatePdf } from "../lib/routeFormTemplate";
import { loadUnfinishedShifts } from "../lib/unfinishedDriverShifts";
import { deliveryProofGroups } from "../lib/deliveryProof";
import { driverExpiryAlerts } from "../lib/driverOfficeRules";
import express from "express";
import bcrypt from "bcryptjs";
import multer from "multer";
import { v2 as cloudinary } from "cloudinary";
import { Prisma, type AdminUser } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { requireStaff, payrollRoles } from "../lib/adminAccess";
import { DriverPortalError, text, ukDateKey } from "../lib/driverPortal";
import { attendanceAction } from "../lib/driverAttendance";
import { fleetTransaction, staffActor, fleetAudit } from "../lib/fleetOperations";
import { readFleetAvailability } from "../lib/fleetAvailability";
import { getReservationWindow } from "../lib/reservationWindow";
import { businessWhere, commercialWhere, completeOfficeBooking, documentSlots, jsonValue, licensedFor, officeProfileSchema, payRateSchema, processOfficeCompletions, profileGroups, timeRowSchema, timeTotals } from "../lib/driverOffice";
import { pdfResult, sheetPdf, sheetTime } from "../lib/operationalSheets";
import { driverSmsReady } from "../lib/driverAssignmentSms";
import { combineOfficeTemplate } from "../lib/driverOfficePdf";
import { officeTracking, OfficeTrackingError } from "../lib/driverOfficeTracking";

const router = express.Router();
type Handler = (req: express.Request, res: express.Response, admin: AdminUser) => Promise<unknown>;
const route = (handler: Handler, payroll = false): express.RequestHandler => async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try { await handler(req, res, await requireStaff(req, payroll ? payrollRoles : ["SUPER_ADMIN", "OFFICE_MANAGER", "DISPATCHER"])); }
  catch (error) {
    const status = error instanceof DriverPortalError || error instanceof OfficeTrackingError ? error.status : error instanceof z.ZodError ? 400 : error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code) ? 409 : 500;
    if (status === 500) console.error("Driver office operation failed", error);
    res.status(status).json({ error: error instanceof DriverPortalError || error instanceof OfficeTrackingError ? error.message : error instanceof z.ZodError ? error.issues.map(i => i.message).join(" ") : status === 409 ? "This record changed or is already in use. Refresh before retrying." : "Unable to confirm this update. Refresh before retrying." });
  }
};
const id = (v: unknown) => text(v, 100);
const recordKey = (kind: string, owner: string) => `${kind}:${owner}`;
const isCommercial = (b: { commercialAllocation: unknown; commercialContractShift?: unknown }) => !!b.commercialAllocation || !!b.commercialContractShift;
router.get("/tracking/:id", route(async (req, res) => { res.json(await officeTracking(id(req.params.id))); }));

router.get("/expiry-alerts", route(async (_req, res) => {
  const drivers = await prisma.driver.findMany({ where: { active: true, removedFromListAt: null }, select: { id: true, name: true, active: true, officeProfile: true, licenceExpiryDate: true } });
  const now = new Date();
  res.json({ alerts: drivers.flatMap(driver => driverExpiryAlerts(driver, now).map(alert => ({ driverId: driver.id, name: driver.name, ...alert }))) });
}));

router.get("/sms-status", route(async (_req, res) => {
  const rows = await prisma.driverOfficeRecord.findMany({ where: { kind: "ASSIGNMENT_SMS" }, orderBy: { createdAt: "desc" }, take: 20 });
  const bookings = await prisma.booking.findMany({ where: { id: { in: rows.flatMap(r => r.bookingId ? [r.bookingId] : []) } }, select: { id: true, reference: true } });
  res.json({ configured: driverSmsReady(), rows: rows.map(r => ({ id: r.id, status: (r.payload as { status: string }).status, reference: bookings.find(b => b.id === r.bookingId)?.reference || "Booking" })) });
}));

router.get("/profiles", route(async (req, res) => {
  const q = text(req.query.q, 100);
  const drivers = await prisma.driver.findMany({ where: { removedFromListAt: null, ...(q ? { name: { contains: q, mode: "insensitive" } } : {}) },
    include: { vehicle: true }, orderBy: { name: "asc" }, take: 500 });
  const unfinished = await loadUnfinishedShifts(prisma, drivers.map(d => d.id));
  res.json({ drivers: drivers.map(({ password, sessionToken, ...driver }) => ({ ...driver, unfinishedShifts: unfinished[driver.id] || [], expiryAlerts: driverExpiryAlerts(driver), groups: profileGroups(driver.officeProfile, driver.licenceType || "") })) });
}));

router.post("/profiles", route(async (req, res, admin) => {
  const profile = officeProfileSchema.parse(req.body.profile);
  const driverId = id(req.body.id), username = text(req.body.username, 100);
  if (req.body.password && (typeof req.body.password !== "string" || req.body.password.length < 8 || Buffer.byteLength(req.body.password) > 72)) throw new DriverPortalError(400, "Use a password of 8 to 72 bytes.");
  if (!driverId && (!username || typeof req.body.password !== "string" || req.body.password.length < 8 || Buffer.byteLength(req.body.password) > 72)) throw new DriverPortalError(400, "Enter a login username and a password of 8 to 72 bytes.");
  const hash = !driverId ? await bcrypt.hash(req.body.password, 12) : req.body.password ? await bcrypt.hash(z.string().min(8).max(72).parse(req.body.password), 12) : undefined;
  const driver = await fleetTransaction(staffActor(admin), "Save December driver profile", async tx => {
    const existing = driverId ? await tx.driver.findUnique({ where: { id: driverId } }) : null;
    if (driverId && !existing) throw new DriverPortalError(404, "Driver not found.");
    const documents = Object.values(profile.documents).filter(Boolean);
    const stored = await tx.driverOfficeRecord.findMany({ where: { id: { in: documents }, kind: "DOCUMENT" } });
    if (stored.length !== new Set(documents).size || stored.some(r => r.driverId ? r.driverId !== driverId : r.createdBy !== admin.id)) throw new DriverPortalError(400, "Use documents uploaded for this driver.");
    if (Object.entries(profile.documents).some(([slot, fileId]) => fileId && (stored.find(r => r.id === fileId)?.payload as { slot?: string })?.slot !== slot)) throw new DriverPortalError(400, "Use each image in its matching document slot.");
    const active = profile.employmentStatus === "ACTIVE";
    if (!active && driverId && await tx.booking.count({ where: { driverId, status: { in: ["ASSIGNED", "IN_PROGRESS"] } } })) throw new DriverPortalError(409, "Reassign or complete this driver's jobs before suspending or ending employment.");
    if (!active && driverId && await tx.vehicleHandover.count({ where: { driverId, returnedAt: null } })) throw new DriverPortalError(409, "Record the driver's vehicle return before changing employment status.");
    const data = { name: [profile.firstName, profile.middleName, profile.lastName].filter(Boolean).join(" "), email: profile.email.toLowerCase(), phone: profile.phone || null,
      licenceNumber: profile.licenceNumber || null, licenceType: profile.licenceGroups.join(","), licenceExpiryDate: profile.licenceExpiry ? new Date(profile.licenceExpiry) : null,
      address: [profile.addressLine1, profile.addressLine2, profile.addressLine3, profile.postcode].filter(Boolean).join(", "),
      emergencyContact: [profile.nextOfKin, profile.relationship, profile.nextOfKinPhone].filter(Boolean).join(" - "), officeProfile: jsonValue(profile),
      active, status: active ? "ACTIVE" as const : profile.employmentStatus === "SUSPENDED" ? "SUSPENDED" as const : "INACTIVE" as const,
      ...(!active ? { portalOnDuty: false, availability: "OFFLINE", vehicleId: null, sessionToken: null } : {}), ...(hash ? { password: hash, mustChangePassword: true } : {}) };
    const saved = existing ? await tx.driver.update({ where: { id: existing.id }, data }) : await tx.driver.create({ data: { ...data, username, password: hash!, availability: "OFFLINE", portalOnDuty: false } });
    await tx.driverOfficeRecord.updateMany({ where: { id: { in: documents }, driverId: null, createdBy: admin.id }, data: { driverId: saved.id } });
    if (!active || hash && driverId) await tx.driverPortalSession.updateMany({ where: { driverId: saved.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!active) {
      await tx.driverDutyRecord.updateMany({ where: { driverId: saved.id, endsAt: null }, data: { endsAt: new Date() } });
      const shift = await tx.driverShift.findFirst({ where: { driverId: saved.id, endedAt: null } });
      if (shift) { await tx.driverShiftActivity.updateMany({ where: { shiftId: shift.id, endedAt: null }, data: { endedAt: new Date() } }); await tx.driverShift.update({ where: { id: shift.id }, data: { endedAt: new Date() } }); }
    }
    await fleetAudit(tx, staffActor(admin), "DRIVER_PROFILE_SAVED", saved.id, "December driver profile", { status: saved.status });
    return { id: saved.id, name: saved.name };
  });
  res.json({ driver });
}));

router.delete("/profiles/:id", route(async (req, res, admin) => {
  const driverId = id(req.params.id);
  await fleetTransaction(staffActor(admin), "Remove driver profile from active lists", async tx => {
    if (await tx.booking.count({ where: { driverId, status: { in: ["CONFIRMED", "ASSIGNED", "IN_PROGRESS"] } } })) throw new DriverPortalError(409, "Reassign this driver's open bookings first.");
    if (await tx.vehicleHandover.count({ where: { driverId, returnedAt: null } })) throw new DriverPortalError(409, "Record the vehicle return first.");
    await tx.driver.update({ where: { id: driverId }, data: { removedFromListAt: new Date(), active: false, status: "INACTIVE", portalOnDuty: false, availability: "OFFLINE", vehicleId: null, sessionToken: null } });
    await tx.driverPortalSession.updateMany({ where: { driverId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.driverDutyRecord.updateMany({ where: { driverId, endsAt: null }, data: { endsAt: new Date() } });
    await fleetAudit(tx, staffActor(admin), "DRIVER_PROFILE_REMOVED", driverId, "Removed from lists; operational history retained", {});
  });
  res.json({ success: true });
}));

router.post("/duty/:id", route(async (req, res, admin) => {
  const driverId = id(req.params.id);
  if (typeof req.body.onDuty !== "boolean") throw new DriverPortalError(400, "Choose on shift or off shift.");
  const onDuty = req.body.onDuty;
  const result = await fleetTransaction(staffActor(admin), "Office shift status", async tx => {
    const driver = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    if (!driver.active || driver.removedFromListAt) throw new DriverPortalError(409, "This driver is not active.");
    if (!onDuty && await tx.booking.count({ where: { driverId, status: { in: ["ASSIGNED", "IN_PROGRESS"] } } })) throw new DriverPortalError(409, "Complete or reassign this driver's live jobs before going off shift.");
    if (!onDuty && await tx.vehicleHandover.count({ where: { driverId, returnedAt: null } })) throw new DriverPortalError(409, "Record the vehicle return before ending the shift.");
    const open = await tx.driverShift.findFirst({ where: { driverId, endedAt: null } }); const now = new Date();
    if (onDuty && !open) await tx.driverShift.create({ data: { driverId, startedAt: now, source: "ADMIN", vehicleAtStartId: driver.vehicleId, activities: { create: { kind: "WORK", startedAt: now } } } });
    if (!onDuty && open) { await tx.driverShiftActivity.updateMany({ where: { shiftId: open.id, endedAt: null }, data: { endedAt: now } }); await tx.driverShift.update({ where: { id: open.id }, data: { endedAt: now } }); }
    if (onDuty && !await tx.driverDutyRecord.count({ where: { driverId, kind: "SHIFT", endsAt: null } })) await tx.driverDutyRecord.create({ data: { driverId, driverName: driver.name, kind: "SHIFT", startsAt: now, createdBy: admin.id } });
    if (!onDuty) await tx.driverDutyRecord.updateMany({ where: { driverId, endsAt: null }, data: { endsAt: now } });
    await tx.driver.update({ where: { id: driverId }, data: { portalOnDuty: onDuty, availability: onDuty ? "AVAILABLE" : "OFFLINE", ...(!onDuty ? { vehicleId: null } : {}) } });
    if (!onDuty && driver.vehicleId) await tx.vehicle.updateMany({ where: { id: driver.vehicleId, active: true, status: { in: ["BOOKED", "OUT_ON_JOB"] } }, data: { status: "AVAILABLE" } });
    await fleetAudit(tx, staffActor(admin), onDuty ? "DRIVER_ON_SHIFT" : "DRIVER_OFF_SHIFT", driverId, "Office shift status", {});
    return { success: true };
  }); res.json(result);
}));

router.get("/vehicles/:driverId", route(async (req, res) => {
  const driver = await prisma.driver.findUniqueOrThrow({ where: { id: id(req.params.driverId) } });
  if (!driver.active || !driver.portalOnDuty) throw new DriverPortalError(409, "Mark the driver on shift first.");
  const now = new Date();
  const all = await prisma.vehicle.findMany({ where: { active: true }, orderBy: { vehicleType: "asc" } });
  const available = [];
  for (const v of all.filter(v => licensedFor(profileGroups(driver.officeProfile, driver.licenceType || ""), v.vehicleType))) {
    const [assigned, held, rows] = await Promise.all([
      prisma.driver.count({ where: { vehicleId: v.id, active: true, id: { not: driver.id } } }),
      prisma.vehicleHandover.count({ where: { vehicleId: v.id, returnedAt: null, driverId: { not: driver.id } } }),
      readFleetAvailability(prisma, { startsAt: now, endsAt: new Date(+now + 60000), vehicleId: v.id, purpose: "CURRENT" }),
    ]);
    if (!assigned && !held && rows[0]?.available) available.push(v);
  }
  res.json({ vehicles: available });
}));

router.post("/vehicles/:driverId", route(async (req, res, admin) => {
  const driverId = id(req.params.driverId), vehicleId = id(req.body.vehicleId);
  await fleetTransaction(staffActor(admin), "Driver-list vehicle assignment", async tx => {
    const driver = await tx.driver.findUniqueOrThrow({ where: { id: driverId } });
    const v = await tx.vehicle.findUniqueOrThrow({ where: { id: vehicleId } });
    if (!driver.active || !driver.portalOnDuty || !licensedFor(profileGroups(driver.officeProfile, driver.licenceType || ""), v.vehicleType)) throw new DriverPortalError(409, "Choose an on-shift driver licensed for this category.");
    if (await tx.booking.count({ where: { driverId, status: { in: ["ASSIGNED", "IN_PROGRESS"] } } })) throw new DriverPortalError(409, "Resolve the driver's assigned work before changing vehicles.");
    if (await tx.driver.count({ where: { vehicleId, active: true, id: { not: driverId } } }) || await tx.vehicleHandover.count({ where: { returnedAt: null, OR: [{ driverId, vehicleId: { not: vehicleId } }, { vehicleId, driverId: { not: driverId } }] } })) throw new DriverPortalError(409, "Record the existing vehicle return before reassigning.");
    const now = new Date(); const rows = await readFleetAvailability(tx, { startsAt: now, endsAt: new Date(+now + 60000), vehicleId, purpose: "CURRENT" });
    if (!rows[0]?.available) throw new DriverPortalError(409, rows[0]?.reasons.join("; ") || "Vehicle unavailable.");
    await tx.driverDutyRecord.updateMany({ where: { driverId, kind: "VEHICLE", endsAt: null }, data: { endsAt: now } });
    await tx.driverDutyRecord.create({ data: { driverId, driverName: driver.name, vehicleId, registration: v.registration, kind: "VEHICLE", startsAt: now, createdBy: admin.id } });
    await tx.driver.update({ where: { id: driverId }, data: { vehicleId } });
    await fleetAudit(tx, staffActor(admin), "DRIVER_VEHICLE_ASSIGNED", driverId, "Driver-list assignment", { vehicleId });
  }); res.json({ success: true });
}));

const queueSections = ["business-allocate", "business-transit", "business-completed", "commercial-allocate", "commercial-progress", "commercial-completed"];
const completedCheckKind = "COMPLETED_QUEUE_CHECKED";
async function checkedCompletedIds(bookingIds?: string[]) {
  const records = await prisma.driverOfficeRecord.findMany({
    where: { kind: completedCheckKind, bookingId: bookingIds ? { in: bookingIds } : { not: null } },
    select: { bookingId: true },
  });
  return records.flatMap(record => record.bookingId ? [record.bookingId] : []);
}
function queueWhere(section: string): Prisma.BookingWhereInput {
  const completed = section.endsWith("completed");
  return { AND: [section.startsWith("commercial") ? commercialWhere : businessWhere],
    status: completed ? "COMPLETED" : { in: ["CONFIRMED", "ASSIGNED", "IN_PROGRESS"] },
    ...(!completed ? { driverId: section.endsWith("allocate") ? null : { not: null } } : {}) };
}
router.get("/queue-counts", route(async (_req, res) => {
  await processOfficeCompletions();
  const checkedIds = await checkedCompletedIds();
  const counts = await Promise.all(queueSections.map(async section => [section, await prisma.booking.count({ where: {
    ...queueWhere(section), ...(section.endsWith("completed") ? { id: { notIn: checkedIds } } : {}),
  } })] as const));
  res.json({ counts: Object.fromEntries(counts) });
}));

router.post("/completed/:id/check", route(async (req, res, admin) => {
  const bookingId = id(req.params.id);
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, status: "COMPLETED", OR: [businessWhere, commercialWhere] }, select: { id: true } });
  if (!booking) throw new DriverPortalError(404, "Completed booking not found.");
  await prisma.driverOfficeRecord.upsert({
    where: { recordKey: recordKey(completedCheckKind, bookingId) },
    create: { kind: completedCheckKind, recordKey: recordKey(completedCheckKind, bookingId), bookingId,
      createdBy: admin.id, payload: { checkedAt: new Date().toISOString(), checkedBy: admin.name } },
    update: {},
  });
  res.json({ success: true });
}));

router.get("/queues", route(async (req, res) => {
  await processOfficeCompletions();
  const section = text(req.query.section), completed = section.endsWith("completed");
  if (!queueSections.includes(section)) throw new DriverPortalError(400, "Choose a booking queue.");
  const q = text(req.query.q, 100), page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
  const where: Prisma.BookingWhereInput = { ...queueWhere(section), ...(id(req.query.customerId) ? { userId: id(req.query.customerId) } : {}),
    ...(q ? { OR: [{ reference: { contains: q, mode: "insensitive" } }, { customerReference: { contains: q, mode: "insensitive" } }, { user: { companyName: { contains: q, mode: "insensitive" } } }, { user: { name: { contains: q, mode: "insensitive" } } }, { driver: { name: { contains: q, mode: "insensitive" } } }, { vehicle: { registration: { contains: q, mode: "insensitive" } } }] } : {}) };
  const [bookings, total] = await Promise.all([prisma.booking.findMany({ where, include: { user: { select: { companyName: true, name: true } }, quote: { select: { companyName: true, customerName: true, vehicleSize: true } }, vehicle: true, driver: { select: { name: true } }, commercialContractShift: true },
    orderBy: completed ? [{ officeCompletedAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }] : [{ collectionDate: "asc" }, { estimatedStartTime: "asc" }], take: 50, skip: (page - 1) * 50 }), prisma.booking.count({ where })]);
  const checkedIds = new Set(completed ? await checkedCompletedIds(bookings.map(booking => booking.id)) : []);
  res.json({ bookings: bookings.map(booking => ({ ...booking, completionChecked: checkedIds.has(booking.id) })), total, page, pages: Math.max(1, Math.ceil(total / 50)) });
}));

router.get("/candidates/:id", route(async (req, res) => {
  const b = await prisma.booking.findUniqueOrThrow({ where: { id: id(req.params.id) }, include: { quote: true, commercialContractShift: true } });
  const category = b.vehicleType || b.quote?.vehicleSize;
  const drivers = await prisma.driver.findMany({ where: { active: true, status: "ACTIVE", removedFromListAt: null, portalOnDuty: true, vehicleId: { not: null } }, include: { vehicle: true }, orderBy: { name: "asc" } });
  const startsAt = b.estimatedStartTime || getReservationWindow(b.collectionDate, b.collectionWindow, 6).reservedFrom;
  const endsAt = b.estimatedEndTime || new Date(+startsAt + 6 * 3600000);
  const capacityUntil = b.commercialAllocation ? new Date(+endsAt + 3 * 3600000) : endsAt;
  const candidates = [];
  for (const d of drivers) {
    const v = d.vehicle;
    if (!v || (!isCommercial(b) && category && v.vehicleType !== category) || !licensedFor(profileGroups(d.officeProfile, d.licenceType || ""), v.vehicleType)) continue;
    const rows = await readFleetAvailability(prisma, { startsAt, endsAt: capacityUntil, vehicleId: v.id, bookingId: b.id, quoteId: b.quoteId || undefined, driverId: d.id, purpose: "BOOKING" });
    if (rows[0]?.available) {
      const review = await prisma.driverOfficeRecord.findUnique({ where: { recordKey: `HOURS_REVIEW:${d.id}:${ukDateKey(startsAt)}` }, select: { id: true } });
      candidates.push({ driverId: d.id, driverName: d.name, vehicleId: v.id, registration: v.registration, category: v.vehicleType, hoursStatus: "Automatic system hours check" });
    }
  }
  res.json({ candidates, requiredCategory: category, startsAt, endsAt });
}));

router.post("/complete/:id", route(async (req, res, admin) => {
  const bookingId = id(req.params.id);
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, AND: [businessWhere] } });
  if (!booking) throw new DriverPortalError(404, "Business/trade booking not found.");
  if (!booking.driverCompletionReportedAt) throw new DriverPortalError(409, "The driver must complete the drops and report Job completed first.");
  res.json({ booking: await prisma.$transaction(tx => completeOfficeBooking(tx, bookingId, admin.name)) });
}));

router.get("/proof-accounts", route(async (_req, res) => {
  const accounts = await prisma.user.findMany({
    select: { id: true, accountNumber: true, companyName: true, name: true },
    orderBy: [{ companyName: { sort: "asc", nulls: "last" } }, { name: "asc" }, { id: "asc" }],
  });
  res.json({ accounts });
}));

router.get("/proof", route(async (req, res) => {
  const q = text(req.query.q, 100), page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
  const where: Prisma.BookingWhereInput = { ...(id(req.query.customerId) ? { userId: id(req.query.customerId) } : {}), status: { in: ["IN_PROGRESS", "COMPLETED"] }, AND: [{ OR: [{ driverStops: { some: { evidence: { isNot: null } } } }, { pod: { isNot: null } }] }],
    ...(q ? { OR: [{ reference: { contains: q, mode: "insensitive" } }, { user: { companyName: { contains: q, mode: "insensitive" } } }, { user: { name: { contains: q, mode: "insensitive" } } }] } : {}) };
  const [bookings, total] = await Promise.all([prisma.booking.findMany({ where, orderBy: { updatedAt: "desc" }, take: 50, skip: (page - 1) * 50, select: { id: true, reference: true, status: true, user: { select: { name: true, companyName: true } } } }), prisma.booking.count({ where })]);
  res.json({ bookings, pages: Math.max(1, Math.ceil(total / 50)) });
}));

router.get("/evidence/:id", route(async (req, res) => {
  const booking = await prisma.booking.findUniqueOrThrow({ where: { id: id(req.params.id) }, select: { id: true, reference: true, pod: true, driverStops: { orderBy: { sequence: "asc" }, include: { evidence: true } } } });
  // Use the existing evidence-link signer via the response middleware.
  res.json({ booking: { ...booking, proofGroups: deliveryProofGroups(booking.driverStops) } });
}));
router.post("/complete-contract/:id", route(async (req, res, admin) => {
  const bookingId = id(req.params.id);
  const booking = await prisma.booking.findFirst({ where: { id: bookingId, commercialContractShift: { isNot: null } } });
  if (!booking) throw new DriverPortalError(404, "Saved contract shift not found.");
  if (!booking.driverCompletionReportedAt) throw new DriverPortalError(409, "The driver must report completion before office review.");
  res.json({ booking: await prisma.$transaction(tx => completeOfficeBooking(tx, bookingId, admin.name)) });
}));

router.get("/history", route(async (req, res) => {
  const from = new Date(String(req.query.from || "")), until = new Date(String(req.query.until || ""));
  if (!Number.isFinite(+from) || !Number.isFinite(+until) || until < from || +until - +from > 366 * 86400000) throw new DriverPortalError(400, "Choose a date/time range of up to one year.");
  const q = text(req.query.q, 100), kind = req.query.kind === "VEHICLE" ? "VEHICLE" : "SHIFT";
  const rows = await prisma.driverDutyRecord.findMany({ where: { kind, startsAt: { lte: until }, OR: [{ endsAt: null }, { endsAt: { gt: from } }], ...(q ? { AND: [{ OR: [{ driverName: { contains: q, mode: "insensitive" } }, { registration: { contains: q, mode: "insensitive" } }] }] } : {}) }, orderBy: { startsAt: "desc" }, take: 501 });
  const shifts = kind === "SHIFT" ? await prisma.driverShift.findMany({ where: { startedAt: { lte: until }, OR: [{ endedAt: null }, { endedAt: { gt: from } }], ...(q ? { driver: { name: { contains: q, mode: "insensitive" } } } : {}) }, include: { driver: { select: { name: true } } }, take: 501, orderBy: { startedAt: "desc" } }) : [];
  const handovers = kind === "VEHICLE" ? await prisma.vehicleHandover.findMany({ where: { takenAt: { lte: until }, OR: [{ returnedAt: null }, { returnedAt: { gt: from } }], ...(q ? { AND: [{ OR: [{ driverNameSnapshot: { contains: q, mode: "insensitive" } }, { registrationSnapshot: { contains: q, mode: "insensitive" } }] }] } : {}) }, take: 501, orderBy: { takenAt: "desc" } }) : [];
  res.json({ records: rows.slice(0, 500), shifts: shifts.slice(0, 500), handovers: handovers.slice(0, 500), truncated: [rows, shifts, handovers].some(r => r.length > 500) });
}));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1 } });
router.post("/files", route(async (req, res, admin) => {
  if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) throw new DriverPortalError(503, "Document storage is not configured.");
  await new Promise<void>((resolve, reject) => upload.single("file")(req, res, err => err ? reject(new DriverPortalError(400, "Choose one file up to 12 MB.")) : resolve()));
  const file = req.file, slot = text(req.body.slot), template = req.body.template === "true", paper = req.body.paper === "true", paperDriverId = text(req.body.driverId, 100);
  if (paper && (!paperDriverId || !await prisma.driver.count({ where: { id: paperDriverId } }))) throw new DriverPortalError(400, "Choose the driver for the signed paper upload.");
  if (!file || !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(file.mimetype) || (!template && !paper && !documentSlots.includes(slot as typeof documentSlots[number]))) throw new DriverPortalError(400, "Choose a supported image or PDF and document type.");
  if (!template && !paper && file.mimetype === "application/pdf") throw new DriverPortalError(400, "Driver profile documents must be images.");
  if (template && file.mimetype === "image/webp") throw new DriverPortalError(400, "Choose a PDF, JPEG or PNG template.");
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
  const asset = await new Promise<{ public_id: string; resource_type: string }>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({ folder: "streamline-logistics/driver-office", type: "authenticated", resource_type: file.mimetype === "application/pdf" ? "raw" : "image" }, (error, result) => error || !result ? reject(new DriverPortalError(502, "Document upload failed.")) : resolve(result)); stream.end(file.buffer);
  });
  const record = await prisma.driverOfficeRecord.create({ data: { kind: paper ? "PAPER_FILE" : template ? "TEMPLATE" : "DOCUMENT", ...(paper ? { driverId: paperDriverId } : {}), recordKey: crypto.randomUUID(), createdBy: admin.id,
    payload: { publicId: asset.public_id, resourceType: asset.resource_type, mimeType: file.mimetype, name: file.originalname.slice(0, 200), slot } } });
  res.json({ id: record.id, name: file.originalname });
}));
router.get("/files/:id", route(async (req, res) => {
  const r = await prisma.driverOfficeRecord.findFirst({ where: { id: id(req.params.id), kind: { in: ["DOCUMENT", "TEMPLATE", "PAYSLIP_FILE", "PAPER_FILE"] } } });
  if (!r) throw new DriverPortalError(404, "Document not found.");
  const p = r.payload as { publicId: string; resourceType: "image" | "raw"; mimeType: string };
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
  const url = cloudinary.url(p.publicId, { resource_type: p.resourceType, type: "authenticated", secure: true, sign_url: true });
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: "error" });
  if (!response.ok) throw new DriverPortalError(502, "Unable to open stored document.");
  res.setHeader("Content-Type", p.mimeType); res.setHeader("X-Content-Type-Options", "nosniff"); res.send(Buffer.from(await response.arrayBuffer()));
}));

router.get("/pay-rates", route(async (_req, res) => res.json({ rates: await prisma.driverOfficeRecord.findMany({ where: { kind: "PAY_RATE" }, orderBy: { createdAt: "asc" } }), payrollReady: false }), true));
router.post("/pay-rates", route(async (req, res, admin) => {
  const payload = payRateSchema.parse(req.body.payload), key = id(req.body.id);
  const record = key ? await prisma.driverOfficeRecord.findFirst({ where: { id: key, kind: "PAY_RATE" } }) : null;
  if (key && !record) throw new DriverPortalError(404, "Pay rate not found.");
  const saved = record ? await prisma.driverOfficeRecord.update({ where: { id: key }, data: { payload: jsonValue(payload), revision: { increment: 1 } } }) : await prisma.driverOfficeRecord.create({ data: { kind: "PAY_RATE", recordKey: crypto.randomUUID(), payload: jsonValue(payload), createdBy: admin.id } });
  res.json({ rate: saved });
}, true));

router.get("/timesheets/:driverId", route(async (req, res) => {
  const driverId = id(req.params.driverId);
  res.json({ records: await prisma.driverOfficeRecord.findMany({ where: { driverId, kind: "TIMESHEET" }, orderBy: { recordKey: "desc" }, take: 104 }), payrollReady: false });
}, true));
router.post("/timesheets/:driverId", route(async (req, res, admin) => {
  const driverId = id(req.params.driverId), driver = await prisma.driver.findUniqueOrThrow({ where: { id: driverId } });
  const input = z.object({ week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), rateId: z.string().min(1), rows: z.array(timeRowSchema).length(7), submitted: z.boolean(), revision: z.number().int().min(0) }).parse(req.body);
  const monday = new Date(input.week + "T12:00:00Z");
  if (!Number.isFinite(+monday) || monday.getUTCDay() !== 1 || monday.toISOString().slice(0, 10) !== input.week) throw new DriverPortalError(400, "Choose the Monday of the working week.");
  for (let i = 0; i < 7; i++) { const expected = new Date(+monday + i * 86400000).toISOString().slice(0, 10); if (input.rows[i].day !== expected) throw new DriverPortalError(400, "Timesheet dates must run Monday to Sunday."); }
  const rateRecord = await prisma.driverOfficeRecord.findFirst({ where: { id: input.rateId, kind: "PAY_RATE" } });
  if (!rateRecord) throw new DriverPortalError(400, "Choose an employee pay rate.");
  const rate = payRateSchema.parse(rateRecord.payload), totals = timeTotals(input.rows, rate.dayHourly, rate.nightHourly);
  const payload = jsonValue({ ...input, driverName: driver.name, rate, totals, submittedAt: input.submitted ? new Date().toISOString() : null, payrollStatus: "NOT_CONNECTED" });
  const key = recordKey("TIMESHEET", `${driverId}:${input.week}`);
  const saved = await prisma.$transaction(async tx => {
    const current = await tx.driverOfficeRecord.findUnique({ where: { recordKey: key } });
    if (current && (current.payload as { submitted?: boolean }).submitted) throw new DriverPortalError(409, "This week is submitted. Its saved snapshot is locked.");
    if (current && current.revision !== input.revision || !current && input.revision !== 0) throw new DriverPortalError(409, "This timesheet changed. Reload it before saving.");
    const record = current ? await tx.driverOfficeRecord.update({ where: { id: current.id, revision: input.revision }, data: { payload, revision: { increment: 1 } } }) : await tx.driverOfficeRecord.create({ data: { kind: "TIMESHEET", recordKey: key, driverId, payload, createdBy: admin.id } });
    await tx.auditLog.create({ data: { adminId: admin.id, action: input.submitted ? "OFFICE_TIMESHEET_SUBMITTED" : "OFFICE_TIMESHEET_SAVED", entityType: "DriverOfficeRecord", entityId: record.id, reason: "Weekly employee hours" } });
    return record;
  }); res.json({ record: saved });
}, true));
router.get("/timesheets/:driverId/:recordId/pdf", route(async (req, res) => {
  const r = await prisma.driverOfficeRecord.findFirst({ where: { id: id(req.params.recordId), driverId: id(req.params.driverId), kind: "TIMESHEET" } });
  if (!r) throw new DriverPortalError(404, "Timesheet not found.");
  const p = r.payload as unknown as { week: string; driverName: string; rows: z.infer<typeof timeRowSchema>[]; totals: { totalHours: number; gross: number } };
  res.json(pdfResult(`timesheet-${p.week}.pdf`, await sheetPdf("Employee timesheet", `${p.driverName} | Week commencing ${p.week}`, p.rows.map(r => ({ title: r.day, lines: [r.start ? `${r.start} - ${r.finish} | Unpaid break: ${r.breakMinutes} minutes` : "Off"] })).concat([{ title: "Totals", lines: [`Hours: ${p.totals.totalHours.toFixed(2)}`, `Gross earnings estimate: GBP ${p.totals.gross.toFixed(2)}`, "This is a timesheet, not a payslip. Payroll and HMRC are not connected."] }]))));
}, true));
router.post("/payroll/:driverId/submit", route(async () => { throw new DriverPortalError(503, "PAYE registration and a payroll provider must be configured before official payslips or HMRC submissions can be made."); }, true));

const sheetTypes = ["time", "van-check", "class1-check", "route"] as const;
const sheetSchema = z.object({ type: z.enum(sheetTypes), reference: z.string().trim().max(100).default(""), driverName: z.string().max(200), registration: z.string().max(100), startTime: z.string().max(100),
  notes: z.string().max(12000).default(""), route: z.array(z.object({ destination: z.string().max(1000), postcode: z.string().max(30), plannedArrival: z.string().max(50), plannedDeparture: z.string().max(50), actualArrival: z.string().max(50), actualDeparture: z.string().max(50), miles: z.string().max(30) })).max(100),
  checks: z.array(z.object({ item: z.string().max(200), result: z.enum(["", "OK", "DEFECT", "N/A"]), notes: z.string().max(1000) })).max(100).default([]),
  finishTime: z.string().max(100).default(""), odoStart: z.string().max(30).default(""), odoFinish: z.string().max(30).default(""), templateId: z.string().max(100).default("") });
router.get("/sheets", route(async (req, res) => {
  const reference = text(req.query.reference, 100);
  const booking = reference ? await prisma.booking.findFirst({ where: { OR: [{ reference: { equals: reference, mode: "insensitive" } }, { customerReference: { equals: reference, mode: "insensitive" } }] }, include: { driver: { select: { name: true } }, vehicle: true, driverStops: { orderBy: { sequence: "asc" } } } }) : null;
  const templates = await prisma.driverOfficeRecord.findMany({ where: { kind: "TEMPLATE" }, orderBy: { createdAt: "desc" }, take: 100 });
  const sheets = booking ? await prisma.driverOfficeRecord.findMany({ where: { bookingId: booking.id, kind: "SHEET" } }) : [];
  res.json({ booking, sheets, templates: templates.map(r => ({ id: r.id, ...(r.payload as { name: string; slot: string }) })) });
}));
router.post("/sheets", route(async (req, res, admin) => {
  const input = sheetSchema.parse(req.body.payload);
  if (input.templateId && !await prisma.driverOfficeRecord.count({ where: { id: input.templateId, kind: "TEMPLATE", payload: { path: ["slot"], equals: input.type } } })) throw new DriverPortalError(400, "Choose a saved template for this sheet type.");
  const booking = input.reference ? await prisma.booking.findUnique({ where: { reference: input.reference } }) : null;
  if (input.reference && !booking) throw new DriverPortalError(404, "Booking reference not found. Load its reference before saving.");
  const key = booking ? recordKey("SHEET", `${booking.id}:${input.type}`) : id(req.body.recordKey) || crypto.randomUUID();
  const result = await prisma.$transaction(async tx => {
    const current = await tx.driverOfficeRecord.findUnique({ where: { recordKey: key } });
    if (current && current.revision !== req.body.revision) throw new DriverPortalError(409, "This sheet changed. Reload it before saving.");
    return tx.driverOfficeRecord.upsert({ where: { recordKey: key }, create: { kind: "SHEET", recordKey: key, driverId: booking?.driverId, bookingId: booking?.id, payload: jsonValue(input), createdBy: admin.id }, update: { payload: jsonValue(input), revision: { increment: 1 } } });
  }); res.json({ record: result });
}));
router.get("/sheets/:id/pdf", route(async (req, res) => {
  const r = await prisma.driverOfficeRecord.findFirst({ where: { id: id(req.params.id), kind: "SHEET" } });
  if (!r) throw new DriverPortalError(404, "Sheet not found.");
  const p = sheetSchema.parse(r.payload);
  if (p.type === "route") { res.json(pdfResult("route-sheet.pdf", await routeFormTemplatePdf({ route: p.reference, driver: p.driverName, vehicle: p.registration, start: p.startTime, finish: p.finishTime, mileageStart: p.odoStart, mileageEnd: p.odoFinish }, p.route.map(row => ["", "", row.destination, p.reference, row.postcode, row.plannedArrival, row.actualArrival, row.plannedDeparture, row.actualDeparture]), p.notes ? [p.notes] : []))); return; }
  const rows = [{ title: "Driver and vehicle", lines: [`Reference: ${p.reference || "Not linked"}`, `Driver: ${p.driverName}`, `Vehicle registration: ${p.registration}`, `Start: ${p.startTime} | Finish: ${p.finishTime}`, `Odometer: ${p.odoStart} - ${p.odoFinish}`] },
    ...(p.type === "time" ? p.route : []).map((leg, i) => ({ title: `Stop ${i + 1}: ${leg.destination} ${leg.postcode}`, lines: [`Planned arrival: ${leg.plannedArrival} | Departure: ${leg.plannedDeparture}`, `Actual arrival: ${leg.actualArrival} | Departure: ${leg.actualDeparture}`, `Miles: ${leg.miles}`] })),
    ...(p.type.includes("check") ? p.checks : []).map(c => ({ title: c.item, lines: [`${c.result || "Not recorded"} ${c.notes}`] })), { title: "Additional information", lines: [p.notes || " "] }];
  let buffer = await sheetPdf(`${p.type.replace(/-/g, " ")} sheet`, `Saved ${sheetTime(r.updatedAt)}`, rows);
  if (p.templateId) {
    const template = await prisma.driverOfficeRecord.findFirst({ where: { id: p.templateId, kind: "TEMPLATE" } });
    if (!template) throw new DriverPortalError(404, "Saved template not found.");
    const asset = template.payload as { publicId: string; resourceType: "raw" | "image"; mimeType: string };
    cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
    const url = cloudinary.url(asset.publicId, { resource_type: asset.resourceType, type: "authenticated", sign_url: true, secure: true });
    const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: "error" });
    if (!response.ok) throw new DriverPortalError(502, "Unable to load the saved template for printing.");
    buffer = await combineOfficeTemplate(buffer, Buffer.from(await response.arrayBuffer()), asset.mimeType, {
      drivername: p.driverName, employeename: p.driverName, vehicleregistration: p.registration, registration: p.registration,
      reference: p.reference, bookingreference: p.reference, starttime: p.startTime, finishtime: p.finishTime, odostart: p.odoStart, odofinish: p.odoFinish,
    });
  }
  res.json(pdfResult(`${p.reference || "blank"}-${p.type}.pdf`, buffer));
}));
export default router;
