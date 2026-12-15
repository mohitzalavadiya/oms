import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import {
  EASY_SHIP_FEED_TYPE,
  AmazonEasyShipApiError,
  computeEasyShipDocumentFingerprint,
  buildEasyShipDocumentsFeedXml,
  gunzipIfNeeded,
  uploadFeedDocumentContent,
  downloadFeedDocumentBytes,
} from "@oms/database";

test("Phase 3.7 Batch 3 — Easy Ship Documents (Feeds API v2021-06-30)", async (t) => {
  await t.test("1. Feed XML builder and deterministic fingerprint", () => {
    assert.equal(EASY_SHIP_FEED_TYPE, "POST_EASYSHIP_DOCUMENTS");
    const xml = buildEasyShipDocumentsFeedXml({
      amazonOrderId: "408-1234567-1234567",
      documentType: "ShippingLabel",
    });
    assert.ok(xml.includes("<AmazonOrderID>408-1234567-1234567</AmazonOrderID>"));
    assert.ok(xml.includes("<DocumentType>ShippingLabel</DocumentType>"));

    const fp1 = computeEasyShipDocumentFingerprint({
      workspaceId: "ws-1",
      scheduleId: "sched-1",
      documentType: "ShippingLabel",
    });
    const fp2 = computeEasyShipDocumentFingerprint({
      workspaceId: "ws-1",
      scheduleId: "sched-1",
      documentType: "Invoice",
    });
    assert.equal(fp1.length, 64);
    assert.notEqual(fp1, fp2);
  });

  await t.test("2. Pre-signed upload and download handling", async () => {
    const mockFetch = async (url, init) => {
      if (init?.method === "PUT" && url === "https://s3.example.com/upload") {
        return new Response(null, { status: 200 });
      }
      if (init?.method === "GET" && url === "https://tortuga-prod-eu.s3-eu-west-1.amazonaws.com/download") {
        return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
      }
      return new Response("Forbidden", { status: 403 });
    };

    await uploadFeedDocumentContent("https://s3.example.com/upload", "<xml/>", { fetchImpl: mockFetch });
    const bytes = await downloadFeedDocumentBytes("https://tortuga-prod-eu.s3-eu-west-1.amazonaws.com/download", { fetchImpl: mockFetch });
    assert.deepEqual(Array.from(bytes), [37, 80, 68, 70]);

    await assert.rejects(
      () => downloadFeedDocumentBytes("https://tortuga-prod-eu.s3-eu-west-1.amazonaws.com/forbidden", { fetchImpl: mockFetch }),
      (err) => err instanceof AmazonEasyShipApiError && err.status === 403 && err.retryable === false
    );
  });

  await t.test("3. GZIP decompression and uncompressed passthrough", () => {
    const raw = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    assert.deepEqual(gunzipIfNeeded(raw), raw);
    const gz = new Uint8Array(gzipSync(raw));
    assert.deepEqual(gunzipIfNeeded(gz, "GZIP"), raw);
  });
});
