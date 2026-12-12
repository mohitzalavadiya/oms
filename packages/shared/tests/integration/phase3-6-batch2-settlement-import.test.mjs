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
  createSettlementImportProfile,
  archiveSettlementImportProfile,
  listSettlementImportProfiles,
  getSettlementImportProfileById,
  previewSettlementImport,
  commitSettlementImport,
  DomainConflictError,
  DomainNotFoundError,
  IdempotencyConflictError,
  ProviderUnavailableError,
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

const runId = `p36b2_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
const manifest = {
  users: [],
  workspaces: [],
};

function makeMemoryStorageAdapter() {
  const objects = new Map();
  const deletedPaths = [];
  return {
    objects,
    deletedPaths,
    adapter: {
      async uploadObject({ bucket, path: objPath, bytes, contentType }) {
        objects.set(`${bucket}/${objPath}`, {
          bytes: Buffer.from(bytes),
          contentType,
        });
      },
      async deleteObject({ bucket, path: objPath }) {
        const key = `${bucket}/${objPath}`;
        deletedPaths.push(key);
        objects.delete(key);
      },
    },
  };
}

function makeProfileDto(marketplaceAccountId, profileName = "Meesho Standard", overrides = {}) {
  return {
    marketplaceAccountId,
    profileName,
    fileFormat: "CSV",
    columnMapping: {
      externalSettlementId: "settlement_id",
      settlementDate: "settlement_date",
      externalTransactionId: "tx_id",
      transactionType: "tx_type",
      amount: "amount_inr",
      occurredAt: "tx_date",
      externalOrderId: "order_ref",
      currency: "currency",
    },
    transactionTypeMapping: {
      SALE: "ORDER_SALE",
      COMM: "COMMISSION",
      REFUND: "REFUND_DEDUCTION",
      TCS: "TAX_WITHHOLDING_TCS",
    },
    signConvention: {
      mode: "SIGNED_AMOUNT",
    },
    requiredFields: {
      requireExternalTransactionId: false,
      requireExternalOrderIdForOrderTypes: false,
      dateFormatMode: "AUTO_IST",
    },
    ...overrides,
  };
}

async function createIsolatedWorkspace(t, suffix) {
  const user = await prisma.user.create({
    data: {
      authUserId: `auth_${runId}_${suffix}`,
      fullName: `P36B2 User ${suffix}`,
      email: `${runId}_${suffix}@oms-test.local`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `P36B2 WS ${suffix}`, ownerId: user.id },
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

  const orderA = await prisma.order.create({
    data: {
      workspaceId: workspace.id,
      marketplaceAccountId: accountA.id,
      channel: "MEESHO",
      externalOrderId: `ORD_A_${runId}_${suffix}`,
      paymentMethod: "PREPAID",
      subtotalAmount: new Prisma.Decimal("1000.00"),
      totalAmount: new Prisma.Decimal("1000.00"),
      orderedAt: new Date(),
    },
  });

  const resolvedAuth = await mintTenantContextViaServerAuth(t, {
    userId: user.id,
    workspaceId: workspace.id,
  });
  const ctx = resolvedAuth.tenantContext;

  return { user, workspace, accountA, accountB, orderA, ctx };
}

after(async () => {
  if (manifest.workspaces.length > 0) {
    const wsIds = manifest.workspaces;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(
        `ALTER TABLE "FinancialTransaction" DISABLE TRIGGER "FinancialTransaction_posted_immutable_trg"`
      );
      await tx.$executeRawUnsafe(
        `ALTER TABLE "FinancialTransaction" DISABLE TRIGGER "SettlementBatch_tx_totals_reconcile_trg"`
      );
      await tx.$executeRawUnsafe(
        `ALTER TABLE "BankReconciliationMatch" DISABLE TRIGGER "BankReconciliationMatch_reconcile_trg"`
      );
      await tx.$executeRawUnsafe(
        `ALTER TABLE "SettlementImportProfile" DISABLE TRIGGER "SettlementImportProfile_immutable_trg"`
      );

      await tx.reconciliationDiscrepancy.deleteMany({
        where: { workspaceId: { in: wsIds } },
      });
      await tx.bankReconciliationMatch.deleteMany({
        where: { workspaceId: { in: wsIds } },
      });
      await tx.bankPayout.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.financialTransaction.deleteMany({
        where: { workspaceId: { in: wsIds }, reversedTransactionId: { not: null } },
      });
      await tx.financialTransaction.deleteMany({
        where: { workspaceId: { in: wsIds } },
      });
      await tx.settlementBatch.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.settlementImportBatch.deleteMany({
        where: { workspaceId: { in: wsIds } },
      });
      await tx.settlementImportProfile.deleteMany({
        where: { workspaceId: { in: wsIds } },
      });
      await tx.auditLog.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.order.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.marketplaceAccount.deleteMany({
        where: { workspaceId: { in: wsIds } },
      });
      await tx.workspace.deleteMany({ where: { id: { in: wsIds } } });

      await tx.$executeRawUnsafe(
        `ALTER TABLE "FinancialTransaction" ENABLE TRIGGER "FinancialTransaction_posted_immutable_trg"`
      );
      await tx.$executeRawUnsafe(
        `ALTER TABLE "FinancialTransaction" ENABLE TRIGGER "SettlementBatch_tx_totals_reconcile_trg"`
      );
      await tx.$executeRawUnsafe(
        `ALTER TABLE "BankReconciliationMatch" ENABLE TRIGGER "BankReconciliationMatch_reconcile_trg"`
      );
      await tx.$executeRawUnsafe(
        `ALTER TABLE "SettlementImportProfile" ENABLE TRIGGER "SettlementImportProfile_immutable_trg"`
      );
    });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  await prisma.$disconnect();
});

test("Phase 3.6 Batch 2 Live PostgreSQL — Settlement Profiles, Preview, Atomic Commit, Duplicates & Quarantine", async (t) => {
  const originalFetch = globalThis.fetch;
  const ws1 = await createIsolatedWorkspace(t, "ws1");
  const ws2 = await createIsolatedWorkspace(t, "ws2");
  // Restore globalThis.fetch after minting TenantContexts so subtest 7 hits real Supabase Storage.
  t.mock.reset();
  globalThis.fetch = originalFetch;

  let profileV1;
  let profileV2;
  let profileOtherName;

  await t.test("1. Workspace/account-scoped profile creation, versioning, listing & archival", async () => {
    profileV1 = (
      await createSettlementImportProfile(
        ws1.ctx,
        makeProfileDto(ws1.accountA.id, "Meesho Standard", {
          idempotencyKey: `prof_v1_${runId}`,
        })
      )
    ).profile;
    assert.equal(profileV1.version, 1);
    assert.equal(profileV1.status, "ACTIVE");

    profileV2 = (
      await createSettlementImportProfile(
        ws1.ctx,
        makeProfileDto(ws1.accountA.id, "Meesho Standard", {
          idempotencyKey: `prof_v2_${runId}`,
        })
      )
    ).profile;
    assert.equal(profileV2.version, 2);

    profileOtherName = (
      await createSettlementImportProfile(
        ws1.ctx,
        makeProfileDto(ws1.accountA.id, "Meesho Alt Profile", {
          idempotencyKey: `prof_alt_${runId}`,
        })
      )
    ).profile;
    assert.equal(profileOtherName.version, 1);

    const listed = await listSettlementImportProfiles(ws1.ctx, {
      marketplaceAccountId: ws1.accountA.id,
    });
    assert.equal(listed.length, 3);

    // Cross-workspace isolation
    await assert.rejects(
      () => getSettlementImportProfileById(ws2.ctx, profileV1.id),
      (err) => err instanceof DomainNotFoundError
    );

    // Cross-workspace account reference rejected
    await assert.rejects(
      () =>
        createSettlementImportProfile(
          ws2.ctx,
          makeProfileDto(ws1.accountA.id, "Hijack", {
            idempotencyKey: `prof_hijack_${runId}`,
          })
        ),
      (err) => err instanceof DomainNotFoundError
    );

    // Archive v1 (already archived by v2 creation, verify idempotent archival state)
    const archivedV1 = (
      await archiveSettlementImportProfile(ws1.ctx, {
        profileId: profileV1.id,
        idempotencyKey: `prof_archive_v1_${runId}`,
      })
    ).profile;
    assert.equal(archivedV1.status, "ARCHIVED");
  });

  const csvFile1 = Buffer.from(
    [
      "settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency",
      `SET_1_${runId},2026-12-01,TX_SALE_1_${runId},SALE,1000.00,2026-12-01,${ws1.orderA.externalOrderId},INR`,
      `SET_1_${runId},2026-12-01,TX_COMM_1_${runId},COMM,-120.50,2026-12-01,${ws1.orderA.externalOrderId},INR`,
      `SET_1_${runId},2026-12-01,TX_TCS_1_${runId},TCS,-10.00,2026-12-01,UNMATCHED_ORD_1,INR`,
    ].join("\n"),
    "utf8"
  );
  const shaFile1 = crypto.createHash("sha256").update(csvFile1).digest("hex");

  await t.test("2. Preview does not mutate ledger and rejects archived profile", async () => {
    await assert.rejects(
      () =>
        previewSettlementImport(ws1.ctx, {
          marketplaceAccountId: ws1.accountA.id,
          importProfileId: profileV1.id,
          fileBytes: csvFile1,
        }),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "SETTLEMENT_PROFILE_ARCHIVED"
    );

    const previewRes = await previewSettlementImport(ws1.ctx, {
      marketplaceAccountId: ws1.accountA.id,
      importProfileId: profileV2.id,
      fileBytes: csvFile1,
    });
    assert.equal(previewRes.fileSha256, shaFile1);
    assert.equal(previewRes.preview.errors.length, 0);
    assert.equal(previewRes.preview.summary.validNewCount, 3);
    assert.equal(previewRes.preview.summary.expectedPayablePaise, 86950);

    const txCount = await prisma.financialTransaction.count({
      where: { workspaceId: ws1.workspace.id },
    });
    assert.equal(txCount, 0);
  });

  await t.test("3. Atomic commit ingests SettlementBatch + FinancialTransactions, links Order, and preserves profile immutability", async () => {
    const storage = makeMemoryStorageAdapter();
    const commitRes = await commitSettlementImport(
      ws1.ctx,
      {
        marketplaceAccountId: ws1.accountA.id,
        importProfileId: profileV2.id,
        expectedFileSha256: shaFile1,
        fileName: "meesho-dec-1.csv",
        fileMimeType: "text/csv",
        idempotencyKey: `commit_1_${runId}`,
      },
      csvFile1,
      storage.adapter
    );

    assert.equal(commitRes.idempotent, false);
    assert.equal(commitRes.importedTransactionsCount, 3);
    assert.equal(commitRes.duplicateRowsCount, 0);
    assert.equal(commitRes.quarantinedConflictsCount, 0);
    assert.equal(commitRes.settlementBatches.length, 1);
    assert.equal(commitRes.settlementBatches[0].expectedPayableAmount.toString(), "869.5");
    assert.equal(commitRes.settlementBatches[0].grossCreditsAmount.toString(), "1000");
    assert.equal(commitRes.settlementBatches[0].totalDeductionsAmount.toString(), "-130.5");
    assert.equal(storage.objects.size, 1);

    const matchedTx = await prisma.financialTransaction.findFirst({
      where: {
        workspaceId: ws1.workspace.id,
        externalTransactionId: `TX_SALE_1_${runId}`,
      },
    });
    assert.equal(matchedTx?.orderId, ws1.orderA.id);

    const unmatchedTx = await prisma.financialTransaction.findFirst({
      where: {
        workspaceId: ws1.workspace.id,
        externalTransactionId: `TX_TCS_1_${runId}`,
      },
    });
    assert.equal(unmatchedTx?.orderId, null);

    // Profile v2 is now referenced -> DB trigger prevents mutating columnMappingJson
    await assert.rejects(
      () =>
        prisma.settlementImportProfile.update({
          where: { id: profileV2.id },
          data: { columnMappingJson: { tampered: true } },
        }),
      /immutable|cannot modify/i
    );
  });

  await t.test("4. Idempotent replay succeeds; changed payload with same key conflicts; same file with different profile is blocked", async () => {
    const storage = makeMemoryStorageAdapter();
    const replayRes = await commitSettlementImport(
      ws1.ctx,
      {
        marketplaceAccountId: ws1.accountA.id,
        importProfileId: profileV2.id,
        expectedFileSha256: shaFile1,
        fileName: "meesho-dec-1.csv",
        fileMimeType: "text/csv",
        idempotencyKey: `commit_1_${runId}`,
      },
      csvFile1,
      storage.adapter
    );
    assert.equal(replayRes.idempotent, true);
    assert.equal(storage.objects.size, 0); // Fast replay skips re-upload

    // Same idempotencyKey + different file -> IdempotencyConflictError
    const otherCsv = Buffer.from(
      `settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency\nSET_X_${runId},2026-12-01,TX_X_${runId},SALE,10.00,2026-12-01,,INR\n`,
      "utf8"
    );
    const otherSha = crypto.createHash("sha256").update(otherCsv).digest("hex");
    await assert.rejects(
      () =>
        commitSettlementImport(
          ws1.ctx,
          {
            marketplaceAccountId: ws1.accountA.id,
            importProfileId: profileV2.id,
            expectedFileSha256: otherSha,
            fileName: "other.csv",
            fileMimeType: "text/csv",
            idempotencyKey: `commit_1_${runId}`,
          },
          otherCsv,
          storage.adapter
        ),
      (err) => err instanceof IdempotencyConflictError
    );

    // Same file SHA-256 + different profile -> 409 PROFILE_REPROCESS_BLOCKED
    await assert.rejects(
      () =>
        commitSettlementImport(
          ws1.ctx,
          {
            marketplaceAccountId: ws1.accountA.id,
            importProfileId: profileOtherName.id,
            expectedFileSha256: shaFile1,
            fileName: "meesho-dec-1.csv",
            fileMimeType: "text/csv",
            idempotencyKey: `commit_reprocess_${runId}`,
          },
          csvFile1,
          storage.adapter
        ),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "PROFILE_REPROCESS_BLOCKED"
    );
  });

  await t.test("5. Exact duplicate skipped + changed-payload duplicate quarantined as DUPLICATE_CONFLICT without overwriting posted history", async () => {
    const storage = makeMemoryStorageAdapter();
    const csvFile2 = Buffer.from(
      [
        "settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency",
        // Exact duplicate of TX_SALE_1 -> skipped
        `SET_1_${runId},2026-12-01,TX_SALE_1_${runId},SALE,1000.00,2026-12-01,${ws1.orderA.externalOrderId},INR`,
        // Changed amount for TX_COMM_1 (was -120.50, now -199.00) -> quarantined!
        `SET_2_${runId},2026-12-02,TX_COMM_1_${runId},COMM,-199.00,2026-12-02,${ws1.orderA.externalOrderId},INR`,
        // Negative batch payable test in SET_2: +100.00 and -250.00 = -150.00
        `SET_2_${runId},2026-12-02,TX_SALE_2_${runId},SALE,100.00,2026-12-02,,INR`,
        `SET_2_${runId},2026-12-02,TX_REF_2_${runId},REFUND,-250.00,2026-12-02,,INR`,
      ].join("\n"),
      "utf8"
    );
    const shaFile2 = crypto.createHash("sha256").update(csvFile2).digest("hex");

    const res2 = await commitSettlementImport(
      ws1.ctx,
      {
        marketplaceAccountId: ws1.accountA.id,
        importProfileId: profileV2.id,
        expectedFileSha256: shaFile2,
        fileName: "meesho-dec-2.csv",
        fileMimeType: "text/csv",
        idempotencyKey: `commit_2_${runId}`,
      },
      csvFile2,
      storage.adapter
    );

    assert.equal(res2.importedTransactionsCount, 2);
    assert.equal(res2.duplicateRowsCount, 1);
    assert.equal(res2.quarantinedConflictsCount, 1);
    assert.equal(res2.settlementBatches.length, 1);
    assert.equal(
      res2.settlementBatches[0].expectedPayableAmount.toString(),
      "-150"
    );

    // Original posted TX_COMM_1 must remain -120.50
    const origComm = await prisma.financialTransaction.findFirst({
      where: {
        workspaceId: ws1.workspace.id,
        externalTransactionId: `TX_COMM_1_${runId}`,
      },
    });
    assert.equal(origComm?.amount.toString(), "-120.5");

    const conflictDiscrepancy = await prisma.reconciliationDiscrepancy.findFirst({
      where: {
        workspaceId: ws1.workspace.id,
        category: "DUPLICATE_CONFLICT",
      },
    });
    assert.ok(conflictDiscrepancy);
    assert.equal(conflictDiscrepancy.varianceAmount.toString(), "-78.5");
  });

  await t.test("6. Storage failure fails closed and concurrent duplicate imports cannot double-ingest", async () => {
    const failingStorage = {
      async uploadObject() {
        throw new ProviderUnavailableError(
          "Bucket oms-settlement-imports missing",
          "SETTLEMENT_STORAGE_UPLOAD_FAILED"
        );
      },
      async deleteObject() {},
    };
    const csvFile3 = Buffer.from(
      `settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency\nSET_3_${runId},2026-12-03,TX_3_${runId},SALE,250.00,2026-12-03,,INR\n`,
      "utf8"
    );
    const sha3 = crypto.createHash("sha256").update(csvFile3).digest("hex");

    await assert.rejects(
      () =>
        commitSettlementImport(
          ws1.ctx,
          {
            marketplaceAccountId: ws1.accountA.id,
            importProfileId: profileV2.id,
            expectedFileSha256: sha3,
            fileName: "meesho-dec-3.csv",
            fileMimeType: "text/csv",
            idempotencyKey: `commit_3_fail_${runId}`,
          },
          csvFile3,
          failingStorage
        ),
      (err) => err instanceof ProviderUnavailableError
    );

    // Concurrent duplicate commits with different idempotencyKeys for the same file
    const storageRace = makeMemoryStorageAdapter();
    const [r1, r2] = await Promise.allSettled([
      commitSettlementImport(
        ws1.ctx,
        {
          marketplaceAccountId: ws1.accountA.id,
          importProfileId: profileV2.id,
          expectedFileSha256: sha3,
          fileName: "meesho-dec-3.csv",
          fileMimeType: "text/csv",
          idempotencyKey: `commit_3_race_a_${runId}`,
        },
        csvFile3,
        storageRace.adapter
      ),
      commitSettlementImport(
        ws1.ctx,
        {
          marketplaceAccountId: ws1.accountA.id,
          importProfileId: profileV2.id,
          expectedFileSha256: sha3,
          fileName: "meesho-dec-3.csv",
          fileMimeType: "text/csv",
          idempotencyKey: `commit_3_race_b_${runId}`,
        },
        csvFile3,
        storageRace.adapter
      ),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    // Loser must have cleaned up its uploaded Storage object
    assert.equal(storageRace.deletedPaths.length, 1);

    const tx3Count = await prisma.financialTransaction.count({
      where: {
        workspaceId: ws1.workspace.id,
        externalTransactionId: `TX_3_${runId}`,
      },
    });
    assert.equal(tx3Count, 1);
  });

  await t.test("7. Real Supabase Storage (oms-settlement-imports): upload, SHA-256 download, delete & compensating cleanup", async () => {
    const realStorage = createDefaultSupabaseSettlementStorage();
    const bucket = "oms-settlement-imports";
    const objPath = `${ws1.workspace.id}/smoke/${runId}-smoke.csv`;
    const smokeBytes = Buffer.from(`settlement_id,tx_id\nSET_SMOKE_${runId},TX_SMOKE\n`, "utf8");
    const expectedSha = crypto.createHash("sha256").update(smokeBytes).digest("hex");

    await realStorage.uploadObject({
      bucket,
      path: objPath,
      bytes: smokeBytes,
      contentType: "text/csv",
    });

    try {
      const downloaded = await realStorage.downloadObject({ bucket, path: objPath });
      const actualSha = crypto.createHash("sha256").update(downloaded).digest("hex");
      assert.equal(actualSha, expectedSha);
    } finally {
      await realStorage.deleteObject({ bucket, path: objPath });
    }

    // Verify deleted object is no longer downloadable
    await assert.rejects(
      () => realStorage.downloadObject({ bucket, path: objPath }),
      (err) => err instanceof ProviderUnavailableError
    );

    // Real Storage compensating cleanup on failed DB commit (DUPLICATE_IMPORT_FILE triggers DB rejection after upload)
    let capturedPath = null;
    const trackingRealStorage = {
      async uploadObject(params) {
        capturedPath = params.path;
        return realStorage.uploadObject(params);
      },
      async deleteObject(params) {
        return realStorage.deleteObject(params);
      },
    };

    await assert.rejects(
      () =>
        commitSettlementImport(
          ws1.ctx,
          {
            marketplaceAccountId: ws1.accountA.id,
            importProfileId: profileV2.id, // ACTIVE -> uploads to Storage, then fails inside DB tx with DUPLICATE_IMPORT_FILE
            expectedFileSha256: shaFile1,
            fileName: "duplicate-fail.csv",
            fileMimeType: "text/csv",
            idempotencyKey: `commit_real_storage_fail_${runId}`,
          },
          csvFile1,
          trackingRealStorage
        ),
      (err) =>
        err instanceof DomainConflictError &&
        err.reason === "DUPLICATE_IMPORT_FILE"
    );

    assert.ok(capturedPath);
    await assert.rejects(
      () => realStorage.downloadObject({ bucket, path: capturedPath }),
      (err) => err instanceof ProviderUnavailableError
    );
  });
});
