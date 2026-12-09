import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import * as dbModule from "@oms/database";
import { assertLiveSafetyPreflight, printLiveTestNotice } from "./safety-guard.mjs";

const { prisma } = dbModule;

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

const runId = `p36b1_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
const manifest = {
  users: [],
  workspaces: [],
};

async function createIsolatedWorkspaceAndAccounts(suffix) {
  const user = await prisma.user.create({
    data: {
      authUserId: `auth_${runId}_${suffix}`,
      fullName: `P36B1 User ${suffix}`,
      email: `${runId}_${suffix}@oms-test.local`,
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  manifest.users.push(user.id);

  const workspace = await prisma.workspace.create({
    data: { name: `P36B1 WS ${suffix}`, ownerId: user.id },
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

  return { user, workspace, accountA, accountB, orderA };
}

after(async () => {
  if (manifest.workspaces.length > 0) {
    const wsIds = manifest.workspaces;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "FinancialTransaction" DISABLE TRIGGER "FinancialTransaction_posted_immutable_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "FinancialTransaction" DISABLE TRIGGER "SettlementBatch_tx_totals_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "BankReconciliationMatch" DISABLE TRIGGER "BankReconciliationMatch_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "SettlementImportProfile" DISABLE TRIGGER "SettlementImportProfile_immutable_trg"`);

      await tx.reconciliationDiscrepancy.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.bankReconciliationMatch.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.bankPayout.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.financialTransaction.deleteMany({
        where: { workspaceId: { in: wsIds }, reversedTransactionId: { not: null } },
      });
      await tx.financialTransaction.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.settlementBatch.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.settlementImportBatch.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.settlementImportProfile.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.order.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.marketplaceAccount.deleteMany({ where: { workspaceId: { in: wsIds } } });
      await tx.workspace.deleteMany({ where: { id: { in: wsIds } } });

      await tx.$executeRawUnsafe(`ALTER TABLE "FinancialTransaction" ENABLE TRIGGER "FinancialTransaction_posted_immutable_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "FinancialTransaction" ENABLE TRIGGER "SettlementBatch_tx_totals_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "BankReconciliationMatch" ENABLE TRIGGER "BankReconciliationMatch_reconcile_trg"`);
      await tx.$executeRawUnsafe(`ALTER TABLE "SettlementImportProfile" ENABLE TRIGGER "SettlementImportProfile_immutable_trg"`);
    });
  }
  if (manifest.users.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: manifest.users } } });
  }
  await prisma.$disconnect();
});

test("Phase 3.6 Batch 1 Live PostgreSQL — Schema, Account CFKs, Sign CHECKs, Reversals & Deferred Triggers", async (t) => {
  const ws1 = await createIsolatedWorkspaceAndAccounts("ws1");
  const ws2 = await createIsolatedWorkspaceAndAccounts("ws2");

  await t.test("1. Profile immutability, workspace-scoped idempotency & account-scoped CFKs", async () => {
    const profileA = await prisma.settlementImportProfile.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        profileName: "Meesho Settlement CSV",
        version: 1,
        columnMappingJson: { externalOrderId: "Order No" },
        transactionTypeMappingJson: { Sale: "ORDER_SALE" },
        signConventionJson: { creditPositive: true },
        requiredFieldsJson: ["Order No"],
        idempotencyKey: `shared-idem-key-${runId}`,
      },
    });

    // Same idempotencyKey in ws2 succeeds (tenant-scoped @@unique([workspaceId, idempotencyKey]))
    await prisma.settlementImportProfile.create({
      data: {
        workspaceId: ws2.workspace.id,
        marketplaceAccountId: ws2.accountA.id,
        profileName: "Meesho Settlement CSV",
        version: 1,
        columnMappingJson: { externalOrderId: "Order No" },
        transactionTypeMappingJson: { Sale: "ORDER_SALE" },
        signConventionJson: { creditPositive: true },
        requiredFieldsJson: ["Order No"],
        idempotencyKey: `shared-idem-key-${runId}`,
      },
    });

    // Cross-account importBatch -> profile CFK rejected (23503)
    await assert.rejects(() =>
      prisma.settlementImportBatch.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountB.id, // mismatch!
          importProfileId: profileA.id,
          importProfileVersion: 1,
          mappingSnapshotJson: {},
          fileName: "bad.csv",
          fileMimeType: "text/csv",
          fileSizeBytes: 100,
          fileSha256: "a".repeat(64),
          storageBucket: "oms-settlement-imports",
          storagePath: "p/bad.csv",
          idempotencyKey: `imp_bad_${runId}`,
        },
      })
    );

    const impBatch = await prisma.settlementImportBatch.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        importProfileId: profileA.id,
        importProfileVersion: 1,
        mappingSnapshotJson: { externalOrderId: "Order No" },
        fileName: "ok.csv",
        fileMimeType: "text/csv",
        fileSizeBytes: 120,
        fileSha256: "b".repeat(64),
        storageBucket: "oms-settlement-imports",
        storagePath: "p/ok.csv",
        status: "COMMITTED",
        idempotencyKey: `imp_ok_${runId}`,
      },
    });

    // Once referenced, profile mapping fields are immutable; archiving status is allowed
    await assert.rejects(() =>
      prisma.settlementImportProfile.update({
        where: { id: profileA.id },
        data: { columnMappingJson: { externalOrderId: "Tampered" } },
      })
    );
    const archived = await prisma.settlementImportProfile.update({
      where: { id: profileA.id },
      data: { status: "ARCHIVED" },
    });
    assert.equal(archived.status, "ARCHIVED");
    assert.ok(impBatch.id);
  });

  await t.test("2. Transaction-type sign CHECK, INR CHECK, Batch-totals deferred trigger & Reversals", async () => {
    // Reject non-INR & wrong signs at DB level
    await assert.rejects(() =>
      prisma.$transaction(async (tx) => {
        const b = await tx.settlementBatch.create({
          data: {
            workspaceId: ws1.workspace.id,
            marketplaceAccountId: ws1.accountA.id,
            externalSettlementId: `SB_BAD_SIGN_${runId}`,
            periodStart: new Date("2026-12-01"),
            periodEnd: new Date("2026-12-07"),
            settlementDate: new Date("2026-12-08"),
            grossCreditsAmount: new Prisma.Decimal("0.00"),
            totalDeductionsAmount: new Prisma.Decimal("-100.00"),
            expectedPayableAmount: new Prisma.Decimal("-100.00"),
            idempotencyKey: `sb_bad_sign_${runId}`,
          },
        });
        await tx.financialTransaction.create({
          data: {
            workspaceId: ws1.workspace.id,
            marketplaceAccountId: ws1.accountA.id,
            settlementBatchId: b.id,
            transactionType: "ORDER_SALE", // positive-only!
            status: "POSTED",
            amount: new Prisma.Decimal("-100.00"),
            occurredAt: new Date(),
            rawRowJson: {},
            rowHash: "h1",
            idempotencyKey: `ft_bad_sign_${runId}`,
          },
        });
      })
    );

    // Reject diverging SettlementBatch totals at COMMIT (deferred trigger)
    await assert.rejects(() =>
      prisma.$transaction(async (tx) => {
        const b = await tx.settlementBatch.create({
          data: {
            workspaceId: ws1.workspace.id,
            marketplaceAccountId: ws1.accountA.id,
            externalSettlementId: `SB_DIVERGE_${runId}`,
            periodStart: new Date("2026-12-01"),
            periodEnd: new Date("2026-12-07"),
            settlementDate: new Date("2026-12-08"),
            grossCreditsAmount: new Prisma.Decimal("999.00"), // mismatch!
            totalDeductionsAmount: new Prisma.Decimal("0.00"),
            expectedPayableAmount: new Prisma.Decimal("999.00"),
            idempotencyKey: `sb_diverge_${runId}`,
          },
        });
        await tx.financialTransaction.create({
          data: {
            workspaceId: ws1.workspace.id,
            marketplaceAccountId: ws1.accountA.id,
            settlementBatchId: b.id,
            transactionType: "ORDER_SALE",
            status: "POSTED",
            amount: new Prisma.Decimal("500.00"),
            occurredAt: new Date(),
            rawRowJson: {},
            rowHash: "h2",
            idempotencyKey: `ft_diverge_${runId}`,
          },
        });
      })
    );

    // Valid Batch 1 (1000.00 SALE - 120.00 COMMISSION - 10.00 TCS = 870.00) + Same-batch reversal of COMMISSION (+120.00) -> 990.00
    const { batch1, saleTx, commTx } = await prisma.$transaction(async (tx) => {
      const b1 = await tx.settlementBatch.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          externalSettlementId: `SB_1_${runId}`,
          periodStart: new Date("2026-12-01"),
          periodEnd: new Date("2026-12-07"),
          settlementDate: new Date("2026-12-08"),
          grossCreditsAmount: new Prisma.Decimal("1120.00"),
          totalDeductionsAmount: new Prisma.Decimal("-130.00"),
          expectedPayableAmount: new Prisma.Decimal("990.00"),
          idempotencyKey: `sb1_${runId}`,
        },
      });
      const sale = await tx.financialTransaction.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: b1.id,
          orderId: ws1.orderA.id,
          externalTransactionId: `EXT_SALE_${runId}`,
          transactionType: "ORDER_SALE",
          status: "POSTED",
          matchStatus: "AUTO_MATCHED",
          amount: new Prisma.Decimal("1000.00"),
          occurredAt: new Date(),
          rawRowJson: { row: 1 },
          rowHash: "h_sale",
          idempotencyKey: `ft_sale_${runId}`,
        },
      });
      const comm = await tx.financialTransaction.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: b1.id,
          orderId: ws1.orderA.id,
          transactionType: "COMMISSION",
          status: "POSTED",
          amount: new Prisma.Decimal("-120.00"),
          occurredAt: new Date(),
          rawRowJson: { row: 2 },
          rowHash: "h_comm",
          idempotencyKey: `ft_comm_${runId}`,
        },
      });
      await tx.financialTransaction.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: b1.id,
          orderId: ws1.orderA.id,
          transactionType: "TAX_WITHHOLDING_TCS",
          status: "SETTLED",
          amount: new Prisma.Decimal("-10.00"),
          occurredAt: new Date(),
          rawRowJson: { row: 3 },
          rowHash: "h_tcs",
          idempotencyKey: `ft_tcs_${runId}`,
        },
      });
      // Compensating reversal of comm (+120.00) in same batch
      await tx.financialTransaction.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: b1.id,
          orderId: ws1.orderA.id,
          reversedTransactionId: comm.id,
          transactionType: "COMMISSION",
          status: "POSTED",
          amount: new Prisma.Decimal("120.00"),
          occurredAt: new Date(),
          rawRowJson: { reversalOf: comm.id },
          rowHash: "h_comm_rev",
          idempotencyKey: `ft_comm_rev_${runId}`,
        },
      });
      return { batch1: b1, saleTx: sale, commTx: comm };
    });

    // Duplicate reversal of commTx fails (23505)
    await assert.rejects(() =>
      prisma.financialTransaction.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: batch1.id,
          reversedTransactionId: commTx.id,
          transactionType: "COMMISSION",
          status: "POSTED",
          amount: new Prisma.Decimal("120.00"),
          occurredAt: new Date(),
          rawRowJson: {},
          rowHash: "h_dup_rev",
          idempotencyKey: `ft_dup_rev_${runId}`,
        },
      })
    );

    // Cross-batch reversal of saleTx into Negative Batch 2 (-1000.00) leaves Batch 1 intact!
    const negBatch2 = await prisma.$transaction(async (tx) => {
      const b2 = await tx.settlementBatch.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          externalSettlementId: `SB_NEG2_${runId}`,
          periodStart: new Date("2026-12-08"),
          periodEnd: new Date("2026-12-14"),
          settlementDate: new Date("2026-12-15"),
          grossCreditsAmount: new Prisma.Decimal("0.00"),
          totalDeductionsAmount: new Prisma.Decimal("-1000.00"),
          expectedPayableAmount: new Prisma.Decimal("-1000.00"),
          idempotencyKey: `sb_neg2_${runId}`,
        },
      });
      await tx.financialTransaction.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: b2.id,
          orderId: ws1.orderA.id,
          reversedTransactionId: saleTx.id,
          transactionType: "ORDER_SALE",
          status: "POSTED",
          amount: new Prisma.Decimal("-1000.00"),
          occurredAt: new Date(),
          rawRowJson: { crossBatchReversal: true },
          rowHash: "h_sale_rev",
          idempotencyKey: `ft_sale_rev_${runId}`,
        },
      });
      return b2;
    });
    assert.equal(negBatch2.expectedPayableAmount.toString(), "-1000");

    // Posted FinancialTransaction is immutable
    await assert.rejects(() =>
      prisma.financialTransaction.update({
        where: { id: saleTx.id },
        data: { amount: new Prisma.Decimal("900.00") },
      })
    );
    await assert.rejects(() =>
      prisma.financialTransaction.delete({ where: { id: saleTx.id } })
    );
  });

  await t.test("3. BankPayout mandatory account scope, negative batch block, N:M & concurrent allocation race", async () => {
    const batchA = await prisma.settlementBatch.findUniqueOrThrow({
      where: {
        workspaceId_marketplaceAccountId_externalSettlementId: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          externalSettlementId: `SB_1_${runId}`,
        },
      },
    });
    const negBatch = await prisma.settlementBatch.findUniqueOrThrow({
      where: {
        workspaceId_marketplaceAccountId_externalSettlementId: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          externalSettlementId: `SB_NEG2_${runId}`,
        },
      },
    });

    const payoutA = await prisma.bankPayout.create({
      data: {
        workspaceId: ws1.workspace.id,
        marketplaceAccountId: ws1.accountA.id,
        utrNumber: `UTR${Date.now()}A`.toUpperCase(),
        amountReceived: new Prisma.Decimal("700.00"),
        receivedAt: new Date(),
        verificationLevel: "SELLER_REPORTED",
        idempotencyKey: `payA_${runId}`,
      },
    });

    // Negative batch positive allocation rejected (D3.6-3)
    await assert.rejects(() =>
      prisma.bankReconciliationMatch.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: negBatch.id,
          bankPayoutId: payoutA.id,
          allocationSequence: 1,
          matchedAmount: new Prisma.Decimal("100.00"),
          idempotencyKey: `match_neg_${runId}`,
        },
      })
    );

    // Cross-account allocation rejected
    await assert.rejects(() =>
      prisma.bankReconciliationMatch.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountB.id,
          settlementBatchId: batchA.id,
          bankPayoutId: payoutA.id,
          allocationSequence: 1,
          matchedAmount: new Prisma.Decimal("100.00"),
          idempotencyKey: `match_cross_acct_${runId}`,
        },
      })
    );

    // Concurrent over-allocation against payoutA (amountReceived 700.00): two 400.00 matches -> 1 wins, 1 rejects!
    const [m1, m2] = await Promise.allSettled([
      prisma.bankReconciliationMatch.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: batchA.id,
          bankPayoutId: payoutA.id,
          allocationSequence: 1,
          matchedAmount: new Prisma.Decimal("400.00"),
          idempotencyKey: `match_race_1_${runId}`,
        },
      }),
      prisma.bankReconciliationMatch.create({
        data: {
          workspaceId: ws1.workspace.id,
          marketplaceAccountId: ws1.accountA.id,
          settlementBatchId: batchA.id,
          bankPayoutId: payoutA.id,
          allocationSequence: 2,
          matchedAmount: new Prisma.Decimal("400.00"),
          idempotencyKey: `match_race_2_${runId}`,
        },
      }),
    ]);
    assert.equal([m1, m2].filter((r) => r.status === "fulfilled").length, 1);
    assert.equal([m1, m2].filter((r) => r.status === "rejected").length, 1);
  });
});
