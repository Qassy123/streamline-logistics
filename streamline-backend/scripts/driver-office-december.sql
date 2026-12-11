BEGIN;
ALTER TABLE "Driver" ADD COLUMN IF NOT EXISTS "officeProfile" JSONB;
ALTER TABLE "Driver" ADD COLUMN IF NOT EXISTS "removedFromListAt" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "driverCompletionReportedAt" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN IF NOT EXISTS "officeCompletedAt" TIMESTAMP(3);
CREATE TABLE IF NOT EXISTS "DriverOfficeRecord" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "recordKey" TEXT NOT NULL UNIQUE,
  "driverId" TEXT,
  "bookingId" TEXT,
  "payload" JSONB NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "DriverOfficeRecord_kind_driverId_idx" ON "DriverOfficeRecord"("kind", "driverId");
CREATE INDEX IF NOT EXISTS "DriverOfficeRecord_bookingId_idx" ON "DriverOfficeRecord"("bookingId");
CREATE TABLE IF NOT EXISTS "DriverDutyRecord" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "driverId" TEXT NOT NULL,
  "driverName" TEXT NOT NULL,
  "vehicleId" TEXT,
  "registration" TEXT,
  "kind" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3),
  "createdBy" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "DriverDutyRecord_driverId_startsAt_idx" ON "DriverDutyRecord"("driverId", "startsAt");
CREATE INDEX IF NOT EXISTS "DriverDutyRecord_vehicleId_startsAt_idx" ON "DriverDutyRecord"("vehicleId", "startsAt");
COMMIT;
