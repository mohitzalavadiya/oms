-- Additive migration for durable SecurityIncident notification delivery & retry state
-- Prepared locally; do not apply without explicit production/staging authorization.

ALTER TABLE "SecurityIncident"
  ADD COLUMN IF NOT EXISTS "notificationStatus" TEXT NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "notificationAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lastNotificationAttemptAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastNotificationError" TEXT,
  ADD COLUMN IF NOT EXISTS "operatorNotifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "operatorAlertMessageId" TEXT,
  ADD COLUMN IF NOT EXISTS "escalationStatus" TEXT NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "escalationAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lastEscalationAttemptAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastEscalationError" TEXT,
  ADD COLUMN IF NOT EXISTS "escalationNotifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "escalationAlertMessageId" TEXT;
