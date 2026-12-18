CREATE TABLE IF NOT EXISTS "TrackerCollectionState" (
  "id" TEXT PRIMARY KEY,
  "lastAttemptAt" TIMESTAMP(3),
  "nextAttemptAt" TIMESTAMP(3),
  "lastSuccessAt" TIMESTAMP(3),
  "status" TEXT NOT NULL,
  "unitCount" INTEGER NOT NULL DEFAULT 0,
  "sampleCount" INTEGER NOT NULL DEFAULT 0
);
-- statement
CREATE TABLE IF NOT EXISTS "TrackerLocationSample" (
  "id" TEXT PRIMARY KEY,
  "unitId" TEXT NOT NULL,
  "registration" TEXT NOT NULL,
  "vehicleId" TEXT,
  "capturedAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "latitude" DOUBLE PRECISION NOT NULL,
  "longitude" DOUBLE PRECISION NOT NULL,
  "speed" DOUBLE PRECISION,
  "heading" DOUBLE PRECISION,
  "state" TEXT NOT NULL
);
-- statement
CREATE UNIQUE INDEX IF NOT EXISTS "TrackerLocationSample_unitId_registration_capturedAt_key" ON "TrackerLocationSample" ("unitId", "registration", "capturedAt");
-- statement
CREATE INDEX IF NOT EXISTS "TrackerLocationSample_vehicleId_capturedAt_idx" ON "TrackerLocationSample" ("vehicleId", "capturedAt");
-- statement
CREATE INDEX IF NOT EXISTS "TrackerLocationSample_unitId_capturedAt_idx" ON "TrackerLocationSample" ("unitId", "capturedAt");
