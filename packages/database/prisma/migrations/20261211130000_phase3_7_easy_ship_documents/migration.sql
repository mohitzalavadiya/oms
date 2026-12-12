-- Depends on: 20261211120000_phase3_7_easy_ship_schedule
-- CreateEnum
CREATE TYPE "EasyShipDocumentState" AS ENUM (
  'CLAIMED',
  'FEED_DOCUMENT_CREATED',
  'FEED_UPLOADED',
  'FEED_SUBMITTED',
  'FEED_PROCESSING',
  'DOCUMENT_AVAILABLE',
  'FAILED_RETRYABLE',
  'FAILED_PERMANENT',
  'MANUAL_REVIEW_REQUIRED',
  'EXPIRED_DELETED'
);

-- CreateTable
CREATE TABLE "AmazonEasyShipDocument" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "scheduleId" TEXT NOT NULL,
  "marketplaceAccountId" TEXT NOT NULL,
  "documentType" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestFingerprint" TEXT NOT NULL,
  "state" "EasyShipDocumentState" NOT NULL DEFAULT 'CLAIMED',
  "attemptVersion" INTEGER NOT NULL DEFAULT 1,
  "leaseOwner" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "amazonFeedDocumentId" TEXT,
  "amazonFeedId" TEXT,
  "resultFeedDocumentId" TEXT,
  "storageBucket" TEXT,
  "storagePath" TEXT,
  "pollAttemptCount" INTEGER NOT NULL DEFAULT 0,
  "nextPollAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "deletedAt" TIMESTAMP(3),
  "lastErrorCode" TEXT,
  "lastErrorMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AmazonEasyShipDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AmazonEasyShipDocument_workspaceId_scheduleId_documentType_key"
  ON "AmazonEasyShipDocument"("workspaceId", "scheduleId", "documentType");

-- CreateIndex
CREATE UNIQUE INDEX "AmazonEasyShipDocument_workspaceId_idempotencyKey_key"
  ON "AmazonEasyShipDocument"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "AmazonEasyShipDocument_workspaceId_state_expiresAt_idx"
  ON "AmazonEasyShipDocument"("workspaceId", "state", "expiresAt");

-- AddForeignKey
ALTER TABLE "AmazonEasyShipDocument"
  ADD CONSTRAINT "AmazonEasyShipDocument_scheduleId_fkey"
  FOREIGN KEY ("scheduleId") REFERENCES "AmazonEasyShipSchedule"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
