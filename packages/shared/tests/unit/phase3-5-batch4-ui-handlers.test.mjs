import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  ContextAuthorizationError,
  DomainConflictError,
  DomainNotFoundError,
  DomainValidationError,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

function readWebFile(relPath) {
  return fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
}

async function loadTranspiledWebModule(relPath, tempDir) {
  const source = readWebFile(relPath);
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  const outPath = path.join(tempDir, `${path.basename(relPath, ".ts")}.mjs`);
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
  return import(pathToFileURL(outPath).href);
}

test("Phase 3.5 Batch 4 — Returns, QC & Refunds UI Handlers, Serializers & Route Contracts", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-p35-b4-"));
  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const serializers = await loadTranspiledWebModule("lib/returns/serializers.ts", tempDir);
  const handlers = await loadTranspiledWebModule("lib/returns/handlers.ts", tempDir);

  const { tenantContext } = await mintTenantContextViaServerAuth(t, {
    workspaceId: "ws-b4-ui",
    userId: "user-b4-owner",
  });

  function createMockDeps(overrides = {}) {
    const revalidations = [];
    const noop = async () => ({ id: "res-1" });
    return {
      revalidations,
      deps: {
        requireWorkspace: async () => ({ tenantContext }),
        createReturnRequest: noop,
        createReturnFromRto: noop,
        upsertReturnShipment: noop,
        recordReturnReceipt: noop,
        closeShortReceipt: noop,
        recordReturnInspection: noop,
        reverseReturnInspection: noop,
        recordRejectedClaimCustodyOutcome: noop,
        getQcEvidenceSignedUrl: async () => ({ signedUrl: "https://signed.example/ev", expiresInSeconds: 300 }),
        recordRefundTransaction: noop,
        updateRefundStatus: noop,
        updateRefundDisputeStatus: noop,
        recordRefundRecovery: noop,
        getOrderRefundEligibilitySummary: async () => ({
          orderId: "ord-1",
          approvedOrderCeiling: "500.00",
          committedOrderRefunds: "0.00",
          remainingOrderCapacity: "500.00",
        }),
        revalidateReturnsPaths: (ids) => revalidations.push(ids),
        ...overrides,
      },
    };
  }

  await t.test("serializers format INR, IST timestamps, decimals, and status badges", () => {
    assert.match(serializers.formatInr("1250.5"), /1,250\.50/);
    assert.equal(serializers.formatInr("not-a-number"), "₹0.00");
    assert.equal(serializers.formatIstDateTime(null), "—");
    assert.notEqual(serializers.formatIstDateTime("2026-12-08T10:00:00.000Z"), "—");
    assert.equal(serializers.serializeDecimal(null), "0.00");
    assert.equal(serializers.serializeDecimal({ toString: () => "199.00" }), "199.00");
    assert.equal(serializers.serializeDate(new Date("2026-12-08T10:00:00.000Z")), "2026-12-08T10:00:00.000Z");
    assert.equal(serializers.toBadgeStatus("DISPUTED"), "FAILED");
    assert.equal(serializers.toBadgeStatus("RESTOCK"), "COMPLETED");
    assert.equal(serializers.toBadgeStatus("REVERSED"), "CANCELLED");
  });

  await t.test("return intake, parcel, receipt, and short-closure handlers enforce tenantContext and revalidate", async () => {
    let seenCtx = null;
    const { deps, revalidations } = createMockDeps({
      createReturnRequest: async (ctx, input) => {
        seenCtx = ctx;
        return { returnRequest: { id: "ret-1", orderId: input.orderId }, idempotent: false };
      },
      recordReturnReceipt: async (ctx) => {
        seenCtx = ctx;
        return { returnRequest: { id: "ret-1", status: "RECEIVED" }, idempotent: false };
      },
      closeShortReceipt: async (ctx) => {
        seenCtx = ctx;
        return { returnRequest: { id: "ret-1", status: "CLOSED" }, idempotent: false };
      },
    });

    const cirRes = await handlers.executeCreateReturnRequest(
      {
        orderId: "ord-1",
        items: [{ orderItemId: "oi-1", expectedQty: 1 }],
        idempotencyKey: "k-cir-1",
      },
      deps
    );
    assert.equal(cirRes.ok, true);
    assert.equal(seenCtx.workspaceId, "ws-b4-ui");
    assert.deepEqual(revalidations.at(-1), { returnId: "ret-1", orderId: "ord-1" });

    const recRes = await handlers.executeRecordReturnReceipt(
      {
        returnRequestId: "ret-1",
        lines: [{ returnShipmentItemId: "rsi-1", receivedQtyDelta: 1 }],
        idempotencyKey: "k-rec-1",
      },
      deps
    );
    assert.equal(recRes.ok, true);
    assert.deepEqual(revalidations.at(-1), { returnId: "ret-1" });

    const shortRes = await handlers.executeCloseShortReceipt(
      {
        returnRequestId: "ret-1",
        returnShipmentId: "rs-1",
        idempotencyKey: "k-short-1",
      },
      deps
    );
    assert.equal(shortRes.ok, true);
    assert.deepEqual(revalidations.at(-1), { returnId: "ret-1" });
  });

  await t.test("QC inspection, reversal, custody outcome, and signed URL handlers propagate results", async () => {
    const { deps, revalidations } = createMockDeps({
      recordReturnInspection: async () => ({
        inspection: { id: "insp-1" },
        returnRequest: { id: "ret-1" },
        idempotent: false,
      }),
      reverseReturnInspection: async () => ({
        inspection: { id: "insp-1" },
        returnRequest: { id: "ret-1" },
        idempotent: false,
      }),
      recordRejectedClaimCustodyOutcome: async () => ({
        inspection: { id: "insp-1", rejectedCustodyStatus: "RETURNED_TO_BUYER" },
        returnRequest: { id: "ret-1" },
      }),
    });

    const inspRes = await handlers.executeRecordReturnInspection(
      {
        returnItemId: "ri-1",
        disposition: "RESTOCK",
        inspectedQty: 1,
        idempotencyKey: "k-qc-1",
      },
      deps
    );
    assert.equal(inspRes.ok, true);
    assert.deepEqual(revalidations.at(-1), { inspectionId: "insp-1", returnId: "ret-1" });

    const revRes = await handlers.executeReverseReturnInspection(
      { returnInspectionId: "insp-1", idempotencyKey: "k-rev-1" },
      deps
    );
    assert.equal(revRes.ok, true);

    const custRes = await handlers.executeRecordRejectedClaimCustodyOutcome(
      {
        returnInspectionId: "insp-1",
        rejectedCustodyStatus: "RETURNED_TO_BUYER",
        idempotencyKey: "k-cust-1",
      },
      deps
    );
    assert.equal(custRes.ok, true);

    const urlRes = await handlers.executeGetQcEvidenceSignedUrl(
      { qcEvidenceId: "ev-1", expiresInSeconds: 300 },
      deps
    );
    assert.equal(urlRes.ok, true);
    assert.equal(urlRes.data.signedUrl, "https://signed.example/ev");
  });

  await t.test("refund eligibility, create, status/retry, dispute, and recovery handlers propagate results", async () => {
    const { deps, revalidations } = createMockDeps({
      recordRefundTransaction: async (_ctx, input) => ({
        refundTransaction: {
          id: "rfnd-1",
          orderId: input.orderId,
          returnRequestId: input.returnRequestId ?? null,
        },
        idempotent: false,
      }),
      updateRefundStatus: async () => ({
        refundTransaction: { id: "rfnd-1", orderId: "ord-1", status: "PENDING" },
      }),
      updateRefundDisputeStatus: async () => ({
        refundTransaction: { id: "rfnd-1", orderId: "ord-1", disputeStatus: "DISPUTED" },
      }),
      recordRefundRecovery: async () => ({
        refundTransaction: {
          id: "rfnd-1",
          orderId: "ord-1",
          status: "COMPLETED",
          disputeStatus: "NONE",
        },
      }),
    });

    const eligRes = await handlers.executeGetOrderRefundEligibility("ord-1", deps);
    assert.equal(eligRes.ok, true);
    assert.equal(eligRes.data.approvedOrderCeiling, "500.00");

    const createRes = await handlers.executeRecordRefundTransaction(
      {
        orderId: "ord-1",
        items: [{ orderItemId: "oi-1", quantity: 1, amount: "100.00" }],
        idempotencyKey: "k-rfnd-1",
      },
      deps
    );
    assert.equal(createRes.ok, true);
    assert.deepEqual(revalidations.at(-1), {
      refundTransactionId: "rfnd-1",
      orderId: "ord-1",
      returnId: undefined,
    });

    const retryRes = await handlers.executeUpdateRefundStatus(
      { refundTransactionId: "rfnd-1", nextStatus: "PENDING", idempotencyKey: "k-retry-1" },
      deps
    );
    assert.equal(retryRes.ok, true);

    const dispRes = await handlers.executeUpdateRefundDisputeStatus(
      {
        refundTransactionId: "rfnd-1",
        disputeStatus: "DISPUTED",
        disputedAmount: "50.00",
        idempotencyKey: "k-disp-1",
      },
      deps
    );
    assert.equal(dispRes.ok, true);

    const recRes = await handlers.executeRecordRefundRecovery(
      {
        refundTransactionId: "rfnd-1",
        recoveryReference: "UTR-1",
        recoveryAmount: "50.00",
        idempotencyKey: "k-recov-1",
      },
      deps
    );
    assert.equal(recRes.ok, true);
  });

  await t.test("domain and authorization errors map to explicit fail-closed HTTP/UI results", async () => {
    const authErrDeps = createMockDeps({
      requireWorkspace: async () => {
        throw new ContextAuthorizationError("Workspace suspended");
      },
    }).deps;
    const authRes = await handlers.executeRecordReturnReceipt(
      {
        returnRequestId: "ret-1",
        lines: [{ returnShipmentItemId: "rsi-1", receivedQtyDelta: 1 }],
        idempotencyKey: "k-1",
      },
      authErrDeps
    );
    assert.equal(authRes.ok, false);
    assert.equal(authRes.statusCode, 403);

    const conflictDeps = createMockDeps({
      reverseReturnInspection: async () => {
        throw new DomainConflictError("Cannot reverse inspection: stock already consumed", "INSPECTION_REVERSAL_BLOCKED");
      },
    }).deps;
    const conflictRes = await handlers.executeReverseReturnInspection(
      { returnInspectionId: "insp-1", idempotencyKey: "k-2" },
      conflictDeps
    );
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.statusCode, 409);
    assert.equal(conflictRes.code, "INSPECTION_REVERSAL_BLOCKED");

    const notFoundMapped = handlers.mapReturnsActionError(
      new DomainNotFoundError("Missing", "NOT_FOUND")
    );
    assert.equal(notFoundMapped.statusCode, 404);

    const valMapped = handlers.mapReturnsActionError(
      new DomainValidationError("Invalid", "INVALID")
    );
    assert.equal(valMapped.statusCode, 400);
  });

  await t.test("all Phase 3.5 UI routes, private upload route, and sidebar links exist without credential leakage", () => {
    const requiredFiles = [
      "app/returns/page.tsx",
      "app/returns/ReturnsListClient.tsx",
      "app/returns/[returnId]/page.tsx",
      "app/returns/[returnId]/ReturnDetailClient.tsx",
      "app/returns/qc/page.tsx",
      "app/returns/qc/QcQueueClient.tsx",
      "app/returns/qc/[inspectionId]/page.tsx",
      "app/returns/qc/[inspectionId]/QcInspectionDetailClient.tsx",
      "app/returns/refunds/page.tsx",
      "app/returns/refunds/RefundsListClient.tsx",
      "app/returns/refunds/[refundTransactionId]/page.tsx",
      "app/returns/refunds/[refundTransactionId]/RefundDetailClient.tsx",
      "app/api/returns/qc-evidence/route.ts",
    ];
    for (const rel of requiredFiles) {
      const full = path.join(WEB_SRC, rel);
      assert.equal(fs.existsSync(full), true, `Missing required UI file: ${rel}`);
      const content = fs.readFileSync(full, "utf8");
      assert.equal(content.includes("SUPABASE_SERVICE_ROLE_KEY"), false, `Forbidden service role key reference in ${rel}`);
      assert.equal(content.includes("getPublicUrl"), false, `Forbidden public URL call in ${rel}`);
    }

    const sidebar = readWebFile("components/layout/AppSidebar.tsx");
    assert.equal(sidebar.includes('href: "/returns"'), true);
    assert.equal(sidebar.includes('href: "/returns/qc"'), true);
    assert.equal(sidebar.includes('href: "/returns/refunds"'), true);

    const orderDetail = readWebFile("app/orders/[orderId]/OrderDetailClient.tsx");
    assert.equal(orderDetail.includes("/returns?orderId="), true);
    assert.equal(orderDetail.includes("/returns/refunds?orderId="), true);
  });
});
