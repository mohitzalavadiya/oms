import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const {
  prisma,
  createDefaultSupabaseSettlementStorage,
  recordBankPayout,
  attachBankPayoutEvidence,
  verifyBankPayout,
  allocateBankPayout,
  reverseBankReconciliationMatch,
  reconcileSettlementBatch,
  reverseFinancialTransaction,
  updateDiscrepancyStatus,
  reopenDiscrepancy,
  DomainConflictError,
  DomainNotFoundError,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../../..");

if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(path.join(rootDir, ".env"));
  } catch {
    try {
      process.loadEnvFile(".env");
    } catch {}
  }
}

const safetyMeta = assertLiveSafetyPreflight();
printLiveTestNotice(safetyMeta);

const runId = `p36b3_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
const manifest = {
  users: [],
  workspaces: [],
};

async function createIsolatedWorkspace(t, suffix) {
  const user = await prisma.user.create({
    data: {
      authUserId: `auth_${runId}_${suffix}`,
      fullName: `P36B3 User ${suffix}`,
      email: `${runId}_${suffix}@oms-test.local`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `P36B3 WS ${suffix}`, ownerId: user.id },
  });
  manifest.workspaces.push(workspace.id);

  const accountA = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: workspace.id,
      channel: "MEESHO",
      externalSellerId: `seller_a_${runId}_${suffix}`,
      displayName: `Meesho ${suffix}`,
    },
  });

  const accountB = await prisma.marketplaceAccount.create({
    data: {
      workspaceId: workspace.id,
      channel: "AMAZON",
      externalSellerId: `seller_b_${runId}_${suffix}`,
      displayName: `Amazon ${suffix}`,
    },
  });

  const orderPrepaid = await prisma.order.create({
    data: {
      workspaceId: workspace.id,
      marketplaceAccountId: accountA.id,
      channel: "MEESHO",
      externalOrderId: `ORD_PRE_${runId}_${suffix}`,
      paymentMethod: "PREPAID",
      subtotalAmount: new Prisma.Decimal("1000.00"),
      totalAmount: new Prisma.Decimal("1000.00"),
      orderedAt: new Date(),
    },
  });

  const orderCodUnverified = await prisma.order.create({
    data: {
      workspaceId: workspace.id,
      marketplaceAccountId: accountA.id,
      channel: "MEESHO",
      externalOrderId: `ORD_COD_${runId}_${suffix}`,
      paymentMethod: "COD",
      codCollectionStatus: "UNVERIFIED",
      subtotalAmount: new Prisma.Decimal("500.00"),
      totalAmount: new Prisma.Decimal("500.00"),
      orderedAt: new Date(),
    },
  });

  const resolvedAuth = await mintTenantContextViaServerAuth(t, {
    userId: user.id,
    workspaceId: workspace.id,
  });

  return {
    user,
    workspace,
    accountA,
    accountB,
    orderPrepaid,
    orderCodUnverified,
    ctx: resolvedAuth.tenantContext,
  };
}

after(async () => {
  if (manifest.workspaces.length > 0) {
    const wsIds = manifest.workspaces;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET session_replication_role = 'replica'`);
        await tx.reconciliationDiscrepancy.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.bankReconciliationMatch.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.bankPayout.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.financialTransaction.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.settlementBatch.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.auditLog.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.order.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.marketplaceAccount.deleteMany({ where: { workspaceId: { in: wsIds } } });
        await tx.workspace.deleteMany({ where: { id: { in: wsIds } } });
        await tx.$executeRawUnsafe(`SET session_replication_role = 'origin'`);
      },
      { maxWait: 5_000, timeout: 20_000 }
    );
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  await prisma.$disconnect();
});

test("Phase 3.6 Batch 3 Live PostgreSQL — Reconciliation, Bank Payouts, N:M Allocations, Reversals & Discrepancies", async (t) => {
  const originalFetch = globalThis.fetch;
  const ws1 = await createIsolatedWorkspace(t, "ws1");
  const ws2 = await createIsolatedWorkspace(t, "ws2");
  t.mock.reset();
  globalThis.fetch = originalFetch;

  let batchPos1;
  let batchPos2;
  let batchNeg;
  let ftComm1;
  let payout1;

  await t.test("1. Setup SettlementBatches & FinancialTransactions", async () => {
    await prisma.$transaction(async (tx) => {
      batchPos1 = await tx.settlementBatch.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        externalSettlementId: `SET_POS1_${runId}`,
        periodStart: new Date("2026-12-01T00:00:00Z"),
        periodEnd: new Date("2026-12-02T00:00:00Z"),
        settlementDate: new Date("2026-12-02T00:00:00Z"),
        currency: "INR",
        grossCreditsAmount: new Prisma.Decimal("1500.00"),
        totalDeductionsAmount: new Prisma.Decimal("-100.00"),
        expectedPayableAmount: new Prisma.Decimal("1400.00"),
        status: "OPEN",
        idempotencyKey: `sb_pos1_${runId}`,
      },
    });

    await tx.financialTransaction.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        settlementBatchId: batchPos1.id,
        externalOrderId: ws1.orderPrepaid.externalOrderId,
        externalTransactionId: `FT_PRE_${runId}`,
        transactionType: "ORDER_SALE",
        status: "POSTED",
        amount: new Prisma.Decimal("1000.00"),
        currency: "INR",
        occurredAt: new Date("2026-12-01T00:00:00Z"),
        rawRowJson: {},
        rowHash: `h_pre_${runId}`,
        idempotencyKey: `ft_pre_${runId}`,
      },
    });

    await tx.financialTransaction.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        settlementBatchId: batchPos1.id,
        externalOrderId: ws1.orderCodUnverified.externalOrderId,
        externalTransactionId: `FT_COD_${runId}`,
        transactionType: "ORDER_SALE",
        status: "POSTED",
        amount: new Prisma.Decimal("500.00"),
        currency: "INR",
        occurredAt: new Date("2026-12-01T00:00:00Z"),
        rawRowJson: {},
        rowHash: `h_cod_${runId}`,
        idempotencyKey: `ft_cod_${runId}`,
      },
    });

    ftComm1 = await tx.financialTransaction.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        settlementBatchId: batchPos1.id,
        externalTransactionId: `FT_COMM_${runId}`,
        transactionType: "COMMISSION",
        status: "POSTED",
        amount: new Prisma.Decimal("-100.00"),
        currency: "INR",
        occurredAt: new Date("2026-12-01T00:00:00Z"),
        rawRowJson: {},
        rowHash: `h_comm_${runId}`,
        idempotencyKey: `ft_comm_${runId}`,
      },
    });

    batchPos2 = await tx.settlementBatch.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        externalSettlementId: `SET_POS2_${runId}`,
        periodStart: new Date("2026-12-03T00:00:00Z"),
        periodEnd: new Date("2026-12-04T00:00:00Z"),
        settlementDate: new Date("2026-12-04T00:00:00Z"),
        currency: "INR",
        grossCreditsAmount: new Prisma.Decimal("600.00"),
        totalDeductionsAmount: new Prisma.Decimal("0.00"),
        expectedPayableAmount: new Prisma.Decimal("600.00"),
        status: "OPEN",
        idempotencyKey: `sb_pos2_${runId}`,
      },
    });
    await tx.financialTransaction.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        settlementBatchId: batchPos2.id,
        externalOrderId: ws1.orderPrepaid.externalOrderId,
        externalTransactionId: `FT_POS2_${runId}`,
        transactionType: "ORDER_SALE",
        status: "POSTED",
        amount: new Prisma.Decimal("600.00"),
        currency: "INR",
        occurredAt: new Date("2026-12-03T00:00:00Z"),
        rawRowJson: {},
        rowHash: `h_pos2_${runId}`,
        idempotencyKey: `ft_pos2_${runId}`,
      },
    });

    batchNeg = await tx.settlementBatch.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        externalSettlementId: `SET_NEG_${runId}`,
        periodStart: new Date("2026-12-05T00:00:00Z"),
        periodEnd: new Date("2026-12-06T00:00:00Z"),
        settlementDate: new Date("2026-12-06T00:00:00Z"),
        currency: "INR",
        grossCreditsAmount: new Prisma.Decimal("0.00"),
        totalDeductionsAmount: new Prisma.Decimal("-200.00"),
        expectedPayableAmount: new Prisma.Decimal("-200.00"),
        status: "OPEN",
        idempotencyKey: `sb_neg_${runId}`,
      },
    });
    await tx.financialTransaction.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        settlementBatchId: batchNeg.id,
        externalTransactionId: `FT_NEG_${runId}`,
        transactionType: "PENALTY",
        status: "POSTED",
        amount: new Prisma.Decimal("-200.00"),
        currency: "INR",
        occurredAt: new Date("2026-12-05T00:00:00Z"),
        rawRowJson: {},
        rowHash: `h_neg_${runId}`,
        idempotencyKey: `ft_neg_${runId}`,
      },
    });
    });
  });

  await t.test("2. Reconcile SettlementBatch: AUTO_MATCHED, NOT_APPLICABLE & COD_UNVERIFIED discrepancy", async () => {
    const rec = await reconcileSettlementBatch(ws1.ctx, {
      marketplaceAccountId: ws1.accountA.id,
      settlementBatchId: batchPos1.id,
      idempotencyKey: `rec_pos1_${runId}`,
    });
    assert.equal(rec.autoMatchedCount, 2);
    assert.equal(rec.notApplicableCount, 1);
    assert.equal(rec.unmatchedCount, 0);
    assert.equal(rec.discrepanciesOpenedCount, 1); // COD_UNVERIFIED
    assert.equal(rec.settlementBatch.status, "DISPUTED");

    // Idempotent second run opens 0 duplicate discrepancies
    const rec2 = await reconcileSettlementBatch(ws1.ctx, {
      marketplaceAccountId: ws1.accountA.id,
      settlementBatchId: batchPos1.id,
      idempotencyKey: `rec_pos1_2_${runId}`,
    });
    assert.equal(rec2.discrepanciesOpenedCount, 0);
  });

  await t.test("3. BankPayout lifecycle: SELLER_REPORTED -> EVIDENCE_ATTACHED, fail-closed BANK_VERIFIED & UTR uniqueness", async () => {
    const cleanRunId = runId.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    const recPayout = await recordBankPayout(ws1.ctx, {
      marketplaceAccountId: ws1.accountA.id,
      utrNumber: `  utr${cleanRunId}01 `,
      amountReceived: "2000.00",
      currency: "INR",
      receivedAt: new Date("2026-12-07T00:00:00Z"),
      idempotencyKey: `payout_1_${runId}`,
    });
    payout1 = recPayout.payout;
    assert.equal(payout1.utrNumber, `UTR${cleanRunId}01`);
    assert.equal(payout1.verificationLevel, "SELLER_REPORTED");

    // Duplicate UTR rejected
    await assert.rejects(
      () =>
        recordBankPayout(ws1.ctx, {
          marketplaceAccountId: ws1.accountA.id,
          utrNumber: `UTR${cleanRunId}01`,
          amountReceived: "500.00",
          currency: "INR",
          receivedAt: new Date("2026-12-07T00:00:00Z"),
          idempotencyKey: `payout_dup_utr_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "DUPLICATE_UTR_NUMBER"
    );

    // Arbitrary bucket/path/nonexistent object rejected
    await assert.rejects(
      () =>
        attachBankPayoutEvidence(ws1.ctx, {
          bankPayoutId: payout1.id,
          evidenceBucket: "wrong-bucket",
          evidencePath: `${ws1.workspace.id}/payouts/utr1.pdf`,
          idempotencyKey: `ev_bad_bucket_${runId}`,
        }),
      (err) => err.reason === "UNSUPPORTED_EVIDENCE_BUCKET"
    );

    await assert.rejects(
      () =>
        attachBankPayoutEvidence(ws1.ctx, {
          bankPayoutId: payout1.id,
          evidenceBucket: "oms-settlement-imports",
          evidencePath: `${ws2.workspace.id}/payouts/utr1.pdf`,
          idempotencyKey: `ev_bad_path_${runId}`,
        }),
      (err) => err.reason === "INVALID_EVIDENCE_PATH"
    );

    await assert.rejects(
      () =>
        attachBankPayoutEvidence(ws1.ctx, {
          bankPayoutId: payout1.id,
          evidenceBucket: "oms-settlement-imports",
          evidencePath: `${ws1.workspace.id}/payouts/nonexistent-${runId}.pdf`,
          idempotencyKey: `ev_missing_obj_${runId}`,
        }),
      (err) => err.reason === "SETTLEMENT_STORAGE_DOWNLOAD_FAILED"
    );

    // Upload real evidence object to oms-settlement-imports, attach, then clean up
    const realStorage = createDefaultSupabaseSettlementStorage();
    const evPath = `${ws1.workspace.id}/payouts/${runId}-utr1.csv`;
    await realStorage.uploadObject({
      bucket: "oms-settlement-imports",
      path: evPath,
      bytes: Buffer.from(`utr,amount\nUTR${cleanRunId}01,2000.00\n`, "utf8"),
      contentType: "text/csv",
    });
    try {
      const withEv = await attachBankPayoutEvidence(
        ws1.ctx,
        {
          bankPayoutId: payout1.id,
          evidenceBucket: "oms-settlement-imports",
          evidencePath: evPath,
          idempotencyKey: `ev_1_${runId}`,
        },
        realStorage
      );
      assert.equal(withEv.verificationLevel, "EVIDENCE_ATTACHED");
    } finally {
      await realStorage.deleteObject({ bucket: "oms-settlement-imports", path: evPath });
    }

    // BUSINESS_OWNER cannot self-promote payout to BANK_VERIFIED
    await assert.rejects(
      () =>
        verifyBankPayout(ws1.ctx, {
          bankPayoutId: payout1.id,
          idempotencyKey: `ver_fail_${runId}`,
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "INDEPENDENT_BANK_VERIFICATION_REQUIRED"
    );
  });

  await t.test("4. N:M BankReconciliationMatch allocation, negative-batch block, reversal & cross-workspace isolation", async () => {
    // Negative batch allocation rejected
    await assert.rejects(
      () =>
        allocateBankPayout(ws1.ctx, {
          bankPayoutId: payout1.id,
          allocations: [{ settlementBatchId: batchNeg.id, matchedAmount: "100.00" }],
          idempotencyKey: `alloc_neg_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "NON_POSITIVE_BATCH_PAYABLE"
    );

    // Cross-workspace rejected
    await assert.rejects(
      () =>
        allocateBankPayout(ws2.ctx, {
          bankPayoutId: payout1.id,
          allocations: [{ settlementBatchId: batchPos1.id, matchedAmount: "100.00" }],
          idempotencyKey: `alloc_cross_${runId}`,
        }),
      (err) => err instanceof DomainNotFoundError
    );

    // Valid N:M allocation across batchPos1 (1400) and batchPos2 (600)
    const allocRes = await allocateBankPayout(ws1.ctx, {
      bankPayoutId: payout1.id,
      allocations: [
        { settlementBatchId: batchPos1.id, matchedAmount: "1400.00" },
        { settlementBatchId: batchPos2.id, matchedAmount: "600.00" },
      ],
      idempotencyKey: `alloc_ok_${runId}`,
    });
    assert.equal(allocRes.matches.length, 2);

    // Reverse one match and verify capacity restored
    const revMatch = await reverseBankReconciliationMatch(ws1.ctx, {
      matchId: allocRes.matches[1].id,
      reversalReason: "Reallocate batchPos2",
      idempotencyKey: `rev_match_${runId}`,
    });
    assert.equal(revMatch.status, "REVERSED");
  });

  await t.test("5. Compensating FinancialTransaction reversal & Discrepancy resolution/reopen", async () => {
    const revTx = await reverseFinancialTransaction(ws1.ctx, {
      financialTransactionId: ftComm1.id,
      reason: "Fee waiver credit",
      idempotencyKey: `rev_ft_${runId}`,
    });
    assert.equal(revTx.amount.toString(), "100");
    assert.equal(revTx.reversedTransactionId, ftComm1.id);

    const updatedBatch = await prisma.settlementBatch.findUnique({ where: { id: batchPos1.id } });
    assert.equal(updatedBatch?.expectedPayableAmount.toString(), "1500");

    const discs = await prisma.reconciliationDiscrepancy.findMany({
      where: { workspaceId: ws1.workspace.id, settlementBatchId: batchPos1.id },
    });
    assert.equal(discs.length, 1);

    const resolved = await updateDiscrepancyStatus(ws1.ctx, {
      discrepancyId: discs[0].id,
      status: "RESOLVED",
      resolutionNotes: "COD verified via courier",
      idempotencyKey: `disc_res_${runId}`,
    });
    assert.equal(resolved.status, "RESOLVED");

    const reopened = await reopenDiscrepancy(ws1.ctx, {
      discrepancyId: discs[0].id,
      reopenReason: "Re-audit requested",
      idempotencyKey: `disc_reopen_${runId}`,
    });
    assert.equal(reopened.status, "OPEN");
    assert.equal(reopened.reopenCount, 1);

    // Invalid reopen on already OPEN discrepancy
    await assert.rejects(
      () =>
        reopenDiscrepancy(ws1.ctx, {
          discrepancyId: discs[0].id,
          reopenReason: "Double reopen",
          idempotencyKey: `disc_reopen_bad_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_DISCREPANCY_REOPEN"
    );

    // Resolve and test invalid transition RESOLVED -> UNDER_REVIEW
    await updateDiscrepancyStatus(ws1.ctx, {
      discrepancyId: discs[0].id,
      status: "RESOLVED",
      resolutionNotes: "Re-verified",
      idempotencyKey: `disc_res2_${runId}`,
    });
    await assert.rejects(
      () =>
        updateDiscrepancyStatus(ws1.ctx, {
          discrepancyId: discs[0].id,
          status: "UNDER_REVIEW",
          resolutionNotes: "Invalid transition",
          idempotencyKey: `disc_bad_trans_${runId}`,
        }),
      (err) => err instanceof DomainConflictError && err.reason === "INVALID_DISCREPANCY_TRANSITION"
    );
  });

  await t.test("6. Concurrency & Idempotency: allocateBankPayout race, UTR race & reconcileSettlementBatch race", async () => {
    const cleanRunId = runId.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    // Concurrent recordBankPayout with same UTR -> 1 wins, 1 rejects
    const [u1, u2] = await Promise.allSettled([
      recordBankPayout(ws1.ctx, {
        marketplaceAccountId: ws1.accountA.id,
        utrNumber: `RACEUTR${cleanRunId}`,
        amountReceived: "500.00",
        currency: "INR",
        receivedAt: new Date("2026-12-08T00:00:00Z"),
        idempotencyKey: `race_utr_1_${runId}`,
      }),
      recordBankPayout(ws1.ctx, {
        marketplaceAccountId: ws1.accountA.id,
        utrNumber: `RACEUTR${cleanRunId}`,
        amountReceived: "500.00",
        currency: "INR",
        receivedAt: new Date("2026-12-08T00:00:00Z"),
        idempotencyKey: `race_utr_2_${runId}`,
      }),
    ]);
    assert.equal([u1, u2].filter((r) => r.status === "fulfilled").length, 1);
    assert.equal([u1, u2].filter((r) => r.status === "rejected").length, 1);

    // Idempotent allocateBankPayout replay
    const replayAlloc = await allocateBankPayout(ws1.ctx, {
      bankPayoutId: payout1.id,
      allocations: [{ settlementBatchId: batchPos2.id, matchedAmount: "600.00" }],
      idempotencyKey: `alloc_ok_${runId}`,
    });
    assert.equal(replayAlloc.idempotent, true);

    // Concurrent allocateBankPayout competing for remaining 600.00 on batchPos2 -> 1 wins, 1 rejects
    const racePayout = [u1, u2].find((r) => r.status === "fulfilled").value.payout;
    const [a1, a2] = await Promise.allSettled([
      allocateBankPayout(ws1.ctx, {
        bankPayoutId: racePayout.id,
        allocations: [{ settlementBatchId: batchPos2.id, matchedAmount: "400.00" }],
        idempotencyKey: `race_alloc_1_${runId}`,
      }),
      allocateBankPayout(ws1.ctx, {
        bankPayoutId: racePayout.id,
        allocations: [{ settlementBatchId: batchPos2.id, matchedAmount: "400.00" }],
        idempotencyKey: `race_alloc_2_${runId}`,
      }),
    ]);
    assert.equal([a1, a2].filter((r) => r.status === "fulfilled").length, 1);
    assert.equal([a1, a2].filter((r) => r.status === "rejected").length, 1);

    // Concurrent reconcileSettlementBatch -> both succeed without duplicate discrepancies
    const [r1, r2] = await Promise.all([
      reconcileSettlementBatch(ws1.ctx, {
        marketplaceAccountId: ws1.accountA.id,
        settlementBatchId: batchPos1.id,
        idempotencyKey: `race_rec_1_${runId}`,
      }),
      reconcileSettlementBatch(ws1.ctx, {
        marketplaceAccountId: ws1.accountA.id,
        settlementBatchId: batchPos1.id,
        idempotencyKey: `race_rec_2_${runId}`,
      }),
    ]);
    assert.equal(r1.discrepanciesOpenedCount + r2.discrepanciesOpenedCount, 0);
  });
});
