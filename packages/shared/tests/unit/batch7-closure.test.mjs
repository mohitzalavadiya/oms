import test from "node:test";
import assert from "node:assert/strict";
import * as dbModule from "@oms/database";
import * as serverAuthModule from "@oms/database/server-auth";
import {
  ingestMarketplaceOrderSchema,
  createShipmentSchema,
  recordDeliveryConfirmedSchema,
  enqueueSyncJobSchema,
  adminRequeueSyncJobSchema,
  validateStrictDto,
} from "../../../shared/dist/index.js";
import {
  mintTenantContextViaServerAuth,
  mintPlatformAdminContextViaServerAuth,
} from "./helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  ContextAuthorizationError,
  DomainValidationError,
  // Catalog
  ensureWorkspaceWarehouse,
  getWorkspaceWarehouse,
  createProduct,
  updateProduct,
  getProductById,
  listProducts,
  createProductVariant,
  updateProductVariant,
  getProductVariantById,
  listProductVariants,
  updateVariantCost,
  getActiveVariantCost,
  listVariantCostHistory,
  upsertMarketplaceListing,
  mapMarketplaceListing,
  listMarketplaceListings,
  // Inventory Ledger
  ensureInventoryBalance,
  importOpeningStock,
  recordStockReceipt,
  recordManualStockAdjustment,
  recordDamageCorrection,
  recordDamageWriteoff,
  adjustSafetyStock,
  getInventoryBalance,
  listInventoryMovements,
  reconcileInventoryBalance,
  // Inventory Reservations
  reserveInventoryForOrderItem,
  reserveInventoryForOrderItemsBatch,
  releaseOrderItemReservations,
  consumeOrderItemReservations,
  resolveShortagesFifo,
  cancelInventoryShortage,
  listOrderItemReservations,
  listVariantShortages,
  // Orders
  ingestMarketplaceOrder,
  ingestMarketplaceOrdersBatch,
  getOrderById,
  listOrders,
  mapOrderItemSku,
  updateOrderCodStatus,
  cancelOrder,
  cancelOrderItems,
  // Shipments
  createShipment,
  getShipmentById,
  listShipments,
  allocateShipmentItems,
  removeShipmentItem,
  packShipmentItems,
  updateShipmentMetadata,
  markShipmentReadyToDispatch,
  dispatchShipment,
  reverseShipmentDispatch,
  // Delivery Events
  recordCarrierHandover,
  correctCarrierHandover,
  recordCarrierReturnToSeller,
  recordDeliveryConfirmed,
  recordDeliveryFailed,
  recordDeliveryRetryAttempted,
  initiateRto,
  recordRtoReceived,
  correctDeliveryConfirmed,
  getShipmentDeliveryCustodySummary,
  listDeliveryEventsForShipment,
  // Sync Jobs
  enqueueSyncJob,
  claimPendingSyncJobs,
  assertSyncJobExecutable,
  heartbeatSyncJob,
  completeSyncJob,
  failSyncJob,
  expireExhaustedSyncJobs,
  acquireTokenRefreshLock,
  completeTokenRefreshPersistence,
  releaseTokenRefreshLock,
  getSyncJobById,
  listSyncJobs,
  // Webhooks
  ingestWebhookEvent,
  retryFailedWebhookEvent,
  getWebhookEventById,
  listWebhookEvents,
  // Platform Admin
  listBusinessesAdmin,
  getBusinessDetailAdmin,
  setBusinessOwnerStatusAdmin,
  listMarketplaceAccountsAdmin,
  governMarketplaceAccountAdmin,
  listSyncJobsAdmin,
  cancelSyncJobAdmin,
  requeueSyncJobAdmin,
  listWebhookEventsAdmin,
  listAuditLogsAdmin,
} = dbModule;

test("Batch 7 Offline Closure: Consolidated Export Boundaries, Internal Helper Isolation & Cross-Batch Authorization", async (t) => {
  await t.test("exposes complete Batches 1–6 public API and leaks zero internal tx/mint helpers across packages", async () => {
    const publicFunctions = [
      ensureWorkspaceWarehouse,
      getWorkspaceWarehouse,
      createProduct,
      updateProduct,
      getProductById,
      listProducts,
      createProductVariant,
      updateProductVariant,
      getProductVariantById,
      listProductVariants,
      updateVariantCost,
      getActiveVariantCost,
      listVariantCostHistory,
      upsertMarketplaceListing,
      mapMarketplaceListing,
      listMarketplaceListings,
      ensureInventoryBalance,
      importOpeningStock,
      recordStockReceipt,
      recordManualStockAdjustment,
      recordDamageCorrection,
      recordDamageWriteoff,
      adjustSafetyStock,
      getInventoryBalance,
      listInventoryMovements,
      reconcileInventoryBalance,
      reserveInventoryForOrderItem,
      reserveInventoryForOrderItemsBatch,
      releaseOrderItemReservations,
      consumeOrderItemReservations,
      resolveShortagesFifo,
      cancelInventoryShortage,
      listOrderItemReservations,
      listVariantShortages,
      ingestMarketplaceOrder,
      ingestMarketplaceOrdersBatch,
      getOrderById,
      listOrders,
      mapOrderItemSku,
      updateOrderCodStatus,
      cancelOrder,
      cancelOrderItems,
      createShipment,
      getShipmentById,
      listShipments,
      allocateShipmentItems,
      removeShipmentItem,
      packShipmentItems,
      updateShipmentMetadata,
      markShipmentReadyToDispatch,
      dispatchShipment,
      reverseShipmentDispatch,
      recordCarrierHandover,
      correctCarrierHandover,
      recordCarrierReturnToSeller,
      recordDeliveryConfirmed,
      recordDeliveryFailed,
      recordDeliveryRetryAttempted,
      initiateRto,
      recordRtoReceived,
      correctDeliveryConfirmed,
      getShipmentDeliveryCustodySummary,
      listDeliveryEventsForShipment,
      enqueueSyncJob,
      claimPendingSyncJobs,
      assertSyncJobExecutable,
      heartbeatSyncJob,
      completeSyncJob,
      failSyncJob,
      expireExhaustedSyncJobs,
      acquireTokenRefreshLock,
      completeTokenRefreshPersistence,
      releaseTokenRefreshLock,
      getSyncJobById,
      listSyncJobs,
      ingestWebhookEvent,
      retryFailedWebhookEvent,
      getWebhookEventById,
      listWebhookEvents,
      listBusinessesAdmin,
      getBusinessDetailAdmin,
      setBusinessOwnerStatusAdmin,
      listMarketplaceAccountsAdmin,
      governMarketplaceAccountAdmin,
      listSyncJobsAdmin,
      cancelSyncJobAdmin,
      requeueSyncJobAdmin,
      listWebhookEventsAdmin,
      listAuditLogsAdmin,
    ];
    for (const fn of publicFunctions) {
      assert.strictEqual(typeof fn, "function");
    }

    const exportedNames = new Set([
      ...Object.keys(dbModule),
      ...Object.keys(serverAuthModule),
    ]);
    const forbiddenInternals = [
      "mintTenantContext",
      "mintPlatformAdminContext",
      "resolveSystemAccountContextInternal",
      "assertSystemAccountEligibleForOutboundSyncInternal",
      "createWebhookServiceInternal",
      "applyLockedBucketMovementInTx",
      "assertEligibleVariantForOrderMappingInTx",
      "resolvePointInTimeVariantCostInTx",
      "lockOrdersInAscendingOrderInTx",
      "lockOrderItemReservationsInTx",
      "reverseConsumedOrderItemReservationsInTx",
      "lockShipmentsAndItemsInAscendingOrderInTx",
      "applyShipmentStateAndStatusInTx",
      "projectDispatchCustodyFromAuditEvents",
      "lockCustodyAuditLogsForDispatchesInTx",
      "lockShipmentDispatchItemsForItemsInTx",
      "fetchShipmentFullOutsideTx",
      "enqueueSyncJobInTx",
      "lockAndVerifySyncJobExecutionInTx",
    ];
    for (const internalName of forbiddenInternals) {
      assert.strictEqual(
        exportedNames.has(internalName),
        false,
        `Internal symbol '${internalName}' must never be publicly exported`
      );
    }
  });

  await t.test("rejects null, forged frozen lookalikes, forged SYSTEM_VERIFIED_ACCOUNT, and cross-kind contexts across all Batches 3–6 services with 0 DB calls", async (t) => {
    let txCalls = 0;
    const origTx = prisma.$transaction;
    prisma.$transaction = async () => {
      txCalls += 1;
      throw new Error("Prisma $transaction must not execute for invalid context");
    };
    t.after(() => {
      prisma.$transaction = origTx;
    });

    const { tenantContext } = await mintTenantContextViaServerAuth(t, {
      workspaceId: "ws_b7_unit",
      userId: "usr_b7_unit",
    });
    const { platformAdminContext } = await mintPlatformAdminContextViaServerAuth(t, {
      userId: "adm_b7_unit",
    });

    const forgedTenantPlain = {
      kind: "TENANT",
      workspaceId: "ws_b7_unit",
      actorId: "usr_b7_unit",
      source: "SESSION",
    };
    const forgedTenantFrozen = Object.freeze({ ...forgedTenantPlain });
    const forgedSystemFrozen = Object.freeze({
      kind: "TENANT",
      workspaceId: "ws_b7_unit",
      actorId: null,
      source: "SYSTEM_VERIFIED_ACCOUNT",
    });
    const forgedAdminFrozen = Object.freeze({
      kind: "PLATFORM_ADMIN",
      actorId: "adm_b7_unit",
    });

    for (const badTenantCtx of [
      null,
      undefined,
      forgedTenantPlain,
      forgedTenantFrozen,
      forgedSystemFrozen,
      platformAdminContext,
    ]) {
      await assert.rejects(
        () => getProductById(badTenantCtx, "prod_1"),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getInventoryBalance(badTenantCtx, { productVariantId: "var_1" }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => reserveInventoryForOrderItem(badTenantCtx, { orderItemId: "oi_1", requestedQty: 1 }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getOrderById(badTenantCtx, "ord_1"),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getShipmentById(badTenantCtx, "shp_1"),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getShipmentDeliveryCustodySummary(badTenantCtx, "shp_1"),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          assertSyncJobExecutable(badTenantCtx, {
            syncJobId: "job_1",
            workerId: "w_1",
            leaseGeneration: 1,
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () => getWebhookEventById(badTenantCtx, "wh_1"),
        (err) => err instanceof ContextAuthorizationError
      );
    }

    for (const badAdminCtx of [null, undefined, forgedAdminFrozen, tenantContext]) {
      await assert.rejects(
        () => listBusinessesAdmin(badAdminCtx, {}),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          setBusinessOwnerStatusAdmin(badAdminCtx, {
            targetUserId: "usr_target",
            nextUserStatus: "SUSPENDED",
            reason: "Forbidden call",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          governMarketplaceAccountAdmin(badAdminCtx, {
            marketplaceAccountId: "acct_1",
            syncEnabled: false,
            reason: "Forbidden call",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
      await assert.rejects(
        () =>
          requeueSyncJobAdmin(badAdminCtx, {
            syncJobId: "job_1",
            reason: "Forbidden call",
          }),
        (err) => err instanceof ContextAuthorizationError
      );
    }

    assert.strictEqual(txCalls, 0);
  });

  await t.test("rejects forbidden tenant/actor keys across Batches 4–6 shared Yup DTO schemas", async () => {
    const schemaCases = [
      {
        schema: ingestMarketplaceOrderSchema,
        payload: {
          workspaceId: "ws_attacker",
          marketplaceAccountId: "acct_1",
          externalOrderId: "ORD-1",
          paymentMethod: "PREPAID",
          subtotalAmount: "100.00",
          totalAmount: "100.00",
          orderedAt: new Date().toISOString(),
          items: [
            {
              externalLineKey: "L1",
              externalSku: "SKU1",
              quantity: 1,
              unitPrice: "100.00",
              lineTotal: "100.00",
            },
          ],
        },
      },
      {
        schema: createShipmentSchema,
        payload: {
          actorId: "usr_attacker",
          orderId: "ord_1",
        },
      },
      {
        schema: recordDeliveryConfirmedSchema,
        payload: {
          workspaceId: "ws_attacker",
          shipmentId: "shp_1",
          shipmentItemId: "si_1",
          eventId: "ev_1",
          qty: 1,
          sourceState: "IN_TRANSIT",
        },
      },
      {
        schema: enqueueSyncJobSchema,
        payload: {
          ownerId: "usr_attacker",
          marketplaceAccountId: "acct_1",
          jobType: "ORDER_SYNC",
        },
      },
      {
        schema: adminRequeueSyncJobSchema,
        payload: {
          workspaceId: "ws_attacker",
          syncJobId: "job_1",
          reason: "Requeue check",
        },
      },
    ];

    for (const c of schemaCases) {
      await assert.rejects(
        () => validateStrictDto(c.schema, c.payload),
        (err) =>
          (err instanceof DomainValidationError || err?.name === "ValidationError") &&
          /Unexpected|unauthorized|forbidden|unknown/i.test(String(err?.message))
      );
    }
  });
});
