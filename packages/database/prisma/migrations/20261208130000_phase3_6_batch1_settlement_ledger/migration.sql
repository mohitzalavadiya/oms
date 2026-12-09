-- CreateEnum
CREATE TYPE "SettlementProfileStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "SettlementImportFileFormat" AS ENUM ('CSV', 'XLSX');

-- CreateEnum
CREATE TYPE "SettlementImportStatus" AS ENUM ('PREVIEWED', 'COMMITTED', 'FAILED');

-- CreateEnum
CREATE TYPE "SettlementBatchStatus" AS ENUM ('OPEN', 'PARTIALLY_RECONCILED', 'RECONCILED', 'DISPUTED', 'VOID');

-- CreateEnum
CREATE TYPE "FinancialTransactionType" AS ENUM ('ORDER_SALE', 'SHIPPING_CREDIT', 'TAX_CREDIT', 'COMPENSATION', 'ADJUSTMENT_CREDIT', 'COMMISSION', 'CLOSING_FEE', 'SHIPPING_FEE', 'REVERSE_SHIPPING_FEE', 'REFUND_DEDUCTION', 'RTO_DEDUCTION', 'PENALTY', 'ADJUSTMENT_DEBIT', 'TAX_WITHHOLDING_TCS', 'TAX_WITHHOLDING_TDS');

-- CreateEnum
CREATE TYPE "FinancialTransactionStatus" AS ENUM ('PENDING', 'POSTED', 'SETTLED', 'DUPLICATE', 'VOID');

-- CreateEnum
CREATE TYPE "FinancialMatchStatus" AS ENUM ('UNMATCHED', 'AUTO_MATCHED', 'MANUAL_MATCHED', 'NOT_APPLICABLE', 'DISPUTED');

-- CreateEnum
CREATE TYPE "BankPayoutVerificationLevel" AS ENUM ('SELLER_REPORTED', 'EVIDENCE_ATTACHED', 'BANK_VERIFIED');

-- CreateEnum
CREATE TYPE "BankReconciliationMatchStatus" AS ENUM ('ACTIVE', 'REVERSED');

-- CreateEnum
CREATE TYPE "ReconciliationDiscrepancyCategory" AS ENUM ('UNMATCHED_ORDER', 'MISSING_SETTLEMENT', 'FEE_VARIANCE', 'REFUND_MISMATCH', 'OVERPAYMENT', 'UNDERPAYMENT', 'COD_UNVERIFIED', 'DUPLICATE_CONFLICT');

-- CreateEnum
CREATE TYPE "ReconciliationDiscrepancyStatus" AS ENUM ('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'WRITTEN_OFF', 'DISPUTED');

-- CreateTable
CREATE TABLE "SettlementImportProfile" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "profileName" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "fileFormat" "SettlementImportFileFormat" NOT NULL DEFAULT 'CSV',
    "columnMappingJson" JSONB NOT NULL,
    "transactionTypeMappingJson" JSONB NOT NULL,
    "signConventionJson" JSONB NOT NULL,
    "requiredFieldsJson" JSONB NOT NULL,
    "status" "SettlementProfileStatus" NOT NULL DEFAULT 'ACTIVE',
    "idempotencyKey" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SettlementImportProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementImportBatch" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "importProfileId" TEXT NOT NULL,
    "importProfileVersion" INTEGER NOT NULL,
    "mappingSnapshotJson" JSONB NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileMimeType" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "fileSha256" TEXT NOT NULL,
    "storageBucket" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "status" "SettlementImportStatus" NOT NULL DEFAULT 'PREVIEWED',
    "totalRows" INTEGER NOT NULL DEFAULT 0,
    "importedRows" INTEGER NOT NULL DEFAULT 0,
    "duplicateRows" INTEGER NOT NULL DEFAULT 0,
    "quarantinedRows" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SettlementImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementBatch" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "importBatchId" TEXT,
    "externalSettlementId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "settlementDate" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "grossCreditsAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "totalDeductionsAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "expectedPayableAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" "SettlementBatchStatus" NOT NULL DEFAULT 'OPEN',
    "idempotencyKey" TEXT NOT NULL,
    "reconciledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SettlementBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialTransaction" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "settlementBatchId" TEXT,
    "importBatchId" TEXT,
    "orderId" TEXT,
    "orderItemId" TEXT,
    "refundTransactionId" TEXT,
    "reversedTransactionId" TEXT,
    "externalTransactionId" TEXT,
    "externalOrderId" TEXT,
    "externalRefundId" TEXT,
    "transactionType" "FinancialTransactionType" NOT NULL,
    "status" "FinancialTransactionStatus" NOT NULL DEFAULT 'POSTED',
    "matchStatus" "FinancialMatchStatus" NOT NULL DEFAULT 'UNMATCHED',
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "rawRowJson" JSONB NOT NULL,
    "rowHash" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankPayout" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "utrNumber" TEXT NOT NULL,
    "bankAccountLast4" TEXT,
    "amountReceived" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "verificationLevel" "BankPayoutVerificationLevel" NOT NULL DEFAULT 'SELLER_REPORTED',
    "evidenceBucket" TEXT,
    "evidencePath" TEXT,
    "notes" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankPayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankReconciliationMatch" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "settlementBatchId" TEXT NOT NULL,
    "bankPayoutId" TEXT NOT NULL,
    "allocationSequence" INTEGER NOT NULL,
    "matchedAmount" DECIMAL(12,2) NOT NULL,
    "status" "BankReconciliationMatchStatus" NOT NULL DEFAULT 'ACTIVE',
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "matchedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankReconciliationMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReconciliationDiscrepancy" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "marketplaceAccountId" TEXT NOT NULL,
    "settlementBatchId" TEXT,
    "financialTransactionId" TEXT,
    "orderId" TEXT,
    "refundTransactionId" TEXT,
    "category" "ReconciliationDiscrepancyCategory" NOT NULL,
    "expectedAmount" DECIMAL(12,2) NOT NULL,
    "actualAmount" DECIMAL(12,2) NOT NULL,
    "varianceAmount" DECIMAL(12,2) NOT NULL,
    "status" "ReconciliationDiscrepancyStatus" NOT NULL DEFAULT 'OPEN',
    "resolutionType" TEXT,
    "resolutionNotes" TEXT,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReconciliationDiscrepancy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SettlementImportProfile_workspaceId_marketplaceAccountId_st_idx" ON "SettlementImportProfile"("workspaceId", "marketplaceAccountId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportProfile_workspaceId_id_key" ON "SettlementImportProfile"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportProfile_workspaceId_marketplaceAccountId_id_key" ON "SettlementImportProfile"("workspaceId", "marketplaceAccountId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportProfile_workspaceId_marketplaceAccountId_pr_key" ON "SettlementImportProfile"("workspaceId", "marketplaceAccountId", "profileName", "version");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportProfile_workspaceId_idempotencyKey_key" ON "SettlementImportProfile"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "SettlementImportBatch_workspaceId_marketplaceAccountId_stat_idx" ON "SettlementImportBatch"("workspaceId", "marketplaceAccountId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportBatch_workspaceId_id_key" ON "SettlementImportBatch"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportBatch_workspaceId_marketplaceAccountId_id_key" ON "SettlementImportBatch"("workspaceId", "marketplaceAccountId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportBatch_workspaceId_idempotencyKey_key" ON "SettlementImportBatch"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementImportBatch_workspaceId_marketplaceAccountId_file_key" ON "SettlementImportBatch"("workspaceId", "marketplaceAccountId", "fileSha256", "importProfileId");

-- CreateIndex
CREATE INDEX "SettlementBatch_workspaceId_marketplaceAccountId_status_set_idx" ON "SettlementBatch"("workspaceId", "marketplaceAccountId", "status", "settlementDate");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementBatch_workspaceId_id_key" ON "SettlementBatch"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementBatch_workspaceId_marketplaceAccountId_id_key" ON "SettlementBatch"("workspaceId", "marketplaceAccountId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementBatch_workspaceId_marketplaceAccountId_externalSe_key" ON "SettlementBatch"("workspaceId", "marketplaceAccountId", "externalSettlementId");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementBatch_workspaceId_idempotencyKey_key" ON "SettlementBatch"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "FinancialTransaction_workspaceId_marketplaceAccountId_settl_idx" ON "FinancialTransaction"("workspaceId", "marketplaceAccountId", "settlementBatchId", "status");

-- CreateIndex
CREATE INDEX "FinancialTransaction_workspaceId_orderId_idx" ON "FinancialTransaction"("workspaceId", "orderId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_workspaceId_refundTransactionId_idx" ON "FinancialTransaction"("workspaceId", "refundTransactionId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_workspaceId_matchStatus_idx" ON "FinancialTransaction"("workspaceId", "matchStatus");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialTransaction_workspaceId_id_key" ON "FinancialTransaction"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialTransaction_workspaceId_idempotencyKey_key" ON "FinancialTransaction"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "BankPayout_workspaceId_marketplaceAccountId_receivedAt_idx" ON "BankPayout"("workspaceId", "marketplaceAccountId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BankPayout_workspaceId_id_key" ON "BankPayout"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BankPayout_workspaceId_marketplaceAccountId_id_key" ON "BankPayout"("workspaceId", "marketplaceAccountId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BankPayout_workspaceId_utrNumber_key" ON "BankPayout"("workspaceId", "utrNumber");

-- CreateIndex
CREATE UNIQUE INDEX "BankPayout_workspaceId_idempotencyKey_key" ON "BankPayout"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "BankReconciliationMatch_workspaceId_bankPayoutId_status_idx" ON "BankReconciliationMatch"("workspaceId", "bankPayoutId", "status");

-- CreateIndex
CREATE INDEX "BankReconciliationMatch_workspaceId_settlementBatchId_statu_idx" ON "BankReconciliationMatch"("workspaceId", "settlementBatchId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "BankReconciliationMatch_workspaceId_id_key" ON "BankReconciliationMatch"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BankReconciliationMatch_workspaceId_settlementBatchId_bankP_key" ON "BankReconciliationMatch"("workspaceId", "settlementBatchId", "bankPayoutId", "allocationSequence");

-- CreateIndex
CREATE UNIQUE INDEX "BankReconciliationMatch_workspaceId_idempotencyKey_key" ON "BankReconciliationMatch"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "ReconciliationDiscrepancy_workspaceId_marketplaceAccountId__idx" ON "ReconciliationDiscrepancy"("workspaceId", "marketplaceAccountId", "status", "category");

-- CreateIndex
CREATE INDEX "ReconciliationDiscrepancy_workspaceId_settlementBatchId_idx" ON "ReconciliationDiscrepancy"("workspaceId", "settlementBatchId");

-- CreateIndex
CREATE INDEX "ReconciliationDiscrepancy_workspaceId_orderId_idx" ON "ReconciliationDiscrepancy"("workspaceId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "ReconciliationDiscrepancy_workspaceId_id_key" ON "ReconciliationDiscrepancy"("workspaceId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReconciliationDiscrepancy_workspaceId_idempotencyKey_key" ON "ReconciliationDiscrepancy"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "Order_workspaceId_marketplaceAccountId_id_key" ON "Order"("workspaceId", "marketplaceAccountId", "id");

-- AddForeignKey
ALTER TABLE "SettlementImportProfile" ADD CONSTRAINT "SettlementImportProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementImportProfile" ADD CONSTRAINT "SettlementImportProfile_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementImportProfile" ADD CONSTRAINT "SettlementImportProfile_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementImportBatch" ADD CONSTRAINT "SettlementImportBatch_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementImportBatch" ADD CONSTRAINT "SettlementImportBatch_ws_acct_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementImportBatch" ADD CONSTRAINT "SettlementImportBatch_ws_acct_profile_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "importProfileId") REFERENCES "SettlementImportProfile"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementImportBatch" ADD CONSTRAINT "SettlementImportBatch_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementBatch" ADD CONSTRAINT "SettlementBatch_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementBatch" ADD CONSTRAINT "SettlementBatch_ws_acct_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementBatch" ADD CONSTRAINT "SettlementBatch_ws_acct_import_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "importBatchId") REFERENCES "SettlementImportBatch"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_ws_acct_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_ws_acct_batch_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "settlementBatchId") REFERENCES "SettlementBatch"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_ws_acct_import_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "importBatchId") REFERENCES "SettlementImportBatch"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_ws_acct_order_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "orderId") REFERENCES "Order"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_workspaceId_orderId_orderItemId_fkey" FOREIGN KEY ("workspaceId", "orderId", "orderItemId") REFERENCES "OrderItem"("workspaceId", "orderId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_workspaceId_refundTransactionId_fkey" FOREIGN KEY ("workspaceId", "refundTransactionId") REFERENCES "RefundTransaction"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_workspaceId_reversedTransactionId_fkey" FOREIGN KEY ("workspaceId", "reversedTransactionId") REFERENCES "FinancialTransaction"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankPayout" ADD CONSTRAINT "BankPayout_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankPayout" ADD CONSTRAINT "BankPayout_workspaceId_marketplaceAccountId_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankPayout" ADD CONSTRAINT "BankPayout_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankReconciliationMatch" ADD CONSTRAINT "BankReconciliationMatch_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankReconciliationMatch" ADD CONSTRAINT "BankReconciliationMatch_ws_acct_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankReconciliationMatch" ADD CONSTRAINT "BankReconciliationMatch_ws_acct_batch_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "settlementBatchId") REFERENCES "SettlementBatch"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankReconciliationMatch" ADD CONSTRAINT "BankReconciliationMatch_ws_acct_payout_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "bankPayoutId") REFERENCES "BankPayout"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankReconciliationMatch" ADD CONSTRAINT "BankReconciliationMatch_matchedById_fkey" FOREIGN KEY ("matchedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_ws_acct_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId") REFERENCES "MarketplaceAccount"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_ws_acct_batch_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "settlementBatchId") REFERENCES "SettlementBatch"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_workspaceId_financialTransaction_fkey" FOREIGN KEY ("workspaceId", "financialTransactionId") REFERENCES "FinancialTransaction"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_ws_acct_order_fkey" FOREIGN KEY ("workspaceId", "marketplaceAccountId", "orderId") REFERENCES "Order"("workspaceId", "marketplaceAccountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_workspaceId_refundTransactionId_fkey" FOREIGN KEY ("workspaceId", "refundTransactionId") REFERENCES "RefundTransaction"("workspaceId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReconciliationDiscrepancy" ADD CONSTRAINT "ReconciliationDiscrepancy_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- =============================================================================
-- Phase 3.6 Batch 1: Partial Unique Indexes, CHECK Constraints & Triggers
-- =============================================================================

-- Partial Unique Indexes on FinancialTransaction
CREATE UNIQUE INDEX "FinancialTransaction_ws_acct_extTx_key"
  ON "FinancialTransaction"("workspaceId", "marketplaceAccountId", "externalTransactionId")
  WHERE "externalTransactionId" IS NOT NULL;

CREATE UNIQUE INDEX "FinancialTransaction_ws_reversedTx_key"
  ON "FinancialTransaction"("workspaceId", "reversedTransactionId")
  WHERE "reversedTransactionId" IS NOT NULL;

-- SQL CHECK Constraints
ALTER TABLE "SettlementImportProfile"
  ADD CONSTRAINT "SettlementImportProfile_version_chk"
  CHECK ("version" >= 1);

ALTER TABLE "SettlementImportBatch"
  ADD CONSTRAINT "SettlementImportBatch_counts_chk"
  CHECK (
    "fileSizeBytes" > 0
    AND "totalRows" >= 0
    AND "importedRows" >= 0
    AND "duplicateRows" >= 0
    AND "quarantinedRows" >= 0
  );

ALTER TABLE "SettlementBatch"
  ADD CONSTRAINT "SettlementBatch_currency_totals_chk"
  CHECK (
    "currency" = 'INR'
    AND "grossCreditsAmount" >= 0
    AND "totalDeductionsAmount" <= 0
    AND "expectedPayableAmount" = "grossCreditsAmount" + "totalDeductionsAmount"
  );

ALTER TABLE "FinancialTransaction"
  ADD CONSTRAINT "FinancialTransaction_currency_nonzero_sign_chk"
  CHECK (
    "currency" = 'INR'
    AND "amount" <> 0
    AND (
      "reversedTransactionId" IS NOT NULL
      OR (
        "transactionType" IN (
          'ORDER_SALE',
          'SHIPPING_CREDIT',
          'TAX_CREDIT',
          'COMPENSATION',
          'ADJUSTMENT_CREDIT'
        )
        AND "amount" > 0
      )
      OR (
        "transactionType" IN (
          'COMMISSION',
          'CLOSING_FEE',
          'SHIPPING_FEE',
          'REVERSE_SHIPPING_FEE',
          'REFUND_DEDUCTION',
          'RTO_DEDUCTION',
          'PENALTY',
          'ADJUSTMENT_DEBIT',
          'TAX_WITHHOLDING_TCS',
          'TAX_WITHHOLDING_TDS'
        )
        AND "amount" < 0
      )
    )
  );

ALTER TABLE "BankPayout"
  ADD CONSTRAINT "BankPayout_currency_amount_utr_chk"
  CHECK (
    "currency" = 'INR'
    AND "amountReceived" > 0
    AND "utrNumber" ~ '^[A-Z0-9]{6,64}$'
  );

ALTER TABLE "BankReconciliationMatch"
  ADD CONSTRAINT "BankReconciliationMatch_seq_amount_chk"
  CHECK (
    "allocationSequence" >= 1
    AND "matchedAmount" > 0
  );

ALTER TABLE "ReconciliationDiscrepancy"
  ADD CONSTRAINT "ReconciliationDiscrepancy_reopen_chk"
  CHECK ("reopenCount" >= 0);

-- =============================================================================
-- Trigger 1: SettlementImportProfile_immutable_trg
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_settlement_import_profile_immutable_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'SettlementImportProfile rows cannot be deleted'
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "SettlementImportBatch" sib
    WHERE sib."workspaceId" = OLD."workspaceId"
      AND sib."importProfileId" = OLD."id"
  ) THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId"
       OR NEW."marketplaceAccountId" IS DISTINCT FROM OLD."marketplaceAccountId"
       OR NEW."profileName" IS DISTINCT FROM OLD."profileName"
       OR NEW."version" IS DISTINCT FROM OLD."version"
       OR NEW."fileFormat" IS DISTINCT FROM OLD."fileFormat"
       OR NEW."columnMappingJson" IS DISTINCT FROM OLD."columnMappingJson"
       OR NEW."transactionTypeMappingJson" IS DISTINCT FROM OLD."transactionTypeMappingJson"
       OR NEW."signConventionJson" IS DISTINCT FROM OLD."signConventionJson"
       OR NEW."requiredFieldsJson" IS DISTINCT FROM OLD."requiredFieldsJson"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
      RAISE EXCEPTION 'SettlementImportProfile version % is referenced by an import batch and is immutable', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "SettlementImportProfile_immutable_trg"
  BEFORE UPDATE OR DELETE ON "SettlementImportProfile"
  FOR EACH ROW
  EXECUTE FUNCTION "oms_settlement_import_profile_immutable_fn"();

-- =============================================================================
-- Trigger 2: FinancialTransaction_reversal_integrity_trg
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_financial_transaction_reversal_integrity_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_orig "FinancialTransaction"%ROWTYPE;
BEGIN
  IF NEW."reversedTransactionId" IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_orig
  FROM "FinancialTransaction"
  WHERE "workspaceId" = NEW."workspaceId"
    AND "id" = NEW."reversedTransactionId"
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Original FinancialTransaction % not found in workspace %', NEW."reversedTransactionId", NEW."workspaceId"
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_orig."marketplaceAccountId" IS DISTINCT FROM NEW."marketplaceAccountId" THEN
    RAISE EXCEPTION 'Compensating reversal must belong to the same MarketplaceAccount as original transaction %', v_orig."id"
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_orig."reversedTransactionId" IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot reverse a compensating reversal transaction %', v_orig."id"
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_orig."status" NOT IN ('POSTED', 'SETTLED') THEN
    RAISE EXCEPTION 'Only POSTED or SETTLED FinancialTransaction (%) can be reversed', v_orig."id"
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."status" NOT IN ('POSTED', 'SETTLED') THEN
    RAISE EXCEPTION 'Compensating reversal transaction must have status POSTED or SETTLED'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."transactionType" IS DISTINCT FROM v_orig."transactionType" THEN
    RAISE EXCEPTION 'Compensating reversal transactionType (%) must match original (%)', NEW."transactionType", v_orig."transactionType"
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."currency" IS DISTINCT FROM v_orig."currency" THEN
    RAISE EXCEPTION 'Compensating reversal currency must match original'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."amount" <> -v_orig."amount" THEN
    RAISE EXCEPTION 'Compensating reversal amount (%) must equal -original.amount (%)', NEW."amount", -v_orig."amount"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "FinancialTransaction_reversal_integrity_trg"
  BEFORE INSERT ON "FinancialTransaction"
  FOR EACH ROW
  EXECUTE FUNCTION "oms_financial_transaction_reversal_integrity_fn"();

-- =============================================================================
-- Trigger 3: FinancialTransaction_posted_immutable_trg
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_financial_transaction_posted_immutable_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'FinancialTransaction rows are append-only and cannot be deleted'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" IN ('POSTED', 'SETTLED') THEN
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId"
       OR NEW."marketplaceAccountId" IS DISTINCT FROM OLD."marketplaceAccountId"
       OR NEW."settlementBatchId" IS DISTINCT FROM OLD."settlementBatchId"
       OR NEW."importBatchId" IS DISTINCT FROM OLD."importBatchId"
       OR NEW."transactionType" IS DISTINCT FROM OLD."transactionType"
       OR NEW."status" IS DISTINCT FROM OLD."status"
       OR NEW."amount" IS DISTINCT FROM OLD."amount"
       OR NEW."currency" IS DISTINCT FROM OLD."currency"
       OR NEW."externalTransactionId" IS DISTINCT FROM OLD."externalTransactionId"
       OR NEW."reversedTransactionId" IS DISTINCT FROM OLD."reversedTransactionId"
       OR NEW."rawRowJson" IS DISTINCT FROM OLD."rawRowJson"
       OR NEW."rowHash" IS DISTINCT FROM OLD."rowHash"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
      RAISE EXCEPTION 'Posted FinancialTransaction % facts are immutable; use compensating reversal', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "FinancialTransaction_posted_immutable_trg"
  BEFORE UPDATE OR DELETE ON "FinancialTransaction"
  FOR EACH ROW
  EXECUTE FUNCTION "oms_financial_transaction_posted_immutable_fn"();

-- =============================================================================
-- Trigger 4: SettlementBatch_totals_reconcile_trg (Deferred Batch-Sum Check)
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_settlement_batch_totals_reconcile_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_workspace_id TEXT;
  v_batch_id TEXT;
  v_batch "SettlementBatch"%ROWTYPE;
  v_credits NUMERIC(12, 2);
  v_deductions NUMERIC(12, 2);
  v_payable NUMERIC(12, 2);
BEGIN
  IF TG_TABLE_NAME = 'FinancialTransaction' THEN
    v_workspace_id := COALESCE(NEW."workspaceId", OLD."workspaceId");
    v_batch_id := COALESCE(NEW."settlementBatchId", OLD."settlementBatchId");
    IF v_batch_id IS NULL THEN
      RETURN NULL;
    END IF;
  ELSE
    v_workspace_id := NEW."workspaceId";
    v_batch_id := NEW."id";
  END IF;

  SELECT * INTO v_batch
  FROM "SettlementBatch"
  WHERE "workspaceId" = v_workspace_id
    AND "id" = v_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SettlementBatch % not found in workspace % during reconciliation', v_batch_id, v_workspace_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN "amount" > 0 THEN "amount" ELSE 0 END), 0)::numeric(12, 2),
    COALESCE(SUM(CASE WHEN "amount" < 0 THEN "amount" ELSE 0 END), 0)::numeric(12, 2),
    COALESCE(SUM("amount"), 0)::numeric(12, 2)
  INTO v_credits, v_deductions, v_payable
  FROM "FinancialTransaction"
  WHERE "workspaceId" = v_batch."workspaceId"
    AND "settlementBatchId" = v_batch."id"
    AND "status" IN ('POSTED', 'SETTLED');

  IF v_batch."grossCreditsAmount" <> v_credits
     OR v_batch."totalDeductionsAmount" <> v_deductions
     OR v_batch."expectedPayableAmount" <> v_payable THEN
    RAISE EXCEPTION 'SettlementBatch % totals (credits=%, deductions=%, payable=%) do not reconcile to POSTED/SETTLED FinancialTransaction sums (%, %, %)',
      v_batch."id", v_batch."grossCreditsAmount", v_batch."totalDeductionsAmount", v_batch."expectedPayableAmount",
      v_credits, v_deductions, v_payable
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "SettlementBatch_tx_totals_reconcile_trg"
  AFTER INSERT OR UPDATE OR DELETE ON "FinancialTransaction"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "oms_settlement_batch_totals_reconcile_fn"();

CREATE CONSTRAINT TRIGGER "SettlementBatch_totals_reconcile_trg"
  AFTER INSERT OR UPDATE ON "SettlementBatch"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "oms_settlement_batch_totals_reconcile_fn"();

-- =============================================================================
-- Trigger 5: BankReconciliationMatch_reconcile_trg (Deferred Payout Limits)
-- =============================================================================
CREATE OR REPLACE FUNCTION "oms_bank_reconciliation_match_reconcile_fn"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_workspace_id TEXT;
  v_batch_id TEXT;
  v_payout_id TEXT;
  v_batch "SettlementBatch"%ROWTYPE;
  v_payout "BankPayout"%ROWTYPE;
  v_batch_alloc NUMERIC(12, 2);
  v_payout_alloc NUMERIC(12, 2);
BEGIN
  IF TG_TABLE_NAME = 'BankReconciliationMatch' THEN
    v_workspace_id := COALESCE(NEW."workspaceId", OLD."workspaceId");
    v_batch_id := COALESCE(NEW."settlementBatchId", OLD."settlementBatchId");
    v_payout_id := COALESCE(NEW."bankPayoutId", OLD."bankPayoutId");

    -- Lock in §10 order: SettlementBatch -> BankPayout
    SELECT * INTO v_batch
    FROM "SettlementBatch"
    WHERE "workspaceId" = v_workspace_id AND "id" = v_batch_id
    FOR UPDATE;

    SELECT * INTO v_payout
    FROM "BankPayout"
    WHERE "workspaceId" = v_workspace_id AND "id" = v_payout_id
    FOR UPDATE;

    IF v_batch."id" IS NULL OR v_payout."id" IS NULL THEN
      RAISE EXCEPTION 'SettlementBatch or BankPayout missing during match reconciliation'
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_batch."currency" <> v_payout."currency" OR v_batch."currency" <> 'INR' THEN
      RAISE EXCEPTION 'Currency mismatch between SettlementBatch and BankPayout'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_batch."marketplaceAccountId" <> v_payout."marketplaceAccountId" THEN
      RAISE EXCEPTION 'Cross-marketplace BankReconciliationMatch prohibited'
        USING ERRCODE = 'check_violation';
    END IF;

    SELECT COALESCE(SUM("matchedAmount"), 0)::numeric(12, 2)
    INTO v_batch_alloc
    FROM "BankReconciliationMatch"
    WHERE "workspaceId" = v_batch."workspaceId"
      AND "settlementBatchId" = v_batch."id"
      AND "status" = 'ACTIVE';

    IF v_batch_alloc > 0 AND v_batch."expectedPayableAmount" <= 0 THEN
      RAISE EXCEPTION 'Negative or zero payable SettlementBatch % cannot receive positive payout allocations', v_batch."id"
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_batch."expectedPayableAmount" > 0 AND v_batch_alloc > v_batch."expectedPayableAmount" THEN
      RAISE EXCEPTION 'Active payout allocations (%) exceed SettlementBatch % expectedPayableAmount (%)',
        v_batch_alloc, v_batch."id", v_batch."expectedPayableAmount"
        USING ERRCODE = 'check_violation';
    END IF;

    SELECT COALESCE(SUM("matchedAmount"), 0)::numeric(12, 2)
    INTO v_payout_alloc
    FROM "BankReconciliationMatch"
    WHERE "workspaceId" = v_payout."workspaceId"
      AND "bankPayoutId" = v_payout."id"
      AND "status" = 'ACTIVE';

    IF v_payout_alloc > v_payout."amountReceived" THEN
      RAISE EXCEPTION 'Active batch allocations (%) exceed BankPayout % amountReceived (%)',
        v_payout_alloc, v_payout."id", v_payout."amountReceived"
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'SettlementBatch' THEN
    SELECT COALESCE(SUM("matchedAmount"), 0)::numeric(12, 2)
    INTO v_batch_alloc
    FROM "BankReconciliationMatch"
    WHERE "workspaceId" = NEW."workspaceId"
      AND "settlementBatchId" = NEW."id"
      AND "status" = 'ACTIVE';

    IF v_batch_alloc > 0 AND NEW."expectedPayableAmount" <= 0 THEN
      RAISE EXCEPTION 'SettlementBatch % with active payout allocations cannot become non-positive', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;

    IF NEW."expectedPayableAmount" > 0 AND v_batch_alloc > NEW."expectedPayableAmount" THEN
      RAISE EXCEPTION 'SettlementBatch % expectedPayableAmount (%) below active allocations (%)',
        NEW."id", NEW."expectedPayableAmount", v_batch_alloc
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'BankPayout' THEN
    SELECT COALESCE(SUM("matchedAmount"), 0)::numeric(12, 2)
    INTO v_payout_alloc
    FROM "BankReconciliationMatch"
    WHERE "workspaceId" = NEW."workspaceId"
      AND "bankPayoutId" = NEW."id"
      AND "status" = 'ACTIVE';

    IF v_payout_alloc > NEW."amountReceived" THEN
      RAISE EXCEPTION 'BankPayout % amountReceived (%) below active allocations (%)',
        NEW."id", NEW."amountReceived", v_payout_alloc
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "BankReconciliationMatch_reconcile_trg"
  AFTER INSERT OR UPDATE OR DELETE ON "BankReconciliationMatch"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "oms_bank_reconciliation_match_reconcile_fn"();

CREATE CONSTRAINT TRIGGER "SettlementBatch_payout_alloc_reconcile_trg"
  AFTER UPDATE OF "expectedPayableAmount" ON "SettlementBatch"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "oms_bank_reconciliation_match_reconcile_fn"();

CREATE CONSTRAINT TRIGGER "BankPayout_alloc_reconcile_trg"
  AFTER UPDATE OF "amountReceived" ON "BankPayout"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "oms_bank_reconciliation_match_reconcile_fn"();
