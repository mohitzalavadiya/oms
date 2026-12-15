-- Phase 3.7 Batch 2A: Order Easy Ship program eligibility + AmazonEasyShipDocument report/attempt/composite-FK hardening

-- 1. Order eligibility fields
ALTER TABLE "Order"
  ADD COLUMN "amazonPrograms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "isEasyShipEligible" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "externalUpdatedAt" TIMESTAMP(3);

-- 2. Parent composite unique index for tenant-safe FK
CREATE UNIQUE INDEX "AmazonEasyShipSchedule_workspaceId_id_key"
  ON "AmazonEasyShipSchedule"("workspaceId", "id");

-- 3. Document report & attempt fields
ALTER TABLE "AmazonEasyShipDocument"
  ADD COLUMN "documentReportReferenceId" TEXT,
  ADD COLUMN "reportDocumentId" TEXT,
  ADD COLUMN "attemptNumber" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

-- 4. Positive attemptNumber CHECK constraint
ALTER TABLE "AmazonEasyShipDocument"
  ADD CONSTRAINT "AmazonEasyShipDocument_attemptNumber_positive_check"
  CHECK ("attemptNumber" > 0);

-- 5. Replace single-column FK with composite workspace FK
ALTER TABLE "AmazonEasyShipDocument"
  DROP CONSTRAINT "AmazonEasyShipDocument_scheduleId_fkey";

ALTER TABLE "AmazonEasyShipDocument"
  ADD CONSTRAINT "AmazonEasyShipDocument_workspaceId_scheduleId_fkey"
  FOREIGN KEY ("workspaceId", "scheduleId")
  REFERENCES "AmazonEasyShipSchedule"("workspaceId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- 6. Replace old unique index with attempt-history uniqueness + mandatory partial unique active-attempt index
DROP INDEX "AmazonEasyShipDocument_workspaceId_scheduleId_documentType_key";

CREATE UNIQUE INDEX "AmazonEasyShipDocument_ws_sched_docType_attempt_key"
  ON "AmazonEasyShipDocument"("workspaceId", "scheduleId", "documentType", "attemptNumber");

CREATE UNIQUE INDEX "AmazonEasyShipDocument_active_attempt_key"
  ON "AmazonEasyShipDocument"("workspaceId", "scheduleId", "documentType")
  WHERE "isActive" = true;
