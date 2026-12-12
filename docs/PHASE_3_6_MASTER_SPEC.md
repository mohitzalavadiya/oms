# OMS Phase 3.6 Master Specification — Settlement & Financial Reconciliation

> **Document Status:** `APPROVED & FROZEN — PRODUCT OWNER AUTHORIZED` (`2026-12-08`)  
> **Batch 1 Implementation Authorization:** **GRANTED** (`Batch 1 — Financial Schema, Constraints, Triggers & Precision Helpers` only; Batches 2–4 remain separate implementation stages)  
> **Authoritative Baseline:** `PROJECT_MASTER_CONTEXT.md`, Frozen Phase 3.1J (`docs/PHASE_3_1_OMS_RND_AND_DOMAIN_SPECIFICATION.md` §9–§10), Frozen Phase 3.2–3.4, and Accepted & Frozen Phase 3.5 (`docs/PHASE_3_5_MASTER_SPEC.md`).

---

## 1. Phase Objective & Scope

Phase 3.6 delivers a workspace-isolated, ledger-accurate **Marketplace Settlement, Report Import, Reconciliation & Bank Payout** subsystem so a Business Owner can verify with zero fabricated metrics:

1. **Order Gross Value & Cancellations:** Billed and non-cancelled order value (`Order`, `OrderItem`).
2. **Marketplace Fees & Service Expenses:** Commissions, closing fees, forward/reverse shipping charges, and penalties.
3. **Tax Withholding & Recoverable Tax Credits:** Statutory `TCS` and `TDS` withholdings tracked separately from P&L expenses.
4. **Returns & Refund Deductions:** Phase 3.5 `RefundTransaction`s reconciled with marketplace `REFUND_DEDUCTION` / `RTO_DEDUCTION` lines without double-counting.
5. **Settlement Payable:** `SettlementBatch.expectedPayableAmount` enforced by PostgreSQL to equal `SUM(POSTED & SETTLED FinancialTransaction.amount)` (including compensating reversals).
6. **Actual Bank Receipts:** Account-scoped `BankPayout`s allocated N:M to positive `SettlementBatch`es of the same marketplace account.
7. **Unexplained Variances & Discrepancies:** Explicit `ReconciliationDiscrepancy` records with auditable manual resolution and immutable source preservation.

---

## 2. Existing Architecture Findings

1. **Orders & Fulfilment (`schema.prisma`, `order.service.ts`, `shipment.service.ts`):**
   - `Order` stores `workspaceId`, `marketplaceAccountId`, `channel`, `externalOrderId` (`@@unique([marketplaceAccountId, externalOrderId])`), `paymentMethod` (`PREPAID | COD`), `codCollectionStatus` (`NOT_APPLICABLE | UNVERIFIED | PARTIALLY_COLLECTED | COLLECTED`), `currency` (`"INR"`), `subtotalAmount`, `discountAmount`, `taxAmount`, `shippingAmount`, `totalAmount`, `codCollectedAmount`.
   - `OrderItem` stores `@@unique([workspaceId, orderId, id])`, `@@unique([orderId, externalLineKey])`, `externalSku`, `quantity`, `cancelledQty`, `unitPrice`, `discountAmount`, `taxAmount`, `lineTotal`, and `estimatedUnitCostSnapshot`.
2. **Returns, QC & Refunds (Phase 3.5 — Accepted & Frozen):**
   - `RefundTransaction` / `RefundItem` enforce integer-paise ceilings (`toPaise`, `paiseToDecimal`), `RefundItem_identity_immutable_trg`, and `RefundTransaction_recovery_reconcile_trg` (`DEFERRABLE INITIALLY DEFERRED`).
   - `ReturnInspection` (`RESTOCK`) + `ReturnInspectionDispatchAllocation` provide restocked unit cost recovery (`RestockedGoodUnitsCost`).
3. **Import & Security Primitives:**
   - `meesho-csv.ts` (`sanitizeCsvCell`, `buildFormulaSafeCsv`), `meesho-import.service.ts` (preview -> SHA-256 digest verification -> transactional commit), `requireWorkspace()`, `requireServiceTenantContext()`, `withSerializableRetry()`, `withIdempotency()`, and `recordServiceAuditEvent()`.
4. **Finance UI Scaffolds:**
   - `/finance/settlements`, `/finance/settlements/[settlementId]`, and `/finance/reconciliation` exist in `apps/web/src/app/finance/` using `ModulePlaceholderState` (zero fake data).
5. **Phase 3.1J §9–§10 Baseline:**
   - Reserved `SettlementBatch`, `FinancialTransaction`, `BankPayout`, and `BankReconciliationMatch` with signed amounts (`+` credits, `-` deductions), `POSTED`/`SETTLED` status filtering, double-counting prevention, 4 margin metrics, and `FOR UPDATE` payout allocation invariants.

---

## 3. Current Marketplace Capability & Verification Matrix

| Channel | Current Repo Capability | API / Report Schema Verification Status | Phase 3.6 Import Strategy |
|---|---|---|---|
| **MEESHO** | Manual CSV/XLSX order import (`meesho-import.service.ts`). Official API/webhooks disabled (`400 UNSUPPORTED_MARKETPLACE_CHANNEL`). | **Settlement Schema & API:** **UNVERIFIED** (no official settlement sample or API in repo). | Manual CSV/XLSX upload via versioned `SettlementImportProfile` (`D3.6-1`). |
| **FLIPKART** | Seller API v3 gated behind `D11` / Partner Portal `P1–P3` (webhooks `P4`). | **Settlement API & Report Schema:** **UNVERIFIED / BLOCKED**. | Manual CSV/XLSX upload via versioned `SettlementImportProfile` (`D3.6-1`). |
| **AMAZON** | `MarketplaceAccount` supports `AMAZON`; SP-API deferred to Phase 3.7. | **SP-API Settlement Reports:** **UNVERIFIED / DEFERRED (Phase 3.7)**. | Manual CSV/XLSX upload via versioned `SettlementImportProfile` (`D3.6-1`). |

---

## 4. Financial Terminology & Accounting Equations

### 4.1 Strict Separation of Financial Concepts

Phase 3.6 preserves Phase 3.1J §9 signed cash conventions (`FinancialTransaction.amount` > 0 for credits, < 0 for deductions) while **strictly separating accounting nature from cash impact**:

1. **Marketplace Settlement Cash Credits (`amount > 0`):** `ORDER_SALE`, `SHIPPING_CREDIT`, `TAX_CREDIT`, `COMPENSATION`, `ADJUSTMENT_CREDIT`.
2. **Marketplace Fees & Service Expenses (`amount < 0`, P&L Expense):** `COMMISSION`, `CLOSING_FEE`, `SHIPPING_FEE`, `REVERSE_SHIPPING_FEE`, `PENALTY`, `ADJUSTMENT_DEBIT`.
3. **Tax Withholding & Recoverable Tax Credits (`amount < 0`, Statutory Asset — NOT a P&L Expense):**
   - `TAX_WITHHOLDING_TCS` (GST TCS collected by marketplace, creditable in seller's GST Electronic Cash Ledger).
   - `TAX_WITHHOLDING_TDS` (Income Tax §194-O TDS deducted by marketplace, claimable against income tax liability).
   - *Rule:* Both reduce marketplace **cash payable** (`expectedPayableAmount`), but reporting and realized-margin calculations **must never classify `TAX_WITHHOLDING_TCS` or `TAX_WITHHOLDING_TDS` as marketplace fee expenses**.
4. **Customer Refunds Recorded in OMS (`RefundTransaction`):** Seller/OMS refund obligation (`totalRefundAmount - recoveredAmount`).
5. **Marketplace Refund Deductions (`REFUND_DEDUCTION`, `RTO_DEDUCTION`, `amount < 0`):** Cash deduction applied by marketplace in settlement reports.
6. **Seller Bank Receipts (`BankPayout.amountReceived`):** Actual cash received in seller's bank account for a specific `MarketplaceAccount`.
7. **Profit / Realized Margin (Never Derived from `expectedPayableAmount`):**
   $$\text{RealizedMargin} = \text{GrossCredits} - \text{MarketplaceFeeExpenses} - \text{NetRefundImpact} - (\text{DispatchedCOGS} - \text{RestockedGoodUnitsCost})$$
   where `TAX_WITHHOLDING_TCS` and `TAX_WITHHOLDING_TDS` are reported separately as **Recoverable Tax Credits**, and `NetRefundImpact` reconciles `RefundTransaction` with `REFUND_DEDUCTION` without double subtraction.

### 4.2 Canonical Integer-Paise Equations

Let $T_{\text{eff}}(b)$ be the set of `FinancialTransaction` rows in `SettlementBatch` $b$ with `status IN ('POSTED', 'SETTLED')` (including both original posted rows and any compensating reversal rows where `reversedTransactionId IS NOT NULL`):

1. **Batch Cash Totals (Enforced at `COMMIT`):**
   $$\text{grossCreditsAmount}(b) = \sum_{t \in T_{\text{eff}}(b),\, t.\text{amount} > 0} t.\text{amount}$$
   $$\text{totalDeductionsAmount}(b) = \sum_{t \in T_{\text{eff}}(b),\, t.\text{amount} < 0} t.\text{amount} \quad (\le 0)$$
   $$\text{expectedPayableAmount}(b) = \sum_{t \in T_{\text{eff}}(b)} t.\text{amount} = \text{grossCreditsAmount}(b) + \text{totalDeductionsAmount}(b)$$
   *(Note: Under `SettlementBatch_totals_reconcile_trg`, a compensating reversal row with `amount = -orig.amount` reduces `expectedPayableAmount` by `orig.amount` while preserving the original row intact.)*
2. **Batch & Payout Allocation Balances (Enforced at `COMMIT`):**
   $$\text{unallocatedBatchBalance}(b) = \text{expectedPayableAmount}(b) - \sum_{m \in \text{ACTIVE}(b)} m.\text{matchedAmount} \ge 0 \quad (\text{when } \text{expectedPayableAmount}(b) > 0)$$
   $$\text{unallocatedPayoutBalance}(p) = p.\text{amountReceived} - \sum_{m \in \text{ACTIVE}(p)} m.\text{matchedAmount} \ge 0$$
3. **Order-Level Reconciliation Equations (Zero Double-Counting):**
   - **OMS Net Billable Value:** $\text{omsGross} = \text{Order.totalAmount} - \text{cancelledItemsValue}$
   - **Marketplace Order Cash Credits:** $\text{mktCredits} = \sum_{t \in T_{\text{eff}}(\text{order}),\, t.\text{amount} > 0} t.\text{amount}$
   - **Order Gross Variance:** $\text{grossVariance} = \text{mktCredits} - \text{omsGross}$
   - **Refund Reconciliation Variance (Never Subtracted Twice):**
     $$\text{omsNetRefund} = \sum_{r \in \text{RefundTransaction}(\text{order})} (r.\text{totalRefundAmount} - r.\text{recoveredAmount})$$
     $$\text{mktRefundDeductions} = \sum_{t \in T_{\text{eff}}(\text{order}),\, t.\text{type} \in \{\text{REFUND\_DEDUCTION}, \text{RTO\_DEDUCTION}\}} |t.\text{amount}|$$
     Only `mktRefundDeductions` is deducted in settlement cash (`expectedPayableAmount`); `omsNetRefund` is **never** subtracted a second time.
   - **COD Unverified Rule:** If `Order.paymentMethod = 'COD'` and `Order.codCollectionStatus = 'UNVERIFIED'`, any positive settlement credit opens `ReconciliationDiscrepancy(COD_UNVERIFIED)` until COD collection is verified.

### 4.3 Exact Integer-Paise Worked Examples

1. **Prepaid Order (`100000p` = ₹1,000.00):** `ORDER_SALE` `+100000p`, `COMMISSION` `-12000p`, `SHIPPING_FEE` `-6000p`, `TAX_WITHHOLDING_TCS` `-1000p`, `TAX_WITHHOLDING_TDS` `-1000p` -> `grossCreditsAmount = 100000p`, `totalDeductionsAmount = -20000p`, `expectedPayableAmount = 80000p`, `marketplaceFeeExpenses = 18000p`, `recoverableTaxCredits = 2000p`, `grossVariance = 0p`.
2. **COD Order (`codCollectionStatus = COLLECTED`, `100000p`):** Same net payable `80000p`; if `UNVERIFIED`, opens `COD_UNVERIFIED` discrepancy (`100000p`).
3. **Partial Cancellation (`omsGross = 50000p`):** `ORDER_SALE` `+50000p`, `COMMISSION` `-6000p`, `TAX_WITHHOLDING_TCS` `-500p` -> `expectedPayableAmount = 43500p`, `grossVariance = 0p`.
4. **Return & Refund (`Batch 1 +80000p`, `RefundTransaction 50000p`, `Batch 2`: `REFUND_DEDUCTION -50000p`, `REVERSE_SHIPPING_FEE -4500p`, `COMMISSION` reversal `+6000p`):** Batch 2 `expectedPayableAmount = -48500p` (permitted per `D3.6-3`); `refundVariance = 0p`; net cash across both batches = `31500p` (never double-subtracted).
5. **Partial Settlement Across Two Batches:** Order `100000p`: Batch A `+60000p` / `-10000p` (`50000p`), Batch B `+40000p` / `-7000p` (`33000p`) -> `mktCredits = 100000p == omsGross` (`0p` variance).

---

## 5. Proposed Entities & Relationships (7 Workspace-Scoped Entities)

All 7 tables carry required `workspaceId String`, workspace-scoped idempotency (`@@unique([workspaceId, idempotencyKey])`), and composite `[workspaceId, marketplaceAccountId, ...]` `onDelete: Restrict` foreign keys (`Order` gains `@@unique([workspaceId, marketplaceAccountId, id])` to enforce account-consistent order links):

1. **`SettlementImportProfile`** (`@@unique([workspaceId, id])`, `@@unique([workspaceId, marketplaceAccountId, id])`, `@@unique([workspaceId, marketplaceAccountId, profileName, version])`, `@@unique([workspaceId, idempotencyKey])`):
   - `workspaceId`, `marketplaceAccountId` (CFK -> `MarketplaceAccount(workspaceId, id)`), `profileName`, `version` (`Int >= 1`), `fileFormat` (`CSV | XLSX`), `columnMappingJson`, `transactionTypeMappingJson`, `signConventionJson`, `requiredFieldsJson`, `status` (`ACTIVE | ARCHIVED`), `createdById?`.
   - Trigger `SettlementImportProfile_immutable_trg` blocks `DELETE` and blocks mutating mapping/version/identity once referenced by any `SettlementImportBatch`.
2. **`SettlementImportBatch`** (`@@unique([workspaceId, id])`, `@@unique([workspaceId, marketplaceAccountId, id])`, `@@unique([workspaceId, idempotencyKey])`, `@@unique([workspaceId, marketplaceAccountId, fileSha256, importProfileId])`):
   - `workspaceId`, `marketplaceAccountId` (CFK -> `MarketplaceAccount(workspaceId, id)`), `importProfileId` (CFK -> `SettlementImportProfile(workspaceId, marketplaceAccountId, id)`), `importProfileVersion`, `mappingSnapshotJson`, `fileName`, `fileMimeType`, `fileSizeBytes`, `fileSha256`, `storageBucket`, `storagePath`, `status` (`PREVIEWED | COMMITTED | FAILED`), `totalRows`, `importedRows`, `duplicateRows`, `quarantinedRows`, `uploadedById?`, `committedAt?`.
3. **`SettlementBatch`** (`@@unique([workspaceId, id])`, `@@unique([workspaceId, marketplaceAccountId, id])`, `@@unique([workspaceId, marketplaceAccountId, externalSettlementId])`, `@@unique([workspaceId, idempotencyKey])`):
   - `workspaceId`, `marketplaceAccountId` (CFK), `importBatchId?` (OPT-CFK -> `SettlementImportBatch(workspaceId, marketplaceAccountId, id)`), `externalSettlementId`, `periodStart`, `periodEnd`, `settlementDate`, `currency` (`"INR"`), `grossCreditsAmount`, `totalDeductionsAmount`, `expectedPayableAmount`, `status` (`OPEN | PARTIALLY_RECONCILED | RECONCILED | DISPUTED | VOID`), `reconciledAt?`.
   - `CHECK ("currency" = 'INR' AND "grossCreditsAmount" >= 0 AND "totalDeductionsAmount" <= 0 AND "expectedPayableAmount" = "grossCreditsAmount" + "totalDeductionsAmount")`.
4. **`FinancialTransaction`** (`@@unique([workspaceId, id])`, `@@unique([workspaceId, idempotencyKey])`, partial unique `(workspaceId, marketplaceAccountId, externalTransactionId) WHERE externalTransactionId IS NOT NULL`, partial unique `(workspaceId, reversedTransactionId) WHERE reversedTransactionId IS NOT NULL`):
   - `workspaceId`, `marketplaceAccountId` (CFK), `settlementBatchId?` (OPT-CFK -> `SettlementBatch(workspaceId, marketplaceAccountId, id)`), `importBatchId?` (OPT-CFK -> `SettlementImportBatch(workspaceId, marketplaceAccountId, id)`), `orderId?` (OPT-CFK -> `Order(workspaceId, marketplaceAccountId, id)`), `orderItemId?` (OPT-CFK -> `OrderItem(workspaceId, orderId, id)`), `refundTransactionId?` (OPT-CFK -> `RefundTransaction(workspaceId, id)`), `reversedTransactionId?` (self-FK -> `FinancialTransaction(workspaceId, id)`).
   - `externalTransactionId?`, `externalOrderId?`, `externalRefundId?`, `transactionType` (`FinancialTransactionType`), `status` (`PENDING | POSTED | SETTLED | DUPLICATE | VOID`), `matchStatus` (`UNMATCHED | AUTO_MATCHED | MANUAL_MATCHED | NOT_APPLICABLE | DISPUTED`), `amount` (`Decimal(12,2)`), `currency` (`"INR"`), `occurredAt`, `rawRowJson`, `rowHash`.
5. **`BankPayout`** (`@@unique([workspaceId, id])`, `@@unique([workspaceId, marketplaceAccountId, id])`, `@@unique([workspaceId, utrNumber])`, `@@unique([workspaceId, idempotencyKey])`):
   - `workspaceId`, `marketplaceAccountId` (**required CFK** -> `MarketplaceAccount(workspaceId, id)`), `utrNumber` (mandatory normalized uppercase `^[A-Z0-9]{6,64}$`), `bankAccountLast4?`, `amountReceived` (`Decimal(12,2) > 0`), `currency` (`"INR"`), `receivedAt`, `verificationLevel` (`SELLER_REPORTED | EVIDENCE_ATTACHED | BANK_VERIFIED`), `evidenceBucket?`, `evidencePath?`, `notes?`, `createdById?`.
6. **`BankReconciliationMatch`** (`@@unique([workspaceId, id])`, `@@unique([workspaceId, settlementBatchId, bankPayoutId, allocationSequence])`, `@@unique([workspaceId, idempotencyKey])`):
   - `workspaceId`, `marketplaceAccountId` (CFK), `settlementBatchId` (CFK -> `SettlementBatch(workspaceId, marketplaceAccountId, id)`), `bankPayoutId` (CFK -> `BankPayout(workspaceId, marketplaceAccountId, id)`), `allocationSequence` (`Int >= 1`), `matchedAmount` (`Decimal(12,2) > 0`), `status` (`ACTIVE | REVERSED`), `reversedAt?`, `reversalReason?`, `matchedById?`.
7. **`ReconciliationDiscrepancy`** (`@@unique([workspaceId, id])`, `@@unique([workspaceId, idempotencyKey])`):
   - `workspaceId`, `marketplaceAccountId` (CFK), `settlementBatchId?` (OPT-CFK -> `SettlementBatch(workspaceId, marketplaceAccountId, id)`), `financialTransactionId?` (OPT-CFK -> `FinancialTransaction(workspaceId, id)`), `orderId?` (OPT-CFK -> `Order(workspaceId, marketplaceAccountId, id)`), `refundTransactionId?` (OPT-CFK -> `RefundTransaction(workspaceId, id)`), `category`, `expectedAmount`, `actualAmount`, `varianceAmount`, `status` (`OPEN | UNDER_REVIEW | RESOLVED | WRITTEN_OFF | DISPUTED`), `resolutionType?`, `resolutionNotes?`, `resolvedById?`, `resolvedAt?`, `reopenCount` (`Int @default(0)`).

---

## 6. Settlement Batch Invariants, Sign Constraints & Reversal Semantics

- **Precision:** `Decimal(12,2)`, `INR`-only fail-closed (`D3.6-5`), all arithmetic in integer paise (`toPaise` / `paiseToDecimal`).
- **Transaction-Type Sign `CHECK` Constraint:**
  - `amount <> 0` always.
  - When `reversedTransactionId IS NULL`:
    - Positive-only (`amount > 0`): `ORDER_SALE`, `SHIPPING_CREDIT`, `TAX_CREDIT`, `COMPENSATION`, `ADJUSTMENT_CREDIT`.
    - Negative-only (`amount < 0`): `COMMISSION`, `CLOSING_FEE`, `SHIPPING_FEE`, `REVERSE_SHIPPING_FEE`, `REFUND_DEDUCTION`, `RTO_DEDUCTION`, `PENALTY`, `ADJUSTMENT_DEBIT`, `TAX_WITHHOLDING_TCS`, `TAX_WITHHOLDING_TDS`.
- **Compensating Reversal Semantics (`FinancialTransaction_reversal_integrity_trg`):**
  - Original posted/settled transactions **keep** `status IN ('POSTED', 'SETTLED')` (never set to an excluded status).
  - A reversal creates a new compensating `FinancialTransaction` row with `reversedTransactionId = orig.id`, `amount = -orig.amount`, `transactionType = orig.transactionType`, `marketplaceAccountId = orig.marketplaceAccountId`, `currency = orig.currency`, and `status IN ('POSTED', 'SETTLED')`.
  - Trigger enforces: `orig.reversedTransactionId IS NULL` (cannot reverse a reversal), `orig.status IN ('POSTED', 'SETTLED')`, and `NEW.amount = -orig.amount`.
  - Partial unique index `(workspaceId, reversedTransactionId) WHERE reversedTransactionId IS NOT NULL` guarantees at most **one** reversal per original transaction.
  - Same-batch reversal nets to `0` in that batch; cross-batch reversal keeps the original batch payable intact (preserving prior payout reconciliation) and reduces the compensating batch's `expectedPayableAmount` by `orig.amount`.
- **Posted Immutability (`FinancialTransaction_posted_immutable_trg`):** Blocks `DELETE` and blocks mutating `workspaceId`, `marketplaceAccountId`, `amount`, `transactionType`, `currency`, `externalTransactionId`, `reversedTransactionId`, `rawRowJson`, or `rowHash` after `status IN ('POSTED', 'SETTLED')`.
- **Deferred Batch-Sum Trigger (`SettlementBatch_totals_reconcile_trg`):**
  - `DEFERRABLE INITIALLY DEFERRED` on `FinancialTransaction` & `SettlementBatch`.
  - Recomputes `expectedPayableAmount`, `grossCreditsAmount`, and `totalDeductionsAmount` from all `FinancialTransaction` rows in the batch with `status IN ('POSTED', 'SETTLED')` and aborts at `COMMIT` if any total diverges.

---

## 7. Import Atomicity, File Storage & Provenance

- `SettlementImportBatch.status` is `PREVIEWED | COMMITTED | FAILED` (no `PARTIAL` commit status).
- Commit runs inside one atomic `$transaction`; blocking validation errors or DB/trigger errors roll back completely (`0` partial rows).
- Exact duplicates (`externalTransactionId` matching canonical `amount`, `transactionType`, `externalOrderId`) are deterministically skipped and counted in `duplicateRows`; changed-amount duplicates quarantine into `ReconciliationDiscrepancy(DUPLICATE_CONFLICT)` (`D3.6-2`).
- Private Storage bucket `oms-settlement-imports` stores uploaded files with SHA-256 verification and compensating `deleteObject` cleanup on DB failure. Same `fileSha256` with a different `importProfileId` rejects `409 PROFILE_REPROCESS_BLOCKED`.

---

## 8. Bank Payout & Allocation Integrity

- `BankPayout.verificationLevel`: `SELLER_REPORTED | EVIDENCE_ATTACHED | BANK_VERIFIED` (manual entries never labeled `BANK_VERIFIED`).
- Mandatory normalized `utrNumber` unique per workspace (`@@unique([workspaceId, utrNumber])`), mandatory `marketplaceAccountId`.
- `BankReconciliationMatch_reconcile_trg` (`DEFERRABLE INITIALLY DEFERRED`) enforces under `SettlementBatch -> BankPayout` `FOR UPDATE` locks: same `workspaceId`, same `marketplaceAccountId` (also enforced by composite FKs), `INR`, `matchedAmount > 0`, `batch.expectedPayableAmount > 0` (`D3.6-3`), `SUM(ACTIVE) <= batch.expectedPayableAmount`, and `SUM(ACTIVE) <= payout.amountReceived`. Reversal (`ACTIVE -> REVERSED`) restores available capacity atomically.

---

## 9. Matching, Discrepancy Semantics & State Machines

- Matching scopes: `AUTO_MATCHED` (Order/Item), `NOT_APPLICABLE` (batch-level non-order fees), `UNMATCHED` (`ReconciliationDiscrepancy(UNMATCHED_ORDER)`).
- `ReconciliationDiscrepancy`: `OPEN -> UNDER_REVIEW | RESOLVED | WRITTEN_OFF | DISPUTED`; `UNDER_REVIEW | DISPUTED -> RESOLVED | WRITTEN_OFF`; `RESOLVED | WRITTEN_OFF -> OPEN` only via audited `reopenDiscrepancy` (`reopenCount += 1`, mandatory `reopenReason`).

---

## 10. Global Lock Hierarchy (Reconciled with Frozen Phase 3.5 §8.1)

**Full Extended Ascending Lock Order (Phases 3.1J + 3.2–3.5 + 3.6):**  
`InventoryBalance -> MarketplaceAccount -> SettlementImportProfile -> SettlementImportBatch -> SettlementBatch (id ASC) -> Order -> InventoryShortage -> OrderItem (id ASC) -> InventoryReservation -> Shipment -> ShipmentItem -> ShipmentDispatchItem -> ReturnRequest -> ReturnItem (id ASC) -> ReturnShipment -> ReturnShipmentItem -> ReturnInspection -> ReturnInspectionMovement -> ReturnInspectionDispatchAllocation -> RefundTransaction -> RefundItem (id ASC) -> FinancialTransaction (id ASC) -> BankPayout (id ASC) -> BankReconciliationMatch (id ASC) -> ReconciliationDiscrepancy (id ASC) -> AuditLog`

Every Phase 3.2–3.5 path and every Phase 3.6 import, reconciliation, payout-allocation, reversal, and discrepancy-resolution path is a strict ascending subsequence of this global order.

---

## 11. Tenant Isolation, Security, Audit & UI Workflows

- Server-derived `TenantContext`, strict Yup `.noUnknown()`, composite `[workspaceId, ...]` FKs, formula-safe CSV exports (`buildFormulaSafeCsv`), strict transactional `AuditLog`, and real persisted Finance UI on `/finance/settlements`, `/finance/settlements/[settlementId]`, and `/finance/reconciliation`.

---

## 12. Implementation Batch Roadmap (4 Consolidated Batches)

1. **Batch 1 — Financial Schema, Constraints, Triggers & Precision Helpers** *(Current Authorized Batch)*: 7 tables, composite workspace/account FKs, sign `CHECK`s, reversal integrity trigger, posted immutability trigger, deferred batch-sum & payout-allocation triggers, integer-paise helpers, unit + live PG tests.
2. **Batch 2 — Settlement Import Profiles & Atomic Import Pipeline** *(Deferred)*
3. **Batch 3 — Reconciliation Engine, Bank Payouts & Discrepancy Resolution** *(Deferred)*
4. **Batch 4 — Business Owner Finance UI, CSV Exports, Regression & Closure** *(Deferred)*

---

## 13. Acceptance Scenarios (17 Concrete Integer-Paise Scenarios)

1. **TCS/TDS Not Treated as Fee Expense:** `ORDER_SALE` `+100000p`, `COMMISSION` `-12000p`, `TAX_WITHHOLDING_TCS` `-1000p`, `TAX_WITHHOLDING_TDS` `-1000p` -> `expectedPayableAmount = 86000p`, `marketplaceFeeExpenses = 12000p`, `recoverableTaxCredits = 2000p`.
2. **RefundTransaction & `REFUND_DEDUCTION` Zero Double-Counting:** `RefundTransaction 50000p` + `REFUND_DEDUCTION -50000p` -> `refundVariance = 0p`, net deduction `50000p` once.
3. **Batch Totals Trigger (`SettlementBatch_totals_reconcile_trg`):** Direct SQL mismatch between `SettlementBatch` totals and `SUM(POSTED/SETTLED FinancialTransaction)` rolls back at `COMMIT`.
4. **Same-File Replay & Changed-Profile Rejection:** Same `(fileSha256, importProfileId, idempotencyKey)` replays; changed `importProfileId` rejects `409`.
5. **Atomic Import Rollback:** Failure on row 3 of 3 rolls back entire `SettlementImportBatch`, `SettlementBatch`, and all `FinancialTransaction` rows (`0` partial rows).
6. **One Payout Allocated to Multiple Batches:** `BankPayout 100000p` -> `60000p` to Batch A + `40000p` to Batch B (`unallocatedPayoutBalance = 0p`).
7. **Multiple Payouts Allocated to One Batch:** Batch `100000p` <- Payout 1 (`60000p`) + Payout 2 (`40000p`) (`unallocatedBatchBalance = 0p`).
8. **Cross-Marketplace Allocation Rejection:** `BankPayout` for Account A matching `SettlementBatch` of Account B rejected by PostgreSQL composite FK (`23503`) and service (`409`).
9. **Currency Mismatch Rejection:** Non-INR rejected fail-closed (`23514` / `400`).
10. **Negative Payable Batch Handling:** Batch with `expectedPayableAmount = -48500p` persists (`D3.6-3`), and positive `BankReconciliationMatch` against it rejects (`23514` / `409`).
11. **UTR Duplication & Missing Verification Evidence:** Duplicate `(workspaceId, utrNumber)` rejects (`23505` / `409`); manual entry stays `SELLER_REPORTED` / `EVIDENCE_ATTACHED`.
12. **Payout Match Reversal Integrity:** Reversing `BankReconciliationMatch` (`ACTIVE -> REVERSED`) restores `unallocatedBalance` atomically.
13. **Cross-Workspace Isolation:** Workspace B cannot read/link/mutate Workspace A's entities (`23503` / `404`).
14. **Concurrent Import & Payout Allocation Races:** Competing allocations exceeding `expectedPayableAmount` or `amountReceived` serialize cleanly (1 wins, 1 rejects).
15. **Financial Transaction Reversal (Same-Batch, Cross-Batch & Duplicate Rejection):** Same-batch reversal (`+100000p` + `-100000p` both `POSTED`) nets to `0p`; cross-batch reversal keeps Batch 1 `+100000p` intact and reduces Batch 2 by `-100000p`; second reversal of the same transaction rejects (`23505`).
16. **Transaction-Type Sign Enforcement:** Non-reversal `ORDER_SALE` with `amount <= 0` or `COMMISSION` with `amount >= 0` or `amount = 0` rejects (`23514`).
17. **Account-Scoped `BankPayout` & CFK Enforcement:** `BankPayout` requires non-null `marketplaceAccountId` (`23502` on null); `FinancialTransaction` referencing `SettlementBatch` or `Order` of a different `MarketplaceAccount` rejects (`23503`).

---

## 14. Approved Product Owner Decisions (`APPROVED — PRODUCT OWNER DECISION`)

| ID | Final Approved Choice | Status |
|---|---|---|
| **D3.6-1** | Workspace-scoped, versioned CSV/XLSX `SettlementImportProfile`; never assume unverified marketplace report schemas. | **APPROVED — PRODUCT OWNER DECISION** |
| **D3.6-2** | Quarantine changed-payload duplicate transaction IDs as `DUPLICATE_CONFLICT`; never overwrite or automatically reverse posted financial history. | **APPROVED — PRODUCT OWNER DECISION** |
| **D3.6-3** | Permit negative settlement batch payable; prohibit positive bank payout allocations against negative or zero-payable batches. | **APPROVED — PRODUCT OWNER DECISION** |
| **D3.6-4** | Exact zero-paise (`0` paise) variance threshold. | **APPROVED — PRODUCT OWNER DECISION** |
| **D3.6-5** | `INR`-only; reject unsupported currencies fail-closed. | **APPROVED — PRODUCT OWNER DECISION** |

---

## 15. Out-of-Scope Functionality

- Live Meesho, Flipkart, or Amazon Settlement API polling (Flipkart `P1–P3`; Amazon Phase 3.7).
- Automated bank feed / open-banking API integration.
- GSTR-1/3B filing or external accounting exports (Tally/Zoho).
- Platform Admin financial operations or new user roles.
