import type { Prisma } from "@prisma/client";
export async function assertSignedPreUse(tx: Prisma.TransactionClient, driverId: string, vehicleId: string, error = (message: string): Error => Object.assign(new Error(message), { status: 409 })) {
  const shift = await tx.driverShift.findFirst({ where: { driverId, endedAt: null } });
  if (!shift) throw error("Clock in before starting vehicle work.");
  const possession = await tx.vehicleHandover.findFirst({ where: { driverId, vehicleId }, orderBy: { takenAt: "desc" } });
  const allocation = await tx.driverDutyRecord.findFirst({ where: { driverId, vehicleId, kind: "VEHICLE", endsAt: null }, orderBy: { startsAt: "desc" } });
  const since = new Date(Math.max(+shift.startedAt, possession ? +possession.takenAt : 0, allocation ? +allocation.startsAt : 0));
  const check = await tx.driverVehicleCheck.findFirst({ where: { driverId, vehicleId, createdAt: { gte: since }, items: { path: ["_CHECKLIST"], equals: "3" } }, orderBy: { createdAt: "desc" } });
  if (!check || !(check.items as { _SIGNATURE?: string })._SIGNATURE) throw error("Complete and sign the pre-use check for this vehicle and shift in Your vehicle before driving.");
  if (await tx.driverVehicleCheck.count({ where: { vehicleId, unsafeToDrive: true, resolvedAt: null } })) throw error("This vehicle has an unresolved unsafe defect. Do not drive; contact dispatch.");
}
