-- CreateEnum
CREATE TYPE "EasyShipScheduleState" AS ENUM (
  'CLAIMED',
  'REQUEST_IN_PROGRESS',
  'SUCCEEDED',
  'FAILED_RETRYABLE',
  'FAILED_PERMANENT',
  'RECONCILIATION_REQUIRED',
  'MANUAL_REVIEW_REQUIRED'
);

-- CreateTable
CREATE TABLE "AmazonEasyShipSchedule" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "shipmentId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "marketplaceAccountId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestFingerprint" TEXT NOT NULL,
  "state" "EasyShipScheduleState" NOT NULL DEFAULT 'CLAIMED',
  "attemptVersion" INTEGER NOT NULL DEFAULT 1,
  "leaseOwner" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "mayHaveReachedAmazon" BOOLEAN NOT NULL DEFAULT false,
  "amazonOrderId" TEXT NOT NULL,
  "scheduledPackageId" TEXT,
  "slotId" TEXT NOT NULL,
  "lastErrorCode" TEXT,
  "lastErrorMessage" TEXT,
  "reconcileAttemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextReconcileAt" TIMESTAMP(3),
  "lastReconcileAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AmazonEasyShipSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AmazonEasyShipSchedule_workspaceId_shipmentId_key"
  ON "AmazonEasyShipSchedule"("workspaceId", "shipmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AmazonEasyShipSchedule_workspaceId_idempotencyKey_key"
  ON "AmazonEasyShipSchedule"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "AmazonEasyShipSchedule_workspaceId_state_leaseExpiresAt_idx"
  ON "AmazonEasyShipSchedule"("workspaceId", "state", "leaseExpiresAt");

-- AddForeignKey
ALTER TABLE "AmazonEasyShipSchedule"
  ADD CONSTRAINT "AmazonEasyShipSchedule_workspaceId_shipmentId_fkey"
  FOREIGN KEY ("workspaceId", "shipmentId") REFERENCES "Shipment"("workspaceId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AmazonEasyShipSchedule"
  ADD CONSTRAINT "AmazonEasyShipSchedule_workspaceId_orderId_fkey"
  FOREIGN KEY ("workspaceId", "orderId") REFERENCES "Order"("workspaceId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AmazonEasyShipSchedule"
  ADD CONSTRAINT "AmazonEasyShipSchedule_workspaceId_marketplaceAccountId_fkey"
  FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
