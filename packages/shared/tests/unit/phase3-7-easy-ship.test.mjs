import test from "node:test";
import assert from "node:assert/strict";
import {
  AMAZON_INDIA_MARKETPLACE_ID,
  AmazonEasyShipApiError,
  computeEasyShipRequestFingerprint,
  validateEasyShipMarketplaceId,
  validateEasyShipPackageInput,
  listHandoverSlots,
  createScheduledPackage,
  getScheduledPackage,
  updateScheduledPackages,
} from "@oms/database";
import { mintInternalWorkerContextInternal } from "../../../database/dist/transactions/tenant-context.js";

process.env.OMS_WORKER_RUNTIME = "1";
const MOCK_CTX = mintInternalWorkerContextInternal({
  workspaceId: "ws-1",
  workerId: "worker-1",
  jobId: "job-1",
});

test("Phase 3.7 Easy Ship — API client, validation, and error handling", async (t) => {
  await t.test("1. Marketplace and package dimension/weight validation", () => {
    assert.doesNotThrow(() => validateEasyShipMarketplaceId(AMAZON_INDIA_MARKETPLACE_ID));
    assert.throws(() => validateEasyShipMarketplaceId("ATVPDKIKX0DER"), /Unsupported Easy Ship marketplace/);

    const pkg = validateEasyShipPackageInput({ lengthCm: 20, widthCm: 15, heightCm: 10 }, 500);
    assert.deepEqual(pkg.dimensions, { length: 20, width: 15, height: 10, unit: "cm" });
    assert.deepEqual(pkg.weight, { value: 500, unit: "g" });

    assert.throws(() => validateEasyShipPackageInput({ lengthCm: 0, widthCm: 10, heightCm: 10 }, 500));
    assert.throws(() => validateEasyShipPackageInput({ lengthCm: 10, widthCm: 10, heightCm: 10 }, -1));

    const fp1 = computeEasyShipRequestFingerprint({
      workspaceId: "ws-1",
      shipmentId: "ship-1",
      orderId: "ord-1",
      marketplaceAccountId: "acct-1",
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      weightGrams: 500,
      slotId: "slot-1",
    });
    const fp2 = computeEasyShipRequestFingerprint({
      workspaceId: "ws-1",
      shipmentId: "ship-1",
      orderId: "ord-1",
      marketplaceAccountId: "acct-1",
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      weightGrams: 500,
      slotId: "slot-2",
    });
    assert.equal(fp1.length, 64);
    assert.notEqual(fp1, fp2);
  });

  await t.test("2. listHandoverSlots, createScheduledPackage, getScheduledPackage, updateScheduledPackages", async () => {
    const mockFetch = async (url, init) => {
      if (url.endsWith("/easyShip/2022-03-23/timeSlot") && init.method === "POST") {
        return new Response(
          JSON.stringify({
            amazonOrderId: "408-1234567-1234567",
            timeSlots: [{ slotId: "slot-1", startTime: "2026-12-12T10:00:00Z", endTime: "2026-12-12T13:00:00Z" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.endsWith("/easyShip/2022-03-23/package") && init.method === "POST") {
        return new Response(
          JSON.stringify({
            scheduledPackageId: { amazonOrderId: "408-1234567-1234567", packageId: "pkg-1" },
            packageDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
            packageWeight: { value: 500, unit: "g" },
            packageTimeSlot: { slotId: "slot-1" },
            packageStatus: "ReadyForPickup",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/easyShip/2022-03-23/package?") && init.method === "GET") {
        return new Response(
          JSON.stringify({
            scheduledPackageId: { amazonOrderId: "408-1234567-1234567", packageId: "pkg-1" },
            packageDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
            packageWeight: { value: 500, unit: "g" },
            packageTimeSlot: { slotId: "slot-1" },
            packageStatus: "ReadyForPickup",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.endsWith("/easyShip/2022-03-23/package") && init.method === "PATCH") {
        return new Response(
          JSON.stringify({
            scheduledPackages: [
              {
                scheduledPackageId: { amazonOrderId: "408-1234567-1234567", packageId: "pkg-1" },
                packageDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
                packageWeight: { value: 500, unit: "g" },
                packageTimeSlot: { slotId: "slot-2" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const slots = await listHandoverSlots(
      MOCK_CTX,
      {
        marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
        amazonOrderId: "408-1234567-1234567",
        accessToken: "Atza|test",
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
        weightGrams: 500,
      },
      { fetchImpl: mockFetch }
    );
    assert.equal(slots.timeSlots.length, 1);
    assert.equal(slots.timeSlots[0].slotId, "slot-1");

    const created = await createScheduledPackage(
      MOCK_CTX,
      {
        marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
        amazonOrderId: "408-1234567-1234567",
        accessToken: "Atza|test",
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
        weightGrams: 500,
        packageTimeSlot: { slotId: "slot-1" },
      },
      { fetchImpl: mockFetch }
    );
    assert.equal(created.scheduledPackageId.packageId, "pkg-1");

    const fetched = await getScheduledPackage(
      MOCK_CTX,
      { marketplaceId: AMAZON_INDIA_MARKETPLACE_ID, amazonOrderId: "408-1234567-1234567", accessToken: "Atza|test" },
      { fetchImpl: mockFetch }
    );
    assert.equal(fetched.packageStatus, "ReadyForPickup");

    const updated = await updateScheduledPackages(
      MOCK_CTX,
      {
        marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
        accessToken: "Atza|test",
        scheduledPackageId: { amazonOrderId: "408-1234567-1234567", packageId: "pkg-1" },
        packageTimeSlot: { slotId: "slot-2" },
      },
      { fetchImpl: mockFetch }
    );
    assert.equal(updated.scheduledPackages[0].packageTimeSlot.slotId, "slot-2");
  });

  await t.test("3. 429 Retry-After, 401/403, and 5xx error classification", async () => {
    const throttledFetch = async () =>
      new Response("Too Many Requests", {
        status: 429,
        headers: { "retry-after": "3", "x-amzn-requestid": "req-429" },
      });

    await assert.rejects(
      () =>
        listHandoverSlots(
          MOCK_CTX,
          {
            marketplaceId: AMAZON_INDIA_MARKETPLACE_ID,
            amazonOrderId: "408-1234567-1234567",
            accessToken: "Atza|test",
            lengthCm: 20,
            widthCm: 15,
            heightCm: 10,
            weightGrams: 500,
          },
          { fetchImpl: throttledFetch }
        ),
      (err) => {
        assert.ok(err instanceof AmazonEasyShipApiError);
        assert.equal(err.status, 429);
        assert.equal(err.retryable, true);
        assert.equal(err.retryAfterMs, 3000);
        assert.equal(err.requestId, "req-429");
        return true;
      }
    );

    const forbiddenFetch = async () => new Response("Forbidden", { status: 403 });
    await assert.rejects(
      () =>
        getScheduledPackage(
          MOCK_CTX,
          { marketplaceId: AMAZON_INDIA_MARKETPLACE_ID, amazonOrderId: "408-1234567-1234567", accessToken: "Atza|test" },
          { fetchImpl: forbiddenFetch }
        ),
      (err) => err instanceof AmazonEasyShipApiError && err.status === 403 && err.retryable === false
    );

    const serverErrFetch = async () => new Response("Internal Error", { status: 503 });
    await assert.rejects(
      () =>
        getScheduledPackage(
          MOCK_CTX,
          { marketplaceId: AMAZON_INDIA_MARKETPLACE_ID, amazonOrderId: "408-1234567-1234567", accessToken: "Atza|test" },
          { fetchImpl: serverErrFetch }
        ),
      (err) => err instanceof AmazonEasyShipApiError && err.status === 503 && err.retryable === true
    );

    const abortFetch = async () => {
      const e = new Error("Aborted");
      e.name = "AbortError";
      throw e;
    };
    await assert.rejects(
      () =>
        getScheduledPackage(
          MOCK_CTX,
          { marketplaceId: AMAZON_INDIA_MARKETPLACE_ID, amazonOrderId: "408-1234567-1234567", accessToken: "Atza|test" },
          { fetchImpl: abortFetch }
        ),
      (err) => err instanceof AmazonEasyShipApiError && err.status === 504 && err.retryable === true
    );
  });
});
