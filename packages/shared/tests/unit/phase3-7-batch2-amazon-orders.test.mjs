import test from "node:test";
import assert from "node:assert/strict";
import db from "@oms/database";

const {
  AMAZON_ORDERS_API_VERSION,
  AMAZON_DEFAULT_LOOKBACK_DAYS,
  AMAZON_INCREMENTAL_OVERLAP_MS,
  AMAZON_NON_PII_INCLUDED_DATA,
  fetchAmazonLwaAccessToken,
  searchAmazonOrdersV2026,
  computeAmazonSyncWindowStart,
  isAmazonCancelledStatus,
  mapAmazonOrderV2026ToOmsInput,
  parseRetryAfterMs,
} = db;

test("Amazon Orders v2026-01-01 constants and non-PII includedData", () => {
  assert.equal(AMAZON_ORDERS_API_VERSION, "2026-01-01");
  assert.equal(AMAZON_DEFAULT_LOOKBACK_DAYS, 30);
  assert.equal(AMAZON_INCREMENTAL_OVERLAP_MS, 5 * 60 * 1000);
  assert.deepEqual(AMAZON_NON_PII_INCLUDED_DATA, ["PROCEEDS", "FULFILLMENT", "PAYMENT"]);
  assert.ok(!AMAZON_NON_PII_INCLUDED_DATA.includes("BUYER"));
  assert.ok(!AMAZON_NON_PII_INCLUDED_DATA.includes("RECIPIENT"));
});

test("fetchAmazonLwaAccessToken refreshes token and maps 400/401 to REAUTH_REQUIRED", async () => {
  const prevId = process.env.AMAZON_LWA_CLIENT_ID;
  const prevSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
  process.env.AMAZON_LWA_CLIENT_ID = "client_id";
  process.env.AMAZON_LWA_CLIENT_SECRET = "client_secret";
  try {
    const token = await fetchAmazonLwaAccessToken("Atzr|refresh", async (url, init) => {
      assert.equal(url, "https://api.amazon.com/auth/o2/token");
      assert.equal(init.method, "POST");
      return new Response(JSON.stringify({ access_token: "Atza|short-lived" }), { status: 200 });
    });
    assert.equal(token, "Atza|short-lived");

    await assert.rejects(
      () =>
        fetchAmazonLwaAccessToken("Atzr|revoked", async () =>
          new Response(JSON.stringify({ error: "invalid_grant" }), { status: 401 })
        ),
      /REAUTH_REQUIRED|re-authorization required/i
    );
  } finally {
    if (prevId === undefined) delete process.env.AMAZON_LWA_CLIENT_ID;
    else process.env.AMAZON_LWA_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.AMAZON_LWA_CLIENT_SECRET;
    else process.env.AMAZON_LWA_CLIENT_SECRET = prevSecret;
  }
});

test("searchAmazonOrdersV2026 constructs v2026-01-01 request with lastUpdatedBefore, handles pagination, 429, 5xx, and malformed responses", async () => {
  let capturedUrl = "";
  const page = await searchAmazonOrdersV2026(
    {
      accessToken: "Atza|token",
      lastUpdatedAfter: "2026-11-09T00:00:00.000Z",
      lastUpdatedBefore: "2026-12-09T00:00:00.000Z",
      paginationToken: "next_page_1",
    },
    async (url) => {
      capturedUrl = String(url);
      return new Response(
        JSON.stringify({
          orders: [
            {
              orderId: "408-1234567-1234567",
              createdTime: "2026-12-01T10:00:00Z",
              fulfillment: { fulfillmentStatus: "SHIPPED" },
            },
          ],
          pagination: { nextToken: "next_page_2" },
        }),
        { status: 200 }
      );
    }
  );
  assert.ok(capturedUrl.includes("/orders/2026-01-01/orders"));
  assert.ok(capturedUrl.includes("marketplaceIds=A21TJRUUN4KGV"));
  assert.ok(capturedUrl.includes("lastUpdatedBefore=2026-12-09T00%3A00%3A00.000Z"));
  assert.ok(capturedUrl.includes("includedData=PROCEEDS%2CFULFILLMENT%2CPAYMENT"));
  assert.ok(capturedUrl.includes("paginationToken=next_page_1"));
  assert.equal(page.pagination?.nextToken, "next_page_2");

  // 429 with Retry-After
  assert.equal(parseRetryAfterMs("12"), 12000);
  await assert.rejects(
    () =>
      searchAmazonOrdersV2026(
        { accessToken: "Atza|token", lastUpdatedAfter: "2026-11-09T00:00:00.000Z" },
        async () => new Response("rate limited", { status: 429, headers: { "Retry-After": "5" } })
      ),
    (err) => err.reason === "AMAZON_SP_API_THROTTLED" && err.retryAfterMs === 5000
  );

  // 5xx retryable
  await assert.rejects(
    () =>
      searchAmazonOrdersV2026(
        { accessToken: "Atza|token", lastUpdatedAfter: "2026-11-09T00:00:00.000Z" },
        async () => new Response("server error", { status: 503 })
      ),
    /AMAZON_SP_API_SERVER_ERROR|upstream error/i
  );

  // Malformed response
  await assert.rejects(
    () =>
      searchAmazonOrdersV2026(
        { accessToken: "Atza|token", lastUpdatedAfter: "2026-11-09T00:00:00.000Z" },
        async () => new Response(JSON.stringify({ orders: "not-an-array" }), { status: 200 })
      ),
    /Malformed/i
  );
});

test("computeAmazonSyncWindowStart uses 30-day lookback initially and 5-minute overlap incrementally", () => {
  const now = new Date("2026-12-09T12:00:00.000Z");
  const initial = computeAmazonSyncWindowStart(null, now);
  assert.equal(now.getTime() - initial.getTime(), 30 * 24 * 60 * 60 * 1000);

  const lastSync = new Date("2026-12-09T11:00:00.000Z");
  const incremental = computeAmazonSyncWindowStart(lastSync, now);
  assert.equal(lastSync.getTime() - incremental.getTime(), 5 * 60 * 1000);
});

test("mapAmazonOrderV2026ToOmsInput maps documented v2026-01-01 proceeds.grandTotal, breakdowns, and paymentExecutions", () => {
  assert.equal(isAmazonCancelledStatus("Canceled"), true);
  assert.equal(isAmazonCancelledStatus("CANCELLED"), true);
  assert.equal(isAmazonCancelledStatus("SHIPPED"), false);

  const prepaid = mapAmazonOrderV2026ToOmsInput(
    {
      orderId: "408-9999999-0000001",
      createdTime: "2026-12-08T08:30:00.000Z",
      fulfillment: { fulfillmentStatus: "UNSHIPPED" },
      payment: { paymentExecutions: [{ paymentMethod: "UPI" }] },
      proceeds: { grandTotal: { amount: "1499.00", currencyCode: "INR" } },
      orderItems: [
        {
          orderItemId: "item_1",
          quantityOrdered: 2,
          product: { sellerSku: "SKU-AMZ-1", title: "Test Product" },
          proceeds: {
            breakdowns: [{ type: "ITEM", subtotal: { amount: "1499.00", currencyCode: "INR" } }],
          },
        },
      ],
    },
    "acc_1"
  );
  assert.equal(prepaid.paymentMethod, "PREPAID");
  assert.equal(prepaid.currency, "INR");
  assert.equal(prepaid.externalOrderId, "408-9999999-0000001");
  assert.equal(prepaid.totalAmount, "1499.00");
  assert.equal(prepaid.items[0].externalLineKey, "item_1");
  assert.equal(prepaid.items[0].externalSku, "SKU-AMZ-1");
  assert.equal(prepaid.items[0].unitPrice, "749.50");
  assert.equal(prepaid.items[0].lineTotal, "1499.00");

  const cod = mapAmazonOrderV2026ToOmsInput(
    {
      orderId: "408-9999999-0000002",
      createdTime: "2026-12-08T08:30:00.000Z",
      fulfillment: { fulfillmentStatus: "UNSHIPPED" },
      payment: { paymentExecutions: [{ paymentMethod: "CASH_ON_DELIVERY" }] },
      proceeds: { grandTotal: { amount: "500.00", currencyCode: "INR" } },
      orderItems: [
        {
          orderItemId: "item_2",
          quantityOrdered: 1,
          product: { sellerSku: "SKU-AMZ-2" },
          proceeds: {
            breakdowns: [{ type: "ITEM", subtotal: { amount: "500.00", currencyCode: "INR" } }],
          },
        },
      ],
    },
    "acc_1"
  );
  assert.equal(cod.paymentMethod, "COD");

  // Missing paymentExecutions fails closed
  assert.throws(
    () =>
      mapAmazonOrderV2026ToOmsInput(
        {
          orderId: "408-9999999-0000003",
          createdTime: "2026-12-08T08:30:00.000Z",
          proceeds: { grandTotal: { amount: "500.00", currencyCode: "INR" } },
          orderItems: [
            {
              orderItemId: "item_3",
              quantityOrdered: 1,
              proceeds: { breakdowns: [{ type: "ITEM", subtotal: { amount: "500.00" } }] },
            },
          ],
        },
        "acc_1"
      ),
    (err) => err.reason === "AMAZON_PAYMENT_METHOD_UNKNOWN"
  );

  // Ambiguous mixed paymentExecutions fails closed
  assert.throws(
    () =>
      mapAmazonOrderV2026ToOmsInput(
        {
          orderId: "408-9999999-0000004",
          createdTime: "2026-12-08T08:30:00.000Z",
          payment: { paymentExecutions: [{ paymentMethod: "CASH_ON_DELIVERY" }, { paymentMethod: "UPI" }] },
          proceeds: { grandTotal: { amount: "500.00", currencyCode: "INR" } },
          orderItems: [
            {
              orderItemId: "item_4",
              quantityOrdered: 1,
              proceeds: { breakdowns: [{ type: "ITEM", subtotal: { amount: "500.00" } }] },
            },
          ],
        },
        "acc_1"
      ),
    (err) => err.reason === "AMAZON_PAYMENT_METHOD_UNKNOWN"
  );

  // Missing proceeds.grandTotal fails closed (never defaults to "0")
  assert.throws(
    () =>
      mapAmazonOrderV2026ToOmsInput(
        {
          orderId: "408-9999999-0000005",
          createdTime: "2026-12-08T08:30:00.000Z",
          payment: { paymentExecutions: [{ paymentMethod: "PREPAID" }] },
          proceeds: { grandTotal: { currencyCode: "INR" } },
          orderItems: [
            {
              orderItemId: "item_5",
              quantityOrdered: 1,
              proceeds: { breakdowns: [{ type: "ITEM", subtotal: { amount: "500.00" } }] },
            },
          ],
        },
        "acc_1"
      ),
    (err) => err.reason === "AMAZON_MONETARY_DATA_INCOMPLETE"
  );

  // Missing ITEM proceeds breakdown fails closed (never defaults to "0")
  assert.throws(
    () =>
      mapAmazonOrderV2026ToOmsInput(
        {
          orderId: "408-9999999-0000006",
          createdTime: "2026-12-08T08:30:00.000Z",
          payment: { paymentExecutions: [{ paymentMethod: "COD" }] },
          proceeds: { grandTotal: { amount: "500.00", currencyCode: "INR" } },
          orderItems: [{ orderItemId: "item_6", quantityOrdered: 1, proceeds: { breakdowns: [] } }],
        },
        "acc_1"
      ),
    (err) => err.reason === "AMAZON_MONETARY_DATA_INCOMPLETE"
  );
});
