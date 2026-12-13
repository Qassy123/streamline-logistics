-- Office worker details requested in the December 13 notes. Existing accounts remain unchanged.
ALTER TABLE "AdminUser" ADD COLUMN IF NOT EXISTS "staffProfile" JSONB;
