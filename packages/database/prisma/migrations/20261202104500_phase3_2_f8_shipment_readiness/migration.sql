-- Phase 3.2 Stage 1 (Phase 3.1J F.8): Versioned Shipment Readiness
-- Additive migration only. Existing Shipments are initialized strictly as not ready
-- without inferring readiness from internalStatus, packed quantities, AWB, labels, or AuditLog.

-- AlterTable
ALTER TABLE "Shipment"
  ADD COLUMN "readinessVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "readyVersion" INTEGER,
  ADD COLUMN "readyAt" TIMESTAMP(3);

-- Backfill all existing Shipment records strictly as not ready
UPDATE "Shipment"
SET
  "readinessVersion" = 0,
  "readyVersion" = NULL,
  "readyAt" = NULL;

-- Consistency CHECK constraints for persisted readiness state
ALTER TABLE "Shipment"
  ADD CONSTRAINT "Shipment_readinessVersion_nonneg_chk" CHECK ("readinessVersion" >= 0),
  ADD CONSTRAINT "Shipment_ready_pair_chk" CHECK (
    ("readyAt" IS NULL AND "readyVersion" IS NULL)
    OR ("readyAt" IS NOT NULL AND "readyVersion" IS NOT NULL)
  ),
  ADD CONSTRAINT "Shipment_ready_version_eq_chk" CHECK (
    "readyVersion" IS NULL OR "readyVersion" = "readinessVersion"
  );
