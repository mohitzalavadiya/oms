import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import db from "@oms/database";
import { mintTenantContextViaServerAuth } from "../unit/helpers/batch1-auth-fixture.mjs";

const {
  prisma,
  initiateAmazonOAuth,
  completeAmazonOAuthCallback,
  syncAmazonOrdersForAccount,
} = db;

const TEST_MASTER_KEY = Buffer.alloc(32, 0x42).toString("base64");

function makeV2026Order({ orderId, sku, lineKey, amount, paymentMethod = "PREPAID", fulfillmentStatus = "UNSHIPPED" }) {
  return {
    orderId,
    createdTime: "2026-12-08T10:00:00.000Z",
    fulfillment: { fulfillmentStatus },
    payment: { paymentExecutions: [{ paymentMethod }] },
    proceeds: { grandTotal: { amount, currencyCode: "INR" } },
    orderItems: [
      {
        orderItemId: lineKey,
        quantityOrdered: 1,
        product: { sellerSku: sku, title: "Batch 2 Test Item" },
        proceeds: {
          breakdowns: [{ type: "ITEM", subtotal: { amount, currencyCode: "INR" } }],
        },
      },
    ],
  };
}

test("Phase 3.7 Batch 2 — Live PostgreSQL Amazon Orders v2026-01-01 sync, bisection pagination, idempotency & cancellation", async (t) => {
  const prevStateSecret = process.env.AMAZON_OAUTH_STATE_SECRET;
  const prevRedirectUri = process.env.AMAZON_OAUTH_REDIRECT_URI;
  const prevAppId = process.env.AMAZON_SP_API_APP_ID;
  const prevClientId = process.env.AMAZON_LWA_CLIENT_ID;
  const prevClientSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
  const prevMasterKey = process.env.CREDENTIAL_ENCRYPTION_KEYS;
  const prevKeyVersion = process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;

  process.env.AMAZON_OAUTH_STATE_SECRET = "0123456789abcdef0123456789abcdef";
  process.env.AMAZON_LWA_CLIENT_ID = "amzn1.application-oa2-client.test";
  process.env.AMAZON_LWA_CLIENT_SECRET = "test-lwa-client-secret";
  process.env.AMAZON_OAUTH_REDIRECT_URI = "https://oms.example.com/api/integrations/amazon/callback";
  process.env.AMAZON_SP_API_APP_ID = "amzn1.sp.solution.test";
  process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = "v1";
  process.env.CREDENTIAL_ENCRYPTION_KEYS = JSON.stringify({ v1: TEST_MASTER_KEY });

  const suffix = randomUUID().slice(0, 8);
  const userId = `usr_amz2_${suffix}`;
  const workspaceId = `ws_amz2_${suffix}`;

  await prisma.user.create({
    data: {
      id: userId,
      authUserId: `auth2_${suffix}`,
      email: `amz2_${suffix}@example.com`,
      fullName: "Amazon Batch 2 Owner",
      role: "BUSINESS_OWNER",
      status: "ACTIVE",
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      name: `Amazon Batch 2 Workspace ${suffix}`,
      ownerId: userId,
    },
  });
  await prisma.warehouse.create({
    data: {
      id: `wh_amz2_${suffix}`,
      workspaceId,
      name: "Default Warehouse",
      code: `WH-${suffix.toUpperCase()}`,
    },
  });

  const resolvedAuth = await mintTenantContextViaServerAuth(t, {
    userId,
    authUserId: `auth2_${suffix}`,
    workspaceId,
    email: `amz2_${suffix}@example.com`,
    fullName: "Amazon Batch 2 Owner",
  });
  const ctx = resolvedAuth.tenantContext;

  const initRes = await initiateAmazonOAuth(ctx);
  const state = new URL(initRes.authorizationUrl).searchParams.get("state");
  const { marketplaceAccountId: connectedAccountId } = await completeAmazonOAuthCallback(
    ctx,
    { state, spapiOauthCode: "code_b2", sellingPartnerId: `A_B2_${suffix.toUpperCase()}` },
    async () =>
      new Response(
        JSON.stringify({ refresh_token: "Atzr|batch2-refresh-token", access_token: "Atza|init" }),
        { status: 200 }
      )
  );

  try {
    const extOrderId = `408-${suffix}-0001`;
    const mockFetch = async (url) => {
      if (String(url).includes("api.amazon.com")) {
        return new Response(JSON.stringify({ access_token: "Atza|batch2-access" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          orders: [
            makeV2026Order({
              orderId: extOrderId,
              sku: `SKU-${suffix}`,
              lineKey: `item_${suffix}_1`,
              amount: "999.00",
            }),
          ],
        }),
        { status: 200 }
      );
    };

    // 1. Initial sync
    const first = await syncAmazonOrdersForAccount(ctx, { marketplaceAccountId: connectedAccountId }, mockFetch);
    assert.equal(first.pagesFetched, 1);
    assert.equal(first.chunksCompleted, 1);
    assert.equal(first.ordersProcessed, 1);
    assert.equal(first.cancelledCount, 0);

    const createdOrders = await prisma.order.findMany({
      where: { workspaceId, externalOrderId: extOrderId },
      include: { items: true },
    });
    assert.equal(createdOrders.length, 1);
    assert.equal(createdOrders[0].channel, "AMAZON");
    assert.equal(createdOrders[0].marketplaceAccountId, connectedAccountId);
    assert.equal(Number(createdOrders[0].totalAmount), 999);
    assert.equal(createdOrders[0].items.length, 1);
    assert.equal(createdOrders[0].items[0].externalLineKey, `item_${suffix}_1`);
    assert.equal(Number(createdOrders[0].items[0].lineTotal), 999);

    // 2. Overlapping/repeated sync is idempotent
    const second = await syncAmazonOrdersForAccount(ctx, { marketplaceAccountId: connectedAccountId }, mockFetch);
    assert.equal(second.ordersProcessed, 1);
    const ordersAfterRepeat = await prisma.order.findMany({
      where: { workspaceId, externalOrderId: extOrderId },
      include: { items: true },
    });
    assert.equal(ordersAfterRepeat.length, 1);
    assert.equal(ordersAfterRepeat[0].items.length, 1);

    // 3. Invalid/incomplete provider data leaves no partial records
    const incompleteOrderId = `408-${suffix}-BAD`;
    await assert.rejects(
      () =>
        syncAmazonOrdersForAccount(
          ctx,
          { marketplaceAccountId: connectedAccountId },
          async (url) => {
            if (String(url).includes("api.amazon.com")) {
              return new Response(JSON.stringify({ access_token: "Atza|batch2-access" }), { status: 200 });
            }
            return new Response(
              JSON.stringify({
                orders: [{ orderId: incompleteOrderId, createdTime: "2026-12-08T10:00:00.000Z", orderItems: [] }],
              }),
              { status: 200 }
            );
          }
        ),
      /AMAZON_ORDER_ITEMS_MISSING|no orderItems/i
    );
    assert.equal(
      (await prisma.order.findMany({ where: { workspaceId, externalOrderId: incompleteOrderId } })).length,
      0
    );

    // 4. Cancellation transitions Order to CANCELLED
    const third = await syncAmazonOrdersForAccount(
      ctx,
      { marketplaceAccountId: connectedAccountId },
      async (url) => {
        if (String(url).includes("api.amazon.com")) {
          return new Response(JSON.stringify({ access_token: "Atza|batch2-access" }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            orders: [
              makeV2026Order({
                orderId: extOrderId,
                sku: `SKU-${suffix}`,
                lineKey: `item_${suffix}_1`,
                amount: "999.00",
                fulfillmentStatus: "CANCELLED",
              }),
            ],
          }),
          { status: 200 }
        );
      }
    );
    assert.equal(third.cancelledCount, 1);
    const cancelledOrder = await prisma.order.findFirst({
      where: { workspaceId, externalOrderId: extOrderId },
    });
    assert.equal(cancelledOrder?.orderStatus, "CANCELLED");

    // 5. Forward-progress adaptive bisection beyond maxPages (maxPages=2 on a wide window)
    // Simulates a window > 2 pages that bisects into smaller chunks, completes all chunks,
    // advances lastSyncedAt per chunk, and ingests a COD order in the second chunk.
    const bisectedRes = await syncAmazonOrdersForAccount(
      ctx,
      { marketplaceAccountId: connectedAccountId, maxPages: 2 },
      async (url) => {
        if (String(url).includes("api.amazon.com")) {
          return new Response(JSON.stringify({ access_token: "Atza|batch2-access" }), { status: 200 });
        }
        const parsed = new URL(String(url));
        const afterMs = Date.parse(parsed.searchParams.get("lastUpdatedAfter") ?? "");
        const beforeMs = Date.parse(parsed.searchParams.get("lastUpdatedBefore") ?? "");
        const spanMs = beforeMs - afterMs;
        const tok = parsed.searchParams.get("paginationToken");

        // Wide window (> 120s) has 3+ pages so maxPages=2 triggers bisection
        if (spanMs > 120_000) {
          return new Response(
            JSON.stringify({
              orders: [],
              pagination: { nextToken: tok === "p2" ? "p3" : "p2" },
            }),
            { status: 200 }
          );
        }

        // Bisected sub-window fits in 1 page and delivers a COD order on the final chunk
        return new Response(
          JSON.stringify({
            orders: [
              makeV2026Order({
                orderId: `408-${suffix}-COD`,
                sku: `SKU-COD-${suffix}`,
                lineKey: `item_${suffix}_cod`,
                amount: "450.00",
                paymentMethod: "CASH_ON_DELIVERY",
              }),
            ],
          }),
          { status: 200 }
        );
      }
    );
    assert.ok(bisectedRes.chunksCompleted >= 2, "Bisection must complete multiple sub-chunks");
    assert.ok(bisectedRes.pagesFetched > 2, "Must make forward progress beyond maxPages=2");
    const codOrder = await prisma.order.findFirst({
      where: { workspaceId, externalOrderId: `408-${suffix}-COD` },
    });
    assert.equal(codOrder?.paymentMethod, "COD");
  } finally {
    await prisma.auditLog.deleteMany({ where: { workspaceId } });
    await prisma.orderItem.deleteMany({ where: { workspaceId } });
    await prisma.order.deleteMany({ where: { workspaceId } });
    await prisma.marketplaceCredential.deleteMany({ where: { workspaceId } });
    await prisma.marketplaceAccount.deleteMany({ where: { workspaceId } });
    await prisma.warehouse.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });

    if (prevStateSecret === undefined) delete process.env.AMAZON_OAUTH_STATE_SECRET;
    else process.env.AMAZON_OAUTH_STATE_SECRET = prevStateSecret;
    if (prevRedirectUri === undefined) delete process.env.AMAZON_OAUTH_REDIRECT_URI;
    else process.env.AMAZON_OAUTH_REDIRECT_URI = prevRedirectUri;
    if (prevAppId === undefined) delete process.env.AMAZON_SP_API_APP_ID;
    else process.env.AMAZON_SP_API_APP_ID = prevAppId;
    if (prevClientId === undefined) delete process.env.AMAZON_LWA_CLIENT_ID;
    else process.env.AMAZON_LWA_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.AMAZON_LWA_CLIENT_SECRET;
    else process.env.AMAZON_LWA_CLIENT_SECRET = prevClientSecret;
    if (prevMasterKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEYS;
    else process.env.CREDENTIAL_ENCRYPTION_KEYS = prevMasterKey;
    if (prevKeyVersion === undefined) delete process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION;
    else process.env.CREDENTIAL_ENCRYPTION_ACTIVE_KEY_VERSION = prevKeyVersion;
  }
});
