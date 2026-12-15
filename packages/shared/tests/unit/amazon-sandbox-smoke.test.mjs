import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ALLOWED_SANDBOX_ENDPOINT,
  EASY_SHIP_STATIC_GET_PARAMS,
  EASY_SHIP_STATIC_TIMESLOT_BODY,
  ORDERS_V2026_STATIC_PARAMS,
  redactSandboxSecrets,
  resolveSandboxConfig,
  runSandboxSmokeSuite,
} from "../../../../scripts/amazon-sandbox-smoke.mjs";

test("amazon-sandbox-smoke has zero Prisma or database imports", () => {
  const src = fs.readFileSync(path.resolve("scripts/amazon-sandbox-smoke.mjs"), "utf8");
  assert.doesNotMatch(src, /@prisma\/client|@oms\/database|PrismaClient|MarketplaceAccount|CredentialVault/);
  assert.doesNotMatch(src, /version=beta/i);
});

test("resolveSandboxConfig fails closed on missing credentials or non-sandbox endpoints", () => {
  assert.throws(
    () =>
      resolveSandboxConfig({
        AMAZON_SANDBOX_LWA_CLIENT_ID: "id",
        AMAZON_SANDBOX_LWA_CLIENT_SECRET: "secret",
        AMAZON_SANDBOX_REFRESH_TOKEN: "rt",
        AMAZON_SANDBOX_ENDPOINT: "https://sellingpartnerapi-eu.amazon.com",
      }),
    /Only https:\/\/sandbox\.sellingpartnerapi-eu\.amazon\.com is permitted/
  );

  assert.throws(
    () =>
      resolveSandboxConfig({
        AMAZON_SANDBOX_LWA_CLIENT_ID: "",
        AMAZON_SANDBOX_LWA_CLIENT_SECRET: "secret",
        AMAZON_SANDBOX_REFRESH_TOKEN: "rt",
      }),
    /Missing Sandbox credentials/
  );

  const cfg = resolveSandboxConfig({
    AMAZON_SANDBOX_LWA_CLIENT_ID: "sbx_id",
    AMAZON_SANDBOX_LWA_CLIENT_SECRET: "sbx_secret",
    AMAZON_SANDBOX_REFRESH_TOKEN: "sbx_rt",
  });
  assert.equal(cfg.endpoint, ALLOWED_SANDBOX_ENDPOINT);
});

test("runSandboxSmokeSuite calls LWA, Sellers v1, Orders v2026-01-01, and Easy Ship v2022-03-23 without leaking secrets", async () => {
  const calls = [];
  const res = await runSandboxSmokeSuite({
    env: {
      AMAZON_SANDBOX_LWA_CLIENT_ID: "sbx_client_id_123",
      AMAZON_SANDBOX_LWA_CLIENT_SECRET: "sbx_client_secret_456",
      AMAZON_SANDBOX_REFRESH_TOKEN: "Atzr|sbx_refresh_789",
    },
    fetchImpl: async (url, init) => {
      calls.push({
        url: String(url),
        method: init?.method ?? "GET",
        headers: init?.headers,
        body: init?.body,
      });
      if (String(url) === "https://api.amazon.com/auth/o2/token") {
        return new Response(JSON.stringify({ access_token: "Atza|sbx_access_999", expires_in: 3600 }), {
          status: 200,
        });
      }
      if (String(url).includes("/sellers/v1/marketplaceParticipations")) {
        return new Response(JSON.stringify({ payload: [{ marketplace: { id: "A21TJRUUN4KGV" } }] }), {
          status: 200,
          headers: { "x-amzn-requestid": "req-sellers-1" },
        });
      }
      if (String(url).includes("/orders/2026-01-01/orders")) {
        const u = new URL(String(url));
        assert.equal(u.searchParams.get("marketplaceIds"), ORDERS_V2026_STATIC_PARAMS.marketplaceIds);
        assert.equal(u.searchParams.get("createdAfter"), ORDERS_V2026_STATIC_PARAMS.createdAfter);
        return new Response(
          JSON.stringify({ errors: [{ code: "Unauthorized", message: "Access to requested resource is denied." }] }),
          { status: 403, headers: { "x-amzn-requestid": "req-orders-403" } }
        );
      }
      if (String(url).includes("/easyShip/2022-03-23/timeSlot")) {
        assert.equal(init?.method, "POST");
        assert.deepEqual(JSON.parse(String(init?.body)), EASY_SHIP_STATIC_TIMESLOT_BODY);
        return new Response(JSON.stringify({ amazonOrderId: "931-2308757-7991048", timeSlots: [] }), {
          status: 200,
          headers: { "x-amzn-requestid": "req-timeslot-200" },
        });
      }
      if (String(url).includes("/easyShip/2022-03-23/package")) {
        const u = new URL(String(url));
        assert.equal(u.searchParams.get("amazonOrderId"), "903-1713775-3598252");
        assert.equal(u.searchParams.get("marketplaceId"), EASY_SHIP_STATIC_GET_PARAMS.marketplaceId);
        return new Response(JSON.stringify({ scheduledPackageId: { packageId: "pkg_1" } }), {
          status: 200,
          headers: { "x-amzn-requestid": "req-pkg-200" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  assert.equal(res.endpoint, ALLOWED_SANDBOX_ENDPOINT);
  assert.equal(res.lwaTokenExchange.ok, true);
  assert.equal(res.checks.sellersMarketplaceParticipations.ok, true);
  assert.equal(res.checks.sellersMarketplaceParticipations.requestId, "req-sellers-1");
  assert.equal(res.checks.ordersV2026StaticMock.status, 403);
  assert.equal(res.checks.ordersV2026StaticMock.requestId, "req-orders-403");
  assert.equal(res.checks.easyShipV2022ListHandoverSlots.ok, true);
  assert.equal(res.checks.easyShipV2022ListHandoverSlots.requestId, "req-timeslot-200");
  assert.equal(res.checks.easyShipV2022StaticGetPackage.ok, true);
  assert.equal(res.checks.easyShipV2022StaticGetPackage.requestId, "req-pkg-200");
  assert.equal(calls.length, 5);

  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes("sbx_client_id_123"), false);
  assert.equal(serialized.includes("sbx_client_secret_456"), false);
  assert.equal(serialized.includes("Atzr|sbx_refresh_789"), false);
  assert.equal(serialized.includes("Atza|sbx_access_999"), false);
});

test("runSandboxSmokeSuite safely handles HTTP 400 and 500 error responses", async () => {
  const res = await runSandboxSmokeSuite({
    env: {
      AMAZON_SANDBOX_LWA_CLIENT_ID: "id_1",
      AMAZON_SANDBOX_LWA_CLIENT_SECRET: "sec_1",
      AMAZON_SANDBOX_REFRESH_TOKEN: "rt_1",
    },
    fetchImpl: async (url) => {
      if (String(url) === "https://api.amazon.com/auth/o2/token") {
        return new Response(JSON.stringify({ access_token: "at_1", expires_in: 3600 }), { status: 200 });
      }
      if (String(url).includes("/sellers/")) {
        return new Response(JSON.stringify({ errors: [{ code: "InternalFailure", message: "Upstream 500" }] }), {
          status: 500,
          headers: { "x-amzn-requestid": "req-500" },
        });
      }
      return new Response(JSON.stringify({ errors: [{ code: "InvalidInput", message: "Bad input" }] }), {
        status: 400,
        headers: { "x-amzn-requestid": "req-400" },
      });
    },
  });

  assert.equal(res.checks.sellersMarketplaceParticipations.status, 500);
  assert.equal(res.checks.sellersMarketplaceParticipations.requestId, "req-500");
  assert.equal(res.checks.easyShipV2022StaticGetPackage.status, 400);
  assert.equal(res.checks.easyShipV2022StaticGetPackage.requestId, "req-400");
});

test("redactSandboxSecrets strips tokens and credentials", () => {
  const redacted = redactSandboxSecrets("Bearer abc.123 secret_xyz", ["secret_xyz"]);
  assert.equal(redacted.includes("abc.123"), false);
  assert.equal(redacted.includes("secret_xyz"), false);
});
