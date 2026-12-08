-- CreateEnum
CREATE TYPE "ReturnType" AS ENUM ('CUSTOMER_RETURN', 'RTO');

-- CreateEnum
CREATE TYPE "ReturnRequestStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'PICKUP_PENDING', 'IN_TRANSIT', 'RECEIVED', 'QC_IN_PROGRESS', 'QC_COMPLETED', 'CLOSED', 'CLOSED_UNRECEIVED');

-- CreateEnum
CREATE TYPE "ReturnShipmentStatus" AS ENUM ('PENDING', 'IN_TRANSIT', 'DELIVERED', 'LOST', 'CANCELLED');

-- CreateEnum
CREATE TYPE "QcDisposition" AS ENUM ('RESTOCK', 'DAMAGED', 'REPAIR', 'QUARANTINE', 'SCRAP', 'CLAIM_REJECTED');

-- CreateEnum
CREATE TYPE "ReturnInspectionStatus" AS ENUM ('ACTIVE', 'REVERSED');

-- CreateEnum
CREATE TYPE "RejectedCustodyStatus" AS ENUM ('HELD_REJECTED_CUSTODY', 'RETURNED_TO_BUYER', 'RETURNED_TO_MARKETPLACE', 'DISPOSED_BY_SELLER');

-- CreateEnum
CREATE TYPE "InspectionMovementRole" AS ENUM ('ORIGINAL', 'REVERSAL');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'APPROVED', 'PENDING', 'INITIATED', 'COMPLETED', 'FAILED', 'REJECTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "RefundDisputeStatus" AS ENUM ('NONE', 'DISPUTED', 'PARTIALLY_RECOVERED', 'FULLY_RECOVERED');

-- CreateTable
CREATE TABLE "ReturnRequest" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT,
    "returnNumber" TEXT NOT NULL,
    "returnType" "ReturnType" NOT NULL,
    "status" "ReturnRequestStatus" NOT NULL DEFAULT 'REQUESTED',
    "externalReturnId" TEXT,
    "reasonCode" TEXT,
    "reasonNotes" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnRequestId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "sourceDeliveryAuditLogId" TEXT,
    "expectedQty" INTEGER NOT NULL,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,
    "lostInTransitQty" INTEGER NOT NULL DEFAULT 0,
    "shortReceivedQty" INTEGER NOT NULL DEFAULT 0,
    "cancelledUnshippedQty" INTEGER NOT NULL DEFAULT 0,
    "restockedQty" INTEGER NOT NULL DEFAULT 0,
    "damagedQty" INTEGER NOT NULL DEFAULT 0,
    "rejectedQty" INTEGER NOT NULL DEFAULT 0,
    "scrappedQty" INTEGER NOT NULL DEFAULT 0,
    "reasonNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnShipment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnRequestId" TEXT NOT NULL,
    "carrierName" TEXT NOT NULL,
    "awbNumber" TEXT,
    "trackingUrl" TEXT,
    "status" "ReturnShipmentStatus" NOT NULL DEFAULT 'PENDING',
    "dispatchedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "lostAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnShipmentItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnShipmentId" TEXT NOT NULL,
    "returnItemId" TEXT NOT NULL,
    "expectedQty" INTEGER NOT NULL,
    "shippedQty" INTEGER NOT NULL DEFAULT 0,
    "receivedQty" INTEGER NOT NULL DEFAULT 0,
    "shortReceivedQty" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnShipmentItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnInspection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnItemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "disposition" "QcDisposition" NOT NULL,
    "status" "ReturnInspectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "inspectedQty" INTEGER NOT NULL,
    "rejectedCustodyStatus" "RejectedCustodyStatus",
    "costAttributionSource" TEXT NOT NULL,
    "notes" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "inspectedById" TEXT,
    "inspectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnInspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnInspectionMovement" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnInspectionId" TEXT NOT NULL,
    "inventoryMovementId" TEXT NOT NULL,
    "movementRole" "InspectionMovementRole" NOT NULL,
    "reversedOriginalLinkId" TEXT,
    "reversedOriginalRole" "InspectionMovementRole",
    "reversedOriginalMovementId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReturnInspectionMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReturnInspectionDispatchAllocation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnInspectionId" TEXT NOT NULL,
    "shipmentDispatchItemId" TEXT NOT NULL,
    "allocationSeq" INTEGER NOT NULL,
    "allocatedQty" INTEGER NOT NULL,
    "unitCostSnapshot" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReturnInspectionDispatchAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QCEvidence" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "returnInspectionId" TEXT NOT NULL,
    "storageBucket" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "sha256Hex" TEXT NOT NULL,
    "caption" TEXT,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QCEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundTransaction" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "returnRequestId" TEXT,
    "marketplaceAccountId" TEXT,
    "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
    "disputeStatus" "RefundDisputeStatus" NOT NULL DEFAULT 'NONE',
    "totalRefundAmount" DECIMAL(12,2) NOT NULL,
    "permittedHeaderAdjustmentAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "recoveredHeaderAdjustmentAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "recoveredAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "disputedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "headerAdjustmentReason" TEXT,
    "externalRefundId" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "failureReason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefundTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "refundTransactionId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "returnItemId" TEXT,
    "quantity" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "recoveredAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefundItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReturnRequest_idempotencyKey_key" ON "ReturnRequest"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ReturnRequest_workspaceId_orderId_idx" ON "ReturnRequest"("workspaceId", "orderId");

-- CreateIndex
CREATE INDEX "ReturnRequest_workspaceId_status_requestedAt_idx" ON "ReturnRequest"("workspaceId", "status", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnRequest_workspaceId_id_key" ON "ReturnRequest"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnRequest_workspaceId_returnNumber_key" ON "ReturnRequest"("workspaceId", "returnNumber");

-- CreateIndex
CREATE INDEX "ReturnItem_workspaceId_orderItemId_idx" ON "ReturnItem"("workspaceId", "orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnItem_workspaceId_id_key" ON "ReturnItem"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnItem_workspaceId_id_orderItemId_key" ON "ReturnItem"("workspaceId", "id", "orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnItem_workspaceId_returnRequestId_orderItemId_key" ON "ReturnItem"("workspaceId", "returnRequestId", "orderItemId");

-- CreateIndex
CREATE INDEX "ReturnShipment_workspaceId_returnRequestId_idx" ON "ReturnShipment"("workspaceId", "returnRequestId");

-- CreateIndex
CREATE INDEX "ReturnShipment_workspaceId_awbNumber_idx" ON "ReturnShipment"("workspaceId", "awbNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnShipment_workspaceId_id_key" ON "ReturnShipment"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "ReturnShipmentItem_workspaceId_returnItemId_idx" ON "ReturnShipmentItem"("workspaceId", "returnItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnShipmentItem_workspaceId_id_key" ON "ReturnShipmentItem"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnShipmentItem_workspaceId_returnShipmentId_returnItemI_key" ON "ReturnShipmentItem"("workspaceId", "returnShipmentId", "returnItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspection_idempotencyKey_key" ON "ReturnInspection"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ReturnInspection_workspaceId_returnItemId_status_idx" ON "ReturnInspection"("workspaceId", "returnItemId", "status");

-- CreateIndex
CREATE INDEX "ReturnInspection_workspaceId_warehouseId_productVariantId_idx" ON "ReturnInspection"("workspaceId", "warehouseId", "productVariantId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspection_workspaceId_id_key" ON "ReturnInspection"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "ReturnInspectionMovement_workspaceId_returnInspectionId_mov_idx" ON "ReturnInspectionMovement"("workspaceId", "returnInspectionId", "movementRole");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspectionMovement_workspaceId_id_key" ON "ReturnInspectionMovement"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspectionMovement_workspaceId_id_movementRole_key" ON "ReturnInspectionMovement"("workspaceId", "id", "movementRole");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspectionMovement_workspaceId_inventoryMovementId_key" ON "ReturnInspectionMovement"("workspaceId", "inventoryMovementId");

-- CreateIndex
CREATE INDEX "ReturnInspectionDispatchAllocation_workspaceId_shipmentDisp_idx" ON "ReturnInspectionDispatchAllocation"("workspaceId", "shipmentDispatchItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspectionDispatchAllocation_workspaceId_id_key" ON "ReturnInspectionDispatchAllocation"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReturnInspectionDispatchAllocation_workspaceId_returnInspec_key" ON "ReturnInspectionDispatchAllocation"("workspaceId", "returnInspectionId", "allocationSeq");

-- CreateIndex
CREATE INDEX "QCEvidence_workspaceId_returnInspectionId_idx" ON "QCEvidence"("workspaceId", "returnInspectionId");

-- CreateIndex
CREATE UNIQUE INDEX "QCEvidence_workspaceId_id_key" ON "QCEvidence"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "QCEvidence_workspaceId_storageBucket_storagePath_key" ON "QCEvidence"("workspaceId", "storageBucket", "storagePath");

-- CreateIndex
CREATE UNIQUE INDEX "RefundTransaction_idempotencyKey_key" ON "RefundTransaction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "RefundTransaction_workspaceId_orderId_status_idx" ON "RefundTransaction"("workspaceId", "orderId", "status");

-- CreateIndex
CREATE INDEX "RefundTransaction_workspaceId_returnRequestId_idx" ON "RefundTransaction"("workspaceId", "returnRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundTransaction_workspaceId_id_key" ON "RefundTransaction"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RefundTransaction_workspaceId_orderId_id_key" ON "RefundTransaction"("workspaceId", "orderId", "id");

-- CreateIndex
CREATE INDEX "RefundItem_workspaceId_orderId_refundTransactionId_idx" ON "RefundItem"("workspaceId", "orderId", "refundTransactionId");

-- CreateIndex
CREATE INDEX "RefundItem_workspaceId_orderId_orderItemId_idx" ON "RefundItem"("workspaceId", "orderId", "orderItemId");

-- CreateIndex
CREATE INDEX "RefundItem_workspaceId_returnItemId_idx" ON "RefundItem"("workspaceId", "returnItemId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundItem_workspaceId_id_key" ON "RefundItem"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "OrderItem_workspaceId_orderId_id_key" ON "OrderItem"("workspaceId", "orderId", "id");

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_workspaceId_orderId_fkey" FOREIGN KEY ("workspaceId", "orderId") REFERENCES "Order"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnItem" ADD CONSTRAINT "ReturnItem_workspaceId_returnRequestId_fkey" FOREIGN KEY ("workspaceId", "returnRequestId") REFERENCES "ReturnRequest"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnItem" ADD CONSTRAINT "ReturnItem_workspaceId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "orderItemId") REFERENCES "OrderItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnItem" ADD CONSTRAINT "ReturnItem_sourceDeliveryAuditLogId_fkey" FOREIGN KEY ("sourceDeliveryAuditLogId") REFERENCES "AuditLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnShipment" ADD CONSTRAINT "ReturnShipment_workspaceId_returnRequestId_fkey" FOREIGN KEY ("workspaceId", "returnRequestId") REFERENCES "ReturnRequest"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnShipmentItem" ADD CONSTRAINT "ReturnShipmentItem_workspaceId_returnShipmentId_fkey" FOREIGN KEY ("workspaceId", "returnShipmentId") REFERENCES "ReturnShipment"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnShipmentItem" ADD CONSTRAINT "ReturnShipmentItem_workspaceId_returnItemId_fkey" FOREIGN KEY ("workspaceId", "returnItemId") REFERENCES "ReturnItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspection" ADD CONSTRAINT "ReturnInspection_workspaceId_returnItemId_fkey" FOREIGN KEY ("workspaceId", "returnItemId") REFERENCES "ReturnItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspection" ADD CONSTRAINT "ReturnInspection_workspaceId_warehouseId_fkey" FOREIGN KEY ("workspaceId", "warehouseId") REFERENCES "Warehouse"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspection" ADD CONSTRAINT "ReturnInspection_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspection" ADD CONSTRAINT "ReturnInspection_inspectedById_fkey" FOREIGN KEY ("inspectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspectionMovement" ADD CONSTRAINT "ReturnInspectionMovement_workspaceId_returnInspectionId_fkey" FOREIGN KEY ("workspaceId", "returnInspectionId") REFERENCES "ReturnInspection"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspectionMovement" ADD CONSTRAINT "ReturnInspectionMovement_workspaceId_inventoryMovementId_fkey" FOREIGN KEY ("workspaceId", "inventoryMovementId") REFERENCES "InventoryMovement"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspectionMovement" ADD CONSTRAINT "ReturnInspectionMovement_workspaceId_reversedOriginalLinkI_fkey" FOREIGN KEY ("workspaceId", "reversedOriginalLinkId", "reversedOriginalRole") REFERENCES "ReturnInspectionMovement"("workspaceId", "id", "movementRole") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspectionMovement" ADD CONSTRAINT "ReturnInspectionMovement_workspaceId_reversedOriginalMovem_fkey" FOREIGN KEY ("workspaceId", "reversedOriginalMovementId") REFERENCES "InventoryMovement"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspectionDispatchAllocation" ADD CONSTRAINT "ReturnInspectionDispatchAllocation_workspaceId_returnInspe_fkey" FOREIGN KEY ("workspaceId", "returnInspectionId") REFERENCES "ReturnInspection"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReturnInspectionDispatchAllocation" ADD CONSTRAINT "ReturnInspectionDispatchAllocation_workspaceId_shipmentDis_fkey" FOREIGN KEY ("workspaceId", "shipmentDispatchItemId") REFERENCES "ShipmentDispatchItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QCEvidence" ADD CONSTRAINT "QCEvidence_workspaceId_returnInspectionId_fkey" FOREIGN KEY ("workspaceId", "returnInspectionId") REFERENCES "ReturnInspection"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QCEvidence" ADD CONSTRAINT "QCEvidence_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundTransaction" ADD CONSTRAINT "RefundTransaction_workspaceId_orderId_fkey" FOREIGN KEY ("workspaceId", "orderId") REFERENCES "Order"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundTransaction" ADD CONSTRAINT "RefundTransaction_workspaceId_returnRequestId_fkey" FOREIGN KEY ("workspaceId", "returnRequestId") REFERENCES "ReturnRequest"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundTransaction" ADD CONSTRAINT "RefundTransaction_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundTransaction" ADD CONSTRAINT "RefundTransaction_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_workspaceId_orderId_refundTransactionId_fkey" FOREIGN KEY ("workspaceId", "orderId", "refundTransactionId") REFERENCES "RefundTransaction"("workspaceId", "orderId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_workspaceId_orderId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "orderId", "orderItemId") REFERENCES "OrderItem"("workspaceId", "orderId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundItem" ADD CONSTRAINT "RefundItem_workspaceId_returnItemId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "returnItemId", "orderItemId") REFERENCES "ReturnItem"("workspaceId", "id", "orderItemId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Phase 3.5 Batch 1: Partial Unique Indexes, CHECK Constraints & Triggers
-- =============================================================================

-- Partial Unique Indexes
CREATE UNIQUE INDEX "ReturnRequest_workspace_account_external_uidx"
  ON "ReturnRequest" ("workspaceId", "marketplaceAccountId", "externalReturnId")
  WHERE "marketplaceAccountId" IS NOT NULL AND "externalReturnId" IS NOT NULL;

CREATE UNIQUE INDEX "ReturnItem_workspace_sourceDeliveryAuditLog_uidx"
  ON "ReturnItem" ("workspaceId", "sourceDeliveryAuditLogId")
  WHERE "sourceDeliveryAuditLogId" IS NOT NULL;

CREATE UNIQUE INDEX "ReturnInspectionMovement_workspace_reversedOrigLink_uidx"
  ON "ReturnInspectionMovement" ("workspaceId", "reversedOriginalLinkId")
  WHERE "reversedOriginalLinkId" IS NOT NULL;

CREATE UNIQUE INDEX "RefundTransaction_workspace_account_external_uidx"
  ON "RefundTransaction" ("workspaceId", "marketplaceAccountId", "externalRefundId")
  WHERE "marketplaceAccountId" IS NOT NULL AND "externalRefundId" IS NOT NULL;

CREATE UNIQUE INDEX "RefundItem_workspace_tx_orderItem_returnItem_uidx"
  ON "RefundItem" ("workspaceId", "refundTransactionId", "orderItemId", "returnItemId")
  WHERE "returnItemId" IS NOT NULL;

CREATE UNIQUE INDEX "RefundItem_workspace_tx_orderItem_noReturn_uidx"
  ON "RefundItem" ("workspaceId", "refundTransactionId", "orderItemId")
  WHERE "returnItemId" IS NULL;

-- CHECK Constraints
ALTER TABLE "ReturnItem"
  ADD CONSTRAINT "ReturnItem_expectedQty_pos_chk" CHECK ("expectedQty" > 0),
  ADD CONSTRAINT "ReturnItem_counters_nonneg_chk" CHECK (
    "receivedQty" >= 0
    AND "lostInTransitQty" >= 0
    AND "shortReceivedQty" >= 0
    AND "cancelledUnshippedQty" >= 0
    AND "restockedQty" >= 0
    AND "damagedQty" >= 0
    AND "rejectedQty" >= 0
    AND "scrappedQty" >= 0
  ),
  ADD CONSTRAINT "ReturnItem_receipt_bounds_chk" CHECK (
    "receivedQty" + "lostInTransitQty" + "shortReceivedQty" + "cancelledUnshippedQty" <= "expectedQty"
  ),
  ADD CONSTRAINT "ReturnItem_qc_bounds_chk" CHECK (
    "restockedQty" + "damagedQty" + "rejectedQty" + "scrappedQty" <= "receivedQty"
  );

ALTER TABLE "ReturnShipmentItem"
  ADD CONSTRAINT "ReturnShipmentItem_expectedQty_pos_chk" CHECK ("expectedQty" > 0),
  ADD CONSTRAINT "ReturnShipmentItem_shippedQty_bounds_chk" CHECK ("shippedQty" >= 0 AND "shippedQty" <= "expectedQty"),
  ADD CONSTRAINT "ReturnShipmentItem_receivedQty_bounds_chk" CHECK ("receivedQty" >= 0 AND "receivedQty" <= "shippedQty"),
  ADD CONSTRAINT "ReturnShipmentItem_shortReceivedQty_bounds_chk" CHECK (
    "shortReceivedQty" >= 0 AND "shortReceivedQty" <= "shippedQty" - "receivedQty"
  );

ALTER TABLE "ReturnInspection"
  ADD CONSTRAINT "ReturnInspection_inspectedQty_pos_chk" CHECK ("inspectedQty" > 0),
  ADD CONSTRAINT "ReturnInspection_rejectedCustody_chk" CHECK (
    ("disposition" = 'CLAIM_REJECTED' AND "rejectedCustodyStatus" IS NOT NULL)
    OR ("disposition" <> 'CLAIM_REJECTED' AND "rejectedCustodyStatus" IS NULL)
  );

ALTER TABLE "ReturnInspectionMovement"
  ADD CONSTRAINT "ReturnInspectionMovement_role_linkage_chk" CHECK (
    (
      "movementRole" = 'ORIGINAL'
      AND "reversedOriginalLinkId" IS NULL
      AND "reversedOriginalRole" IS NULL
      AND "reversedOriginalMovementId" IS NULL
    )
    OR (
      "movementRole" = 'REVERSAL'
      AND "reversedOriginalLinkId" IS NOT NULL
      AND "reversedOriginalRole" = 'ORIGINAL'
      AND "reversedOriginalMovementId" IS NOT NULL
      AND "inventoryMovementId" <> "reversedOriginalMovementId"
    )
  );

ALTER TABLE "ReturnInspectionDispatchAllocation"
  ADD CONSTRAINT "ReturnInspectionDispatchAllocation_bounds_chk" CHECK (
    "allocationSeq" >= 1 AND "allocatedQty" > 0 AND "unitCostSnapshot" >= 0
  );

ALTER TABLE "QCEvidence"
  ADD CONSTRAINT "QCEvidence_fileSizeBytes_chk" CHECK ("fileSizeBytes" > 0 AND "fileSizeBytes" <= 5242880);

ALTER TABLE "RefundTransaction"
  ADD CONSTRAINT "RefundTransaction_amounts_bounds_chk" CHECK (
    "totalRefundAmount" > 0
    AND "permittedHeaderAdjustmentAmount" >= 0
    AND "recoveredHeaderAdjustmentAmount" >= 0
    AND "recoveredHeaderAdjustmentAmount" <= "permittedHeaderAdjustmentAmount"
    AND "recoveredAmount" >= 0
    AND "recoveredAmount" <= "totalRefundAmount"
    AND "disputedAmount" >= 0
    AND "disputedAmount" <= "totalRefundAmount" - "recoveredAmount"
    AND "retryCount" >= 0
    AND "currency" = 'INR'
  ),
  ADD CONSTRAINT "RefundTransaction_status_dispute_matrix_chk" CHECK (
    (
      "status" IN ('REQUESTED', 'APPROVED', 'PENDING', 'INITIATED', 'REJECTED', 'FAILED')
      AND "disputeStatus" = 'NONE'
      AND "recoveredAmount" = 0
      AND "disputedAmount" = 0
    )
    OR (
      "status" = 'COMPLETED'
      AND "disputeStatus" = 'NONE'
      AND "recoveredAmount" = 0
      AND "disputedAmount" = 0
    )
    OR (
      "status" = 'COMPLETED'
      AND "disputeStatus" = 'DISPUTED'
      AND "recoveredAmount" = 0
      AND "disputedAmount" > 0
      AND "disputedAmount" <= "totalRefundAmount"
    )
    OR (
      "status" = 'COMPLETED'
      AND "disputeStatus" = 'PARTIALLY_RECOVERED'
      AND "recoveredAmount" > 0
      AND "recoveredAmount" < "totalRefundAmount"
      AND "disputedAmount" >= 0
      AND "disputedAmount" <= "totalRefundAmount" - "recoveredAmount"
    )
    OR (
      "status" = 'REVERSED'
      AND "disputeStatus" = 'FULLY_RECOVERED'
      AND "recoveredAmount" = "totalRefundAmount"
      AND "disputedAmount" = 0
    )
  );

ALTER TABLE "RefundItem"
  ADD CONSTRAINT "RefundItem_amounts_bounds_chk" CHECK (
    "quantity" > 0
    AND "amount" > 0
    AND "recoveredAmount" >= 0
    AND "recoveredAmount" <= "amount"
  );

-- =============================================================================
-- Trigger 1: ReturnInspectionMovement_integrity_trg (Append-Only & Provenance)
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_return_inspection_movement_integrity_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_insp "ReturnInspection"%ROWTYPE;
  v_mov "InventoryMovement"%ROWTYPE;
  v_orig_link "ReturnInspectionMovement"%ROWTYPE;
  v_orig_mov "InventoryMovement"%ROWTYPE;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'ReturnInspectionMovement is append-only and cannot be updated or deleted'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_insp
  FROM "ReturnInspection"
  WHERE "workspaceId" = NEW."workspaceId"
    AND "id" = NEW."returnInspectionId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ReturnInspection not found in workspace for ReturnInspectionMovement'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT * INTO v_mov
  FROM "InventoryMovement"
  WHERE "workspaceId" = NEW."workspaceId"
    AND "id" = NEW."inventoryMovementId";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'InventoryMovement not found in workspace for ReturnInspectionMovement'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_mov."sourceEntityType" <> 'ReturnInspection' OR v_mov."sourceEntityId" <> NEW."returnInspectionId" THEN
    RAISE EXCEPTION 'InventoryMovement sourceEntityType/sourceEntityId must reference the linked ReturnInspection'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_mov."warehouseId" <> v_insp."warehouseId" OR v_mov."productVariantId" <> v_insp."productVariantId" THEN
    RAISE EXCEPTION 'InventoryMovement warehouseId/productVariantId must match ReturnInspection'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."movementRole" = 'REVERSAL' THEN
    SELECT * INTO v_orig_link
    FROM "ReturnInspectionMovement"
    WHERE "workspaceId" = NEW."workspaceId"
      AND "id" = NEW."reversedOriginalLinkId";
    IF NOT FOUND OR v_orig_link."movementRole" <> 'ORIGINAL' THEN
      RAISE EXCEPTION 'Reversal link must reference an ORIGINAL ReturnInspectionMovement'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_orig_link."returnInspectionId" <> NEW."returnInspectionId" THEN
      RAISE EXCEPTION 'Reversal link must belong to the same ReturnInspection as the ORIGINAL link'
        USING ERRCODE = 'check_violation';
    END IF;

    IF NEW."reversedOriginalMovementId" IS DISTINCT FROM v_orig_link."inventoryMovementId" THEN
      RAISE EXCEPTION 'reversedOriginalMovementId must equal the ORIGINAL link inventoryMovementId'
        USING ERRCODE = 'check_violation';
    END IF;

    SELECT * INTO v_orig_mov
    FROM "InventoryMovement"
    WHERE "workspaceId" = NEW."workspaceId"
      AND "id" = NEW."reversedOriginalMovementId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Original InventoryMovement not found in workspace'
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_mov."sourceEventType" <> 'RETURN_INSPECTION_REVERSAL' THEN
      RAISE EXCEPTION 'Reversal InventoryMovement must have sourceEventType = RETURN_INSPECTION_REVERSAL'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_mov."warehouseId" <> v_orig_mov."warehouseId"
       OR v_mov."productVariantId" <> v_orig_mov."productVariantId"
       OR v_mov."stockBucket" <> v_orig_mov."stockBucket" THEN
      RAISE EXCEPTION 'Reversal InventoryMovement must match original warehouseId, productVariantId, and stockBucket'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_mov."qtyDelta" <> -v_orig_mov."qtyDelta" THEN
      RAISE EXCEPTION 'Reversal InventoryMovement qtyDelta must equal -original.qtyDelta'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "ReturnInspectionMovement_integrity_trg"
  BEFORE INSERT OR UPDATE OR DELETE ON "ReturnInspectionMovement"
  FOR EACH ROW
  EXECUTE FUNCTION "oms_return_inspection_movement_integrity_fn"();

-- Protect InventoryMovement rows referenced by ReturnInspectionMovement from UPDATE/DELETE
CREATE OR REPLACE FUNCTION "oms_inventory_movement_return_inspection_immutable_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "ReturnInspectionMovement" rim
    WHERE rim."workspaceId" = OLD."workspaceId"
      AND (
        rim."inventoryMovementId" = OLD."id"
        OR rim."reversedOriginalMovementId" = OLD."id"
      )
  ) THEN
    RAISE EXCEPTION 'InventoryMovement referenced by ReturnInspectionMovement is immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "InventoryMovement_return_inspection_immutable_trg"
  BEFORE UPDATE OR DELETE ON "InventoryMovement"
  FOR EACH ROW
  EXECUTE FUNCTION "oms_inventory_movement_return_inspection_immutable_fn"();

-- =============================================================================
-- Trigger 2: RefundItem_identity_immutable_trg (Append-Only & No-Delete)
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_refund_item_identity_immutable_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'RefundItem rows are append-only and cannot be deleted'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId"
     OR NEW."orderId" IS DISTINCT FROM OLD."orderId"
     OR NEW."refundTransactionId" IS DISTINCT FROM OLD."refundTransactionId"
     OR NEW."orderItemId" IS DISTINCT FROM OLD."orderItemId"
     OR NEW."returnItemId" IS DISTINCT FROM OLD."returnItemId"
     OR NEW."quantity" IS DISTINCT FROM OLD."quantity"
     OR NEW."amount" IS DISTINCT FROM OLD."amount"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'RefundItem identity, quantity, amount, and createdAt are immutable after insertion'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "RefundItem_identity_immutable_trg"
  BEFORE UPDATE OR DELETE ON "RefundItem"
  FOR EACH ROW
  EXECUTE FUNCTION "oms_refund_item_identity_immutable_fn"();

-- =============================================================================
-- Trigger 3: RefundTransaction_recovery_reconcile_trg (Deferred Reconciliation)
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_refund_transaction_recovery_reconcile_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_workspace_id TEXT;
  v_tx_id TEXT;
  v_rt "RefundTransaction"%ROWTYPE;
  v_sum_amount NUMERIC(12, 2);
  v_sum_recovered NUMERIC(12, 2);
BEGIN
  IF TG_TABLE_NAME = 'RefundItem' THEN
    v_workspace_id := COALESCE(NEW."workspaceId", OLD."workspaceId");
    v_tx_id := COALESCE(NEW."refundTransactionId", OLD."refundTransactionId");
  ELSE
    v_workspace_id := NEW."workspaceId";
    v_tx_id := NEW."id";
  END IF;

  SELECT * INTO v_rt
  FROM "RefundTransaction"
  WHERE "workspaceId" = v_workspace_id
    AND "id" = v_tx_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent RefundTransaction % not found in workspace % during reconciliation', v_tx_id, v_workspace_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT
    COALESCE(SUM("amount"), 0)::numeric(12, 2),
    COALESCE(SUM("recoveredAmount"), 0)::numeric(12, 2)
  INTO v_sum_amount, v_sum_recovered
  FROM "RefundItem"
  WHERE "workspaceId" = v_rt."workspaceId"
    AND "refundTransactionId" = v_rt."id";

  IF v_rt."totalRefundAmount" <> v_sum_amount + v_rt."permittedHeaderAdjustmentAmount" THEN
    RAISE EXCEPTION 'RefundTransaction % totalRefundAmount (%) does not reconcile to SUM(RefundItem.amount) (%) + permittedHeaderAdjustmentAmount (%)',
      v_rt."id", v_rt."totalRefundAmount", v_sum_amount, v_rt."permittedHeaderAdjustmentAmount"
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_rt."recoveredAmount" <> v_sum_recovered + v_rt."recoveredHeaderAdjustmentAmount" THEN
    RAISE EXCEPTION 'RefundTransaction % recoveredAmount (%) does not reconcile to SUM(RefundItem.recoveredAmount) (%) + recoveredHeaderAdjustmentAmount (%)',
      v_rt."id", v_rt."recoveredAmount", v_sum_recovered, v_rt."recoveredHeaderAdjustmentAmount"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "RefundTransaction_recovery_reconcile_trg"
  AFTER INSERT OR UPDATE OR DELETE ON "RefundItem"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "oms_refund_transaction_recovery_reconcile_fn"();

CREATE CONSTRAINT TRIGGER "RefundTransaction_parent_recovery_reconcile_trg"
  AFTER INSERT OR UPDATE ON "RefundTransaction"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "oms_refund_transaction_recovery_reconcile_fn"();
