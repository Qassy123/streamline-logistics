-- Manual customer emails and saved enquiries only; existing financial records are unchanged.
CREATE TABLE IF NOT EXISTS "CustomerEmailMessage" (
 "id" TEXT PRIMARY KEY, "customerId" TEXT NOT NULL, "accountCategory" TEXT NOT NULL,
 "templateKey" TEXT NOT NULL, "recipient" TEXT NOT NULL, "department" TEXT NOT NULL,
 "subject" TEXT NOT NULL, "body" TEXT NOT NULL, "payloadHash" TEXT NOT NULL,
 "contextRevision" TEXT NOT NULL, "quoteId" TEXT, "bookingId" TEXT, "invoiceId" TEXT,
 "status" TEXT NOT NULL DEFAULT 'SENDING', "providerMessageId" TEXT, "lastError" TEXT,
 "createdBy" TEXT NOT NULL, "senderName" TEXT NOT NULL DEFAULT 'Streamline Logistics Group', "sentAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "CustomerEmailMessage_customerId_createdAt_idx" ON "CustomerEmailMessage" ("customerId", "createdAt");
CREATE INDEX IF NOT EXISTS "CustomerEmailMessage_status_updatedAt_idx" ON "CustomerEmailMessage" ("status", "updatedAt");
CREATE TABLE IF NOT EXISTS "ContactEnquiry" (
 "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "email" TEXT NOT NULL, "phone" TEXT,
 "service" TEXT, "pickup" TEXT, "delivery" TEXT, "message" TEXT NOT NULL,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "ContactEnquiry_createdAt_idx" ON "ContactEnquiry" ("createdAt");

ALTER TABLE "CustomerEmailMessage" ADD COLUMN IF NOT EXISTS "senderName" TEXT NOT NULL DEFAULT 'Streamline Logistics Group';
