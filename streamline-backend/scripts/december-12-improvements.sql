-- Existing drivers keep access; office-created/reset passwords require a personal password.
ALTER TABLE "Driver" ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
