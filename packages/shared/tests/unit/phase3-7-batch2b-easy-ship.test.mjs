import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

import amazonOrdersSvc from "../../../database/dist/services/amazon-orders.service.js";
import easyShipSvc from "../../../database/dist/services/amazon-easy-ship.service.js";
import easyShipDocsSvc from "../../../database/dist/services/amazon-easy-ship-documents.service.js";

const { resolveAmazonEasyShipEligibility } = amazonOrdersSvc;
const { kgToIntegerGrams, validateEasyShipPackageInput } = easyShipSvc;
const {
  assertShippingLabelDocumentType,
  parseDocumentReportReferenceId,
  validateSecureAmazonDocumentUrl,
  assertPdfMagicBytes,
  gunzipIfNeeded,
  downloadFeedDocumentBytes,
  EASY_SHIP_MAX_DOCUMENT_BYTES,
} = easyShipDocsSvc;

test("Batch 2B Order Eligibility: programs[] resolution", async (t) => {
  await t.test("1. Eligible when AMAZON_EASY_SHIP is in programs[]", () => {
    const res = resolveAmazonEasyShipEligibility({
      programs: ["AMAZON_EASY_SHIP", "OTHER_PROGRAM"],
      lastUpdatedTime: "2026-12-15T10:00:00Z",
    });
    assert.equal(res.hasPrograms, true);
    assert.equal(res.isEasyShipEligible, true);
    assert.deepEqual(res.amazonPrograms, ["AMAZON_EASY_SHIP", "OTHER_PROGRAM"]);
    assert.equal(res.externalUpdatedAt?.toISOString(), "2026-12-15T10:00:00.000Z");
  });

  await t.test("2. Empty programs: [] clears eligibility", () => {
    const res = resolveAmazonEasyShipEligibility({
      programs: [],
      lastUpdatedTime: "2026-12-15T10:00:00Z",
    });
    assert.equal(res.hasPrograms, true);
    assert.equal(res.isEasyShipEligible, false);
    assert.deepEqual(res.amazonPrograms, []);
  });

  await t.test("3. Absent programs preserves existing eligibility (hasPrograms = false)", () => {
    const res = resolveAmazonEasyShipEligibility({
      lastUpdatedTime: "2026-12-15T10:00:00Z",
    });
    assert.equal(res.hasPrograms, false);
    assert.equal(res.isEasyShipEligible, false);
  });
});

test("Batch 2B Package Weight & Dimensions Validation", async (t) => {
  await t.test("1. kgToIntegerGrams converts exact decimals and rejects fractional grams", () => {
    assert.equal(kgToIntegerGrams("0.011"), 11);
    assert.equal(kgToIntegerGrams(22), 22000);
    assert.equal(kgToIntegerGrams("1.234"), 1234);
    assert.throws(() => kgToIntegerGrams("1.2345"), /fractional grams/i);
    assert.throws(() => kgToIntegerGrams("0.010"), /between 11 g and 22000 g/i);
    assert.throws(() => kgToIntegerGrams("22.001"), /between 11 g and 22000 g/i);
  });

  await t.test("2. validateEasyShipPackageInput sorts dimensions descending and enforces < 70x70x45", () => {
    const ok = validateEasyShipPackageInput({ lengthCm: 30, widthCm: 69, heightCm: 44 }, 500);
    assert.deepEqual(ok.dimensions, { length: 69, width: 44, height: 30, unit: "cm" });
    assert.deepEqual(ok.weight, { value: 500, unit: "g" });

    assert.throws(
      () => validateEasyShipPackageInput({ lengthCm: 70, widthCm: 40, heightCm: 30 }, 500),
      /strictly less than 70 x 70 x 45/i
    );
    assert.throws(
      () => validateEasyShipPackageInput({ lengthCm: 50, widthCm: 50, heightCm: 45 }, 500),
      /strictly less than 70 x 70 x 45/i
    );
    assert.throws(
      () => validateEasyShipPackageInput({ lengthCm: 30, widthCm: 20, heightCm: 10 }, 10.5),
      /whole integer/i
    );
  });
});

test("Batch 2B ShippingLabel-Only & Report Reference Parsing", async (t) => {
  await t.test("1. Accepts ShippingLabel and rejects Invoice/Warranty/PackingSlip", () => {
    assert.equal(assertShippingLabelDocumentType("ShippingLabel"), "ShippingLabel");
    assert.throws(() => assertShippingLabelDocumentType("Invoice"), /Only ShippingLabel is supported/i);
    assert.throws(() => assertShippingLabelDocumentType("Warranty"), /Only ShippingLabel is supported/i);
    assert.throws(() => assertShippingLabelDocumentType("PackingSlip"), /Only ShippingLabel is supported/i);
  });

  await t.test("2. Parses DocumentReportReferenceID from XML or JSON", () => {
    assert.equal(
      parseDocumentReportReferenceId("<Result><DocumentReportReferenceID>REP-12345</DocumentReportReferenceID></Result>"),
      "REP-12345"
    );
    assert.equal(
      parseDocumentReportReferenceId(JSON.stringify({ DocumentReportReferenceID: "REP-999" })),
      "REP-999"
    );
    assert.equal(parseDocumentReportReferenceId("<Result></Result>"), null);
  });
});

test("Batch 2B Secure Report-Document Download", async (t) => {
  await t.test("1. Hostname, HTTPS, port, and credential checks", () => {
    const valid = validateSecureAmazonDocumentUrl(
      "https://tortuga-prod-eu.s3-eu-west-1.amazonaws.com/doc.pdf?X-Amz-Signature=abc"
    );
    assert.equal(valid.hostname, "tortuga-prod-eu.s3-eu-west-1.amazonaws.com");

    assert.throws(
      () => validateSecureAmazonDocumentUrl("http://tortuga-prod-eu.s3-eu-west-1.amazonaws.com/doc.pdf"),
      /HTTPS/i
    );
    assert.throws(
      () => validateSecureAmazonDocumentUrl("https://user:pass@tortuga-prod-eu.s3-eu-west-1.amazonaws.com/doc.pdf"),
      /credentials/i
    );
    assert.throws(
      () => validateSecureAmazonDocumentUrl("https://tortuga-prod-eu.s3-eu-west-1.amazonaws.com:8443/doc.pdf"),
      /custom port/i
    );
    assert.throws(
      () => validateSecureAmazonDocumentUrl("https://evil.example.com/doc.pdf"),
      /Untrusted Amazon document download host/i
    );
  });

  await t.test("2. PDF magic bytes and GZIP decompression", () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.4\n...");
    assert.doesNotThrow(() => assertPdfMagicBytes(pdfBytes));
    assert.throws(() => assertPdfMagicBytes(new TextEncoder().encode("<html>not pdf</html>")), /%PDF-/);

    const gz = new Uint8Array(gzipSync(pdfBytes));
    const out = gunzipIfNeeded(gz, "GZIP");
    assert.doesNotThrow(() => assertPdfMagicBytes(out));
  });

  await t.test("3. Rejects unexpected Content-Encoding and oversized Content-Length", async () => {
    await assert.rejects(
      () =>
        downloadFeedDocumentBytes("https://tortuga-prod-eu.s3-eu-west-1.amazonaws.com/doc.pdf", {
          fetchImpl: async () =>
            new Response(new Uint8Array([1, 2, 3]), {
              status: 200,
              headers: { "content-encoding": "gzip" },
            }),
        }),
      /Unexpected HTTP Content-Encoding/i
    );

    await assert.rejects(
      () =>
        downloadFeedDocumentBytes("https://tortuga-prod-eu.s3-eu-west-1.amazonaws.com/doc.pdf", {
          fetchImpl: async () =>
            new Response(new Uint8Array([1, 2, 3]), {
              status: 200,
              headers: { "content-length": String(EASY_SHIP_MAX_DOCUMENT_BYTES + 1) },
            }),
        }),
      /exceeds maximum allowed size/i
    );
  });
});
