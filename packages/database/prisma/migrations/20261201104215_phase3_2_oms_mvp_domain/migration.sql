-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('AMAZON', 'FLIPKART', 'MEESHO');

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('CONNECTED', 'DISCONNECTED', 'ERROR', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "StockBucket" AS ENUM ('ON_HAND', 'DAMAGED', 'RESERVED', 'SAFETY_STOCK');

-- CreateEnum
CREATE TYPE "MovementSourceType" AS ENUM ('OPENING_STOCK', 'STOCK_RECEIPT', 'MANUAL_ADJUSTMENT', 'ORDER_RESERVE', 'RESERVATION_RELEASE', 'SHIPMENT_DISPATCH', 'DISPATCH_REVERSAL', 'RETURN_RESTOCK', 'RETURN_DAMAGED', 'RETURN_INSPECTION_REVERSAL', 'DAMAGE_CORRECTION', 'DAMAGE_WRITEOFF', 'SAFETY_STOCK_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'CONFIRMED', 'PROCESSING', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RTO');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('PREPAID', 'COD');

-- CreateEnum
CREATE TYPE "CodCollectionStatus" AS ENUM ('NOT_APPLICABLE', 'UNVERIFIED', 'PARTIALLY_COLLECTED', 'COLLECTED');

-- CreateEnum
CREATE TYPE "ShortageStatus" AS ENUM ('OPEN', 'PARTIALLY_RESOLVED', 'RESOLVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ShipmentInternalStatus" AS ENUM ('PENDING', 'PARTIALLY_PACKED', 'PACKED', 'READY_TO_DISPATCH', 'PARTIALLY_DISPATCHED', 'DISPATCHED', 'PARTIALLY_HANDED_OVER', 'IN_TRANSIT', 'DELIVERY_FAILED_AWAITING_RETRY', 'PARTIALLY_DELIVERED', 'DELIVERED', 'RTO_IN_PROGRESS', 'RTO_DELIVERED', 'MIXED_DELIVERED_AND_RTO', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ShipmentHandoverStatus" AS ENUM ('PENDING_HANDOVER', 'PARTIALLY_HANDED_OVER', 'HANDED_OVER', 'RETURNED_TO_SELLER');

-- CreateEnum
CREATE TYPE "DispatchEntryType" AS ENUM ('DISPATCH', 'REVERSAL');

-- CreateEnum
CREATE TYPE "SyncJobType" AS ENUM ('ORDER_SYNC', 'INVENTORY_PUSH', 'LISTING_SYNC', 'SHIPMENT_SYNC', 'TOKEN_REFRESH');

-- CreateEnum
CREATE TYPE "SyncJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WebhookResolutionStatus" AS ENUM ('RESOLVED', 'IGNORED', 'FAILED', 'UNRESOLVED_NO_DEDUP');

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "idempotencyKey" TEXT;

-- CreateTable
CREATE TABLE "MarketplaceAccount" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "displayName" TEXT NOT NULL,
    "externalSellerId" TEXT NOT NULL,
    "externalShopId" TEXT,
    "status" "AccountStatus" NOT NULL DEFAULT 'CONNECTED',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "syncEnabled" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "tokenRefreshLockOwner" TEXT,
    "tokenRefreshGeneration" INTEGER NOT NULL DEFAULT 0,
    "tokenRefreshExpiresAt" TIMESTAMP(3),
    "metadataJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceCredential" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "encryptedPayload" TEXT NOT NULL,
    "keyVersion" TEXT NOT NULL DEFAULT 'v1',
    "expiresAt" TIMESTAMP(3),
    "rotatedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "pincode" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Warehouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "brand" TEXT,
    "category" TEXT,
    "description" TEXT,
    "hsnCode" TEXT,
    "gstRate" DECIMAL(5,2),
    "status" "ProductStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "internalSku" TEXT NOT NULL,
    "title" TEXT,
    "attributesJson" JSONB,
    "barcode" TEXT,
    "weightGrams" INTEGER,
    "mrp" DECIMAL(12,2),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductCostHistory" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "costPrice" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "reason" TEXT,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductCostHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceListing" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "productVariantId" TEXT,
    "externalSku" TEXT NOT NULL,
    "externalListingId" TEXT,
    "externalProductId" TEXT,
    "listingTitle" TEXT,
    "listingStatus" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncedAt" TIMESTAMP(3),
    "rawPayloadJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryBalance" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "onHandQty" INTEGER NOT NULL DEFAULT 0,
    "damagedQty" INTEGER NOT NULL DEFAULT 0,
    "reservedQty" INTEGER NOT NULL DEFAULT 0,
    "safetyStockQty" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryBalance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "stockBucket" "StockBucket" NOT NULL,
    "qtyDelta" INTEGER NOT NULL,
    "beforeQty" INTEGER NOT NULL,
    "afterQty" INTEGER NOT NULL,
    "sourceEventType" "MovementSourceType" NOT NULL,
    "sourceEntityType" TEXT NOT NULL,
    "sourceEntityId" TEXT NOT NULL,
    "sourceEventId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "notes" TEXT,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryReservation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "inventoryBalanceId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "reservedQty" INTEGER NOT NULL,
    "releasedQty" INTEGER NOT NULL DEFAULT 0,
    "consumedQty" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryShortage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "productVariantId" TEXT NOT NULL,
    "shortageQty" INTEGER NOT NULL,
    "resolvedQty" INTEGER NOT NULL DEFAULT 0,
    "status" "ShortageStatus" NOT NULL DEFAULT 'OPEN',
    "idempotencyKey" TEXT NOT NULL,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryShortage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "externalOrderId" TEXT NOT NULL,
    "orderStatus" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "paymentMethod" "PaymentMethod" NOT NULL,
    "codCollectionStatus" "CodCollectionStatus" NOT NULL DEFAULT 'NOT_APPLICABLE',
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "subtotalAmount" DECIMAL(12,2) NOT NULL,
    "discountAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "shippingAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(12,2) NOT NULL,
    "codCollectedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "customerName" TEXT,
    "shippingAddressJson" JSONB,
    "orderedAt" TIMESTAMP(3) NOT NULL,
    "rawPayloadJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "productVariantId" TEXT,
    "externalLineKey" TEXT NOT NULL,
    "externalSku" TEXT NOT NULL,
    "title" TEXT,
    "quantity" INTEGER NOT NULL,
    "cancelledQty" INTEGER NOT NULL DEFAULT 0,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "discountAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL(12,2) NOT NULL,
    "estimatedUnitCostSnapshot" DECIMAL(12,2),
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "rawPayloadJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shipment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "externalShipmentId" TEXT,
    "internalStatus" "ShipmentInternalStatus" NOT NULL DEFAULT 'PENDING',
    "handoverStatus" "ShipmentHandoverStatus" NOT NULL DEFAULT 'PENDING_HANDOVER',
    "carrierName" TEXT,
    "awbNumber" TEXT,
    "trackingUrl" TEXT,
    "labelUrl" TEXT,
    "weightKg" DECIMAL(10,3),
    "lengthCm" DECIMAL(10,2),
    "widthCm" DECIMAL(10,2),
    "heightCm" DECIMAL(10,2),
    "dispatchedAt" TIMESTAMP(3),
    "handedOverAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "rtoInitiatedAt" TIMESTAMP(3),
    "rtoReceivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Shipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "allocatedQty" INTEGER NOT NULL,
    "packedQty" INTEGER NOT NULL DEFAULT 0,
    "dispatchedQty" INTEGER NOT NULL DEFAULT 0,
    "handedOverQty" INTEGER NOT NULL DEFAULT 0,
    "cancelledQty" INTEGER NOT NULL DEFAULT 0,
    "deliveredQty" INTEGER NOT NULL DEFAULT 0,
    "deliveryFailedQty" INTEGER NOT NULL DEFAULT 0,
    "rtoInitiatedQty" INTEGER NOT NULL DEFAULT 0,
    "rtoReceivedQty" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShipmentItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShipmentDispatchItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "shipmentId" TEXT NOT NULL,
    "shipmentItemId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "entryType" "DispatchEntryType" NOT NULL,
    "parentDispatchItemId" TEXT,
    "dispatchEventId" TEXT NOT NULL,
    "dispatchSequence" INTEGER NOT NULL,
    "dispatchQty" INTEGER NOT NULL,
    "dispatchUnitCostSnapshot" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "reservationAllocationsJson" JSONB NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShipmentDispatchItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketplaceSyncJob" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "jobType" "SyncJobType" NOT NULL,
    "status" "SyncJobStatus" NOT NULL DEFAULT 'QUEUED',
    "payloadJson" JSONB,
    "idempotencyKey" TEXT,
    "lockedBy" TEXT,
    "leaseGeneration" INTEGER NOT NULL DEFAULT 0,
    "leaseExpiresAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "scheduledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplaceSyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "marketplaceAccountId" TEXT,
    "channel" "Channel" NOT NULL,
    "eventType" TEXT NOT NULL,
    "externalEventId" TEXT,
    "dedupKey" TEXT NOT NULL,
    "resolutionStatus" "WebhookResolutionStatus" NOT NULL,
    "signatureVerified" BOOLEAN NOT NULL DEFAULT false,
    "headersJson" JSONB,
    "payloadJson" JSONB NOT NULL,
    "errorMessage" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MarketplaceAccount_workspaceId_status_isActive_idx" ON "MarketplaceAccount"("workspaceId", "status", "isActive");

-- CreateIndex
CREATE INDEX "MarketplaceAccount_channel_externalSellerId_idx" ON "MarketplaceAccount"("channel", "externalSellerId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceAccount_workspaceId_id_key" ON "MarketplaceAccount"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceAccount_workspaceId_channel_externalSellerId_key" ON "MarketplaceAccount"("workspaceId", "channel", "externalSellerId");

-- CreateIndex
CREATE INDEX "MarketplaceCredential_workspaceId_marketplaceAccountId_idx" ON "MarketplaceCredential"("workspaceId", "marketplaceAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceCredential_workspaceId_id_key" ON "MarketplaceCredential"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceCredential_marketplaceAccountId_version_key" ON "MarketplaceCredential"("marketplaceAccountId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_workspaceId_key" ON "Warehouse"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_workspaceId_id_key" ON "Warehouse"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_workspaceId_code_key" ON "Warehouse"("workspaceId", "code");

-- CreateIndex
CREATE INDEX "Product_workspaceId_status_idx" ON "Product"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Product_workspaceId_id_key" ON "Product"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "ProductVariant_workspaceId_productId_idx" ON "ProductVariant"("workspaceId", "productId");

-- CreateIndex
CREATE INDEX "ProductVariant_workspaceId_barcode_idx" ON "ProductVariant"("workspaceId", "barcode");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_workspaceId_id_key" ON "ProductVariant"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_workspaceId_internalSku_key" ON "ProductVariant"("workspaceId", "internalSku");

-- CreateIndex
CREATE INDEX "ProductCostHistory_workspaceId_productVariantId_effectiveFr_idx" ON "ProductCostHistory"("workspaceId", "productVariantId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCostHistory_workspaceId_id_key" ON "ProductCostHistory"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "MarketplaceListing_workspaceId_productVariantId_idx" ON "MarketplaceListing"("workspaceId", "productVariantId");

-- CreateIndex
CREATE INDEX "MarketplaceListing_workspaceId_marketplaceAccountId_idx" ON "MarketplaceListing"("workspaceId", "marketplaceAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceListing_workspaceId_id_key" ON "MarketplaceListing"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceListing_marketplaceAccountId_externalSku_key" ON "MarketplaceListing"("marketplaceAccountId", "externalSku");

-- CreateIndex
CREATE INDEX "InventoryBalance_workspaceId_productVariantId_idx" ON "InventoryBalance"("workspaceId", "productVariantId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryBalance_workspaceId_id_key" ON "InventoryBalance"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryBalance_warehouseId_productVariantId_key" ON "InventoryBalance"("warehouseId", "productVariantId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryMovement_idempotencyKey_key" ON "InventoryMovement"("idempotencyKey");

-- CreateIndex
CREATE INDEX "InventoryMovement_workspaceId_warehouseId_productVariantId__idx" ON "InventoryMovement"("workspaceId", "warehouseId", "productVariantId", "stockBucket", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_workspaceId_sourceEntityType_sourceEntity_idx" ON "InventoryMovement"("workspaceId", "sourceEntityType", "sourceEntityId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryMovement_workspaceId_id_key" ON "InventoryMovement"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryReservation_idempotencyKey_key" ON "InventoryReservation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "InventoryReservation_workspaceId_orderItemId_createdAt_id_idx" ON "InventoryReservation"("workspaceId", "orderItemId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "InventoryReservation_workspaceId_inventoryBalanceId_idx" ON "InventoryReservation"("workspaceId", "inventoryBalanceId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryReservation_workspaceId_id_key" ON "InventoryReservation"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryShortage_orderItemId_key" ON "InventoryShortage"("orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryShortage_idempotencyKey_key" ON "InventoryShortage"("idempotencyKey");

-- CreateIndex
CREATE INDEX "InventoryShortage_workspaceId_productVariantId_status_detec_idx" ON "InventoryShortage"("workspaceId", "productVariantId", "status", "detectedAt", "id");

-- CreateIndex
CREATE INDEX "InventoryShortage_workspaceId_orderId_idx" ON "InventoryShortage"("workspaceId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryShortage_workspaceId_id_key" ON "InventoryShortage"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "Order_workspaceId_orderedAt_idx" ON "Order"("workspaceId", "orderedAt");

-- CreateIndex
CREATE INDEX "Order_workspaceId_orderStatus_orderedAt_idx" ON "Order"("workspaceId", "orderStatus", "orderedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_workspaceId_id_key" ON "Order"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Order_marketplaceAccountId_externalOrderId_key" ON "Order"("marketplaceAccountId", "externalOrderId");

-- CreateIndex
CREATE INDEX "OrderItem_workspaceId_productVariantId_idx" ON "OrderItem"("workspaceId", "productVariantId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderItem_workspaceId_id_key" ON "OrderItem"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "OrderItem_orderId_externalLineKey_key" ON "OrderItem"("orderId", "externalLineKey");

-- CreateIndex
CREATE INDEX "Shipment_workspaceId_orderId_idx" ON "Shipment"("workspaceId", "orderId");

-- CreateIndex
CREATE INDEX "Shipment_workspaceId_internalStatus_idx" ON "Shipment"("workspaceId", "internalStatus");

-- CreateIndex
CREATE INDEX "Shipment_workspaceId_awbNumber_idx" ON "Shipment"("workspaceId", "awbNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_workspaceId_id_key" ON "Shipment"("workspaceId", "id");

-- CreateIndex
CREATE INDEX "ShipmentItem_workspaceId_orderItemId_idx" ON "ShipmentItem"("workspaceId", "orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentItem_workspaceId_id_key" ON "ShipmentItem"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentItem_shipmentId_orderItemId_key" ON "ShipmentItem"("shipmentId", "orderItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentDispatchItem_idempotencyKey_key" ON "ShipmentDispatchItem"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ShipmentDispatchItem_workspaceId_shipmentId_idx" ON "ShipmentDispatchItem"("workspaceId", "shipmentId");

-- CreateIndex
CREATE INDEX "ShipmentDispatchItem_workspaceId_shipmentItemId_dispatchedA_idx" ON "ShipmentDispatchItem"("workspaceId", "shipmentItemId", "dispatchedAt");

-- CreateIndex
CREATE INDEX "ShipmentDispatchItem_workspaceId_parentDispatchItemId_idx" ON "ShipmentDispatchItem"("workspaceId", "parentDispatchItemId");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentDispatchItem_workspaceId_id_key" ON "ShipmentDispatchItem"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmentDispatchItem_shipmentItemId_dispatchSequence_key" ON "ShipmentDispatchItem"("shipmentItemId", "dispatchSequence");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceSyncJob_idempotencyKey_key" ON "MarketplaceSyncJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX "MarketplaceSyncJob_status_scheduledAt_idx" ON "MarketplaceSyncJob"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "MarketplaceSyncJob_workspaceId_marketplaceAccountId_jobType_idx" ON "MarketplaceSyncJob"("workspaceId", "marketplaceAccountId", "jobType", "status");

-- CreateIndex
CREATE UNIQUE INDEX "MarketplaceSyncJob_workspaceId_id_key" ON "MarketplaceSyncJob"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEvent_dedupKey_key" ON "WebhookEvent"("dedupKey");

-- CreateIndex
CREATE INDEX "WebhookEvent_workspaceId_channel_resolutionStatus_receivedA_idx" ON "WebhookEvent"("workspaceId", "channel", "resolutionStatus", "receivedAt");

-- CreateIndex
CREATE INDEX "WebhookEvent_marketplaceAccountId_receivedAt_idx" ON "WebhookEvent"("marketplaceAccountId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_idempotencyKey_key" ON "AuditLog"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_resource_resourceId_idx" ON "AuditLog"("workspaceId", "resource", "resourceId");

-- AddForeignKey
ALTER TABLE "MarketplaceAccount" ADD CONSTRAINT "MarketplaceAccount_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceCredential" ADD CONSTRAINT "MarketplaceCredential_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Warehouse" ADD CONSTRAINT "Warehouse_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_workspaceId_productId_fkey" FOREIGN KEY ("workspaceId", "productId") REFERENCES "Product"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCostHistory" ADD CONSTRAINT "ProductCostHistory_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductCostHistory" ADD CONSTRAINT "ProductCostHistory_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceListing" ADD CONSTRAINT "MarketplaceListing_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryBalance" ADD CONSTRAINT "InventoryBalance_workspaceId_warehouseId_fkey" FOREIGN KEY ("workspaceId", "warehouseId") REFERENCES "Warehouse"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryBalance" ADD CONSTRAINT "InventoryBalance_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_workspaceId_warehouseId_fkey" FOREIGN KEY ("workspaceId", "warehouseId") REFERENCES "Warehouse"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_workspaceId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "orderItemId") REFERENCES "OrderItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_workspaceId_inventoryBalanceId_fkey" FOREIGN KEY ("workspaceId", "inventoryBalanceId") REFERENCES "InventoryBalance"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_workspaceId_warehouseId_fkey" FOREIGN KEY ("workspaceId", "warehouseId") REFERENCES "Warehouse"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryShortage" ADD CONSTRAINT "InventoryShortage_workspaceId_orderId_fkey" FOREIGN KEY ("workspaceId", "orderId") REFERENCES "Order"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryShortage" ADD CONSTRAINT "InventoryShortage_workspaceId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "orderItemId") REFERENCES "OrderItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryShortage" ADD CONSTRAINT "InventoryShortage_workspaceId_warehouseId_fkey" FOREIGN KEY ("workspaceId", "warehouseId") REFERENCES "Warehouse"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryShortage" ADD CONSTRAINT "InventoryShortage_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_workspaceId_orderId_fkey" FOREIGN KEY ("workspaceId", "orderId") REFERENCES "Order"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_workspaceId_productVariantId_fkey" FOREIGN KEY ("workspaceId", "productVariantId") REFERENCES "ProductVariant"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_workspaceId_orderId_fkey" FOREIGN KEY ("workspaceId", "orderId") REFERENCES "Order"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Shipment" ADD CONSTRAINT "Shipment_workspaceId_warehouseId_fkey" FOREIGN KEY ("workspaceId", "warehouseId") REFERENCES "Warehouse"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentItem" ADD CONSTRAINT "ShipmentItem_workspaceId_shipmentId_fkey" FOREIGN KEY ("workspaceId", "shipmentId") REFERENCES "Shipment"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentItem" ADD CONSTRAINT "ShipmentItem_workspaceId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "orderItemId") REFERENCES "OrderItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentDispatchItem" ADD CONSTRAINT "ShipmentDispatchItem_workspaceId_shipmentId_fkey" FOREIGN KEY ("workspaceId", "shipmentId") REFERENCES "Shipment"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentDispatchItem" ADD CONSTRAINT "ShipmentDispatchItem_workspaceId_shipmentItemId_fkey" FOREIGN KEY ("workspaceId", "shipmentItemId") REFERENCES "ShipmentItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentDispatchItem" ADD CONSTRAINT "ShipmentDispatchItem_workspaceId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "orderItemId") REFERENCES "OrderItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShipmentDispatchItem" ADD CONSTRAINT "ShipmentDispatchItem_workspaceId_parentDispatchItemId_fkey" FOREIGN KEY ("workspaceId", "parentDispatchItemId") REFERENCES "ShipmentDispatchItem"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketplaceSyncJob" ADD CONSTRAINT "MarketplaceSyncJob_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookEvent" ADD CONSTRAINT "WebhookEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookEvent" ADD CONSTRAINT "WebhookEvent_marketplaceAccountId_fkey" FOREIGN KEY ("marketplaceAccountId") REFERENCES "MarketplaceAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =============================================================================
-- Phase 3.2 Reviewed PostgreSQL Partial Indexes & CHECK Constraints
-- =============================================================================

-- Filtered Partial Unique Indexes (6)
CREATE UNIQUE INDEX "MarketplaceCredential_active_account_key"
  ON "MarketplaceCredential" ("marketplaceAccountId")
  WHERE "isActive" = true;

CREATE UNIQUE INDEX "ProductCostHistory_active_variant_cost_key"
  ON "ProductCostHistory" ("productVariantId")
  WHERE "effectiveTo" IS NULL;

CREATE UNIQUE INDEX "MarketplaceListing_account_external_listing_key"
  ON "MarketplaceListing" ("marketplaceAccountId", "externalListingId")
  WHERE "externalListingId" IS NOT NULL;

CREATE UNIQUE INDEX "Shipment_order_external_shipment_key"
  ON "Shipment" ("orderId", "externalShipmentId")
  WHERE "externalShipmentId" IS NOT NULL;

CREATE UNIQUE INDEX "MarketplaceSyncJob_active_account_job_key"
  ON "MarketplaceSyncJob" ("marketplaceAccountId", "jobType")
  WHERE "status" IN ('QUEUED', 'RUNNING');

CREATE UNIQUE INDEX "WebhookEvent_resolved_account_event_key"
  ON "WebhookEvent" ("marketplaceAccountId", "eventType", "externalEventId")
  WHERE "marketplaceAccountId" IS NOT NULL
    AND "externalEventId" IS NOT NULL
    AND "resolutionStatus" <> 'UNRESOLVED_NO_DEDUP';

-- Functional Expression Index (Option B Approved: Delivery & Handover Corrections)
CREATE INDEX "AuditLog_delivery_target_idx"
  ON "AuditLog" (("metadata"->>'targetAuditLogId'))
  WHERE "action" IN ('DELIVERY_CORRECTED', 'CARRIER_HANDOVER_CORRECTED');

-- CHECK Constraints: MarketplaceAccount & MarketplaceCredential
ALTER TABLE "MarketplaceAccount"
  ADD CONSTRAINT "MarketplaceAccount_tokenRefreshGen_nonneg_chk" CHECK ("tokenRefreshGeneration" >= 0);

ALTER TABLE "MarketplaceCredential"
  ADD CONSTRAINT "MarketplaceCredential_version_pos_chk" CHECK ("version" >= 1),
  ADD CONSTRAINT "MarketplaceCredential_payload_nonempty_chk" CHECK (char_length("encryptedPayload") > 0),
  ADD CONSTRAINT "MarketplaceCredential_keyVersion_nonempty_chk" CHECK (char_length("keyVersion") > 0);

-- CHECK Constraints: Product, ProductVariant & ProductCostHistory
ALTER TABLE "Product"
  ADD CONSTRAINT "Product_gstRate_range_chk" CHECK ("gstRate" IS NULL OR ("gstRate" >= 0 AND "gstRate" <= 100));

ALTER TABLE "ProductVariant"
  ADD CONSTRAINT "ProductVariant_weightGrams_nonneg_chk" CHECK ("weightGrams" IS NULL OR "weightGrams" >= 0),
  ADD CONSTRAINT "ProductVariant_mrp_nonneg_chk" CHECK ("mrp" IS NULL OR "mrp" >= 0);

ALTER TABLE "ProductCostHistory"
  ADD CONSTRAINT "ProductCostHistory_costPrice_nonneg_chk" CHECK ("costPrice" >= 0),
  ADD CONSTRAINT "ProductCostHistory_effective_range_chk" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom"),
  ADD CONSTRAINT "ProductCostHistory_currency_chk" CHECK ("currency" = 'INR');

-- CHECK Constraints: InventoryBalance, InventoryMovement, InventoryReservation, InventoryShortage
ALTER TABLE "InventoryBalance"
  ADD CONSTRAINT "InventoryBalance_onHandQty_nonneg_chk" CHECK ("onHandQty" >= 0),
  ADD CONSTRAINT "InventoryBalance_damagedQty_nonneg_chk" CHECK ("damagedQty" >= 0),
  ADD CONSTRAINT "InventoryBalance_reservedQty_nonneg_chk" CHECK ("reservedQty" >= 0),
  ADD CONSTRAINT "InventoryBalance_safetyStockQty_nonneg_chk" CHECK ("safetyStockQty" >= 0),
  ADD CONSTRAINT "InventoryBalance_damaged_lte_onHand_chk" CHECK ("damagedQty" <= "onHandQty");

ALTER TABLE "InventoryMovement"
  ADD CONSTRAINT "InventoryMovement_qtyDelta_nonzero_chk" CHECK ("qtyDelta" <> 0),
  ADD CONSTRAINT "InventoryMovement_beforeQty_nonneg_chk" CHECK ("beforeQty" >= 0),
  ADD CONSTRAINT "InventoryMovement_afterQty_nonneg_chk" CHECK ("afterQty" >= 0),
  ADD CONSTRAINT "InventoryMovement_after_eq_before_delta_chk" CHECK ("afterQty" = "beforeQty" + "qtyDelta");

ALTER TABLE "InventoryReservation"
  ADD CONSTRAINT "InventoryReservation_reservedQty_pos_chk" CHECK ("reservedQty" > 0),
  ADD CONSTRAINT "InventoryReservation_releasedQty_nonneg_chk" CHECK ("releasedQty" >= 0),
  ADD CONSTRAINT "InventoryReservation_consumedQty_nonneg_chk" CHECK ("consumedQty" >= 0),
  ADD CONSTRAINT "InventoryReservation_rel_cons_lte_res_chk" CHECK ("releasedQty" + "consumedQty" <= "reservedQty");

ALTER TABLE "InventoryShortage"
  ADD CONSTRAINT "InventoryShortage_shortageQty_pos_chk" CHECK ("shortageQty" > 0),
  ADD CONSTRAINT "InventoryShortage_resolvedQty_nonneg_chk" CHECK ("resolvedQty" >= 0),
  ADD CONSTRAINT "InventoryShortage_resolved_lte_shortage_chk" CHECK ("resolvedQty" <= "shortageQty");

-- CHECK Constraints: Order, OrderItem, Shipment, ShipmentItem, ShipmentDispatchItem
ALTER TABLE "Order"
  ADD CONSTRAINT "Order_amounts_nonneg_chk" CHECK (
    "subtotalAmount" >= 0
    AND "discountAmount" >= 0
    AND "taxAmount" >= 0
    AND "shippingAmount" >= 0
    AND "totalAmount" >= 0
    AND "codCollectedAmount" >= 0
  ),
  ADD CONSTRAINT "Order_currency_chk" CHECK ("currency" = 'INR'),
  ADD CONSTRAINT "Order_prepaid_cod_status_chk" CHECK ("paymentMethod" <> 'PREPAID' OR "codCollectionStatus" = 'NOT_APPLICABLE');

ALTER TABLE "OrderItem"
  ADD CONSTRAINT "OrderItem_quantity_pos_chk" CHECK ("quantity" > 0),
  ADD CONSTRAINT "OrderItem_cancelledQty_bounds_chk" CHECK ("cancelledQty" >= 0 AND "cancelledQty" <= "quantity"),
  ADD CONSTRAINT "OrderItem_amounts_nonneg_chk" CHECK (
    "unitPrice" >= 0
    AND "discountAmount" >= 0
    AND "taxAmount" >= 0
    AND "lineTotal" >= 0
    AND ("estimatedUnitCostSnapshot" IS NULL OR "estimatedUnitCostSnapshot" >= 0)
  ),
  ADD CONSTRAINT "OrderItem_currency_chk" CHECK ("currency" = 'INR');

ALTER TABLE "Shipment"
  ADD CONSTRAINT "Shipment_weight_dimensions_nonneg_chk" CHECK (
    ("weightKg" IS NULL OR "weightKg" >= 0)
    AND ("lengthCm" IS NULL OR "lengthCm" >= 0)
    AND ("widthCm" IS NULL OR "widthCm" >= 0)
    AND ("heightCm" IS NULL OR "heightCm" >= 0)
  );

ALTER TABLE "ShipmentItem"
  ADD CONSTRAINT "ShipmentItem_allocatedQty_pos_chk" CHECK ("allocatedQty" > 0),
  ADD CONSTRAINT "ShipmentItem_counters_nonneg_chk" CHECK (
    "packedQty" >= 0
    AND "dispatchedQty" >= 0
    AND "handedOverQty" >= 0
    AND "cancelledQty" >= 0
    AND "deliveredQty" >= 0
    AND "deliveryFailedQty" >= 0
    AND "rtoInitiatedQty" >= 0
    AND "rtoReceivedQty" >= 0
  ),
  ADD CONSTRAINT "ShipmentItem_packed_bounds_chk" CHECK ("packedQty" <= "allocatedQty" - "cancelledQty"),
  ADD CONSTRAINT "ShipmentItem_dispatched_lte_packed_chk" CHECK ("dispatchedQty" <= "packedQty"),
  ADD CONSTRAINT "ShipmentItem_handedOver_lte_dispatched_chk" CHECK ("handedOverQty" <= "dispatchedQty"),
  ADD CONSTRAINT "ShipmentItem_cancelled_bounds_chk" CHECK ("cancelledQty" <= "allocatedQty" - "dispatchedQty"),
  ADD CONSTRAINT "ShipmentItem_outcomes_lte_handedOver_chk" CHECK ("deliveredQty" + "deliveryFailedQty" + "rtoInitiatedQty" <= "handedOverQty"),
  ADD CONSTRAINT "ShipmentItem_rtoReceived_lte_initiated_chk" CHECK ("rtoReceivedQty" <= "rtoInitiatedQty");

ALTER TABLE "ShipmentDispatchItem"
  ADD CONSTRAINT "ShipmentDispatchItem_dispatchQty_pos_chk" CHECK ("dispatchQty" > 0),
  ADD CONSTRAINT "ShipmentDispatchItem_dispatchSeq_pos_chk" CHECK ("dispatchSequence" >= 1),
  ADD CONSTRAINT "ShipmentDispatchItem_unitCost_nonneg_chk" CHECK ("dispatchUnitCostSnapshot" >= 0),
  ADD CONSTRAINT "ShipmentDispatchItem_currency_chk" CHECK ("currency" = 'INR'),
  ADD CONSTRAINT "ShipmentDispatchItem_parent_not_self_chk" CHECK ("parentDispatchItemId" IS NULL OR "parentDispatchItemId" <> "id"),
  ADD CONSTRAINT "ShipmentDispatchItem_entry_parent_chk" CHECK (
    ("entryType" = 'DISPATCH' AND "parentDispatchItemId" IS NULL)
    OR ("entryType" = 'REVERSAL' AND "parentDispatchItemId" IS NOT NULL)
  );

-- CHECK Constraints: MarketplaceSyncJob & WebhookEvent
ALTER TABLE "MarketplaceSyncJob"
  ADD CONSTRAINT "MarketplaceSyncJob_leaseGen_nonneg_chk" CHECK ("leaseGeneration" >= 0),
  ADD CONSTRAINT "MarketplaceSyncJob_attempts_bounds_chk" CHECK ("attempts" >= 0 AND "maxAttempts" >= 1 AND "attempts" <= "maxAttempts");

ALTER TABLE "WebhookEvent"
  ADD CONSTRAINT "WebhookEvent_account_requires_ws_chk" CHECK ("marketplaceAccountId" IS NULL OR "workspaceId" IS NOT NULL),
  ADD CONSTRAINT "WebhookEvent_unresolved_isolation_chk" CHECK (
    "resolutionStatus" <> 'UNRESOLVED_NO_DEDUP'
    OR ("workspaceId" IS NULL AND "marketplaceAccountId" IS NULL AND "dedupKey" LIKE 'unmerged:%')
  );

