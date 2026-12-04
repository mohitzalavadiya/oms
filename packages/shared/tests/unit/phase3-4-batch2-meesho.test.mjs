import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as shared from "@oms/shared";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  parseMeeshoCsv,
  CsvParseError,
  buildFormulaSafeCsv,
  sanitizeCsvCell,
  previewMeeshoCsvImport,
} = shared;

const { ContextAuthorizationError } = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_SRC = path.join(REPO_ROOT, "apps/web/src");

async function transpileWebFile(relPath, tempDir, rewriteImports = {}) {
  let source = fs.readFileSync(path.join(WEB_SRC, relPath), "utf8");
  for (const [fromSpec, toSpec] of Object.entries(rewriteImports)) {
    source = source.replaceAll(`"${fromSpec}"`, `"${toSpec}"`);
  }
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    },
  });
  const outPath = path.join(tempDir, path.basename(relPath, ".ts") + ".mjs");
  fs.writeFileSync(outPath, transpiled.outputText, "utf8");
  return import(pathToFileURL(outPath).href);
}

const BASE_MAPPING = {
  externalOrderId: "Sub Order No",
  externalLineKey: "Line ID",
  externalSku: "SKU",
  title: "Product Name",
  quantity: "Quantity",
  unitPrice: "Unit Price",
  lineTotal: null,
  paymentMethod: "Payment Mode",
  orderedAt: "Order Date",
  orderStatus: "Status",
  customerName: "Customer",
};

const BASE_OPTIONS = {
  lineKeyStrategy: "EXPLICIT_COLUMN",
  dateFormat: "AUTO_IST",
  paymentMethodMap: { "Cash on Delivery": "COD" },
  statusMap: { "Ready to Ship": "PACKED" },
};

test("Phase 3.4 Batch 2 — Meesho CSV Parser, Mapping, Preview Token & Route Security Unit Suite", async (t) => {
  const prevSecret = process.env.IMPORT_PREVIEW_SECRET;
  process.env.IMPORT_PREVIEW_SECRET = crypto.randomBytes(32).toString("hex");
  const tempDir = fs.mkdtempSync(path.join(__dirname, ".tmp-p34-b2-"));

  t.after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (prevSecret === undefined) delete process.env.IMPORT_PREVIEW_SECRET;
    else process.env.IMPORT_PREVIEW_SECRET = prevSecret;
  });

  const previewTokenMod = await transpileWebFile(
    "lib/integrations/meesho-preview-token.ts",
    tempDir
  );
  const {
    computeImportOptionsHash,
    mintMeeshoPreviewToken,
    verifyMeeshoPreviewToken,
    PreviewTokenError,
  } = previewTokenMod;

  const meeshoHandlers = await transpileWebFile(
    "lib/integrations/meesho-handlers.ts",
    tempDir,
    { "./meesho-preview-token": "./meesho-preview-token.mjs" }
  );
  const { tenantContext } = await mintTenantContextViaServerAuth(t, {
    userId: "usr_b2_unit",
    workspaceId: "ws_b2_unit",
  });

  await t.test("1. CSV parser handles BOM, quoted delimiters, escaped quotes, quoted newlines & rejects malformed/oversized inputs", () => {
    const csvWithBom =
      '\uFEFF"Sub Order No","Line ID","SKU","Product Name","Quantity","Unit Price","Payment Mode","Order Date","Status","Customer"\r\n' +
      '"ORD-1","L1","SKU-1","Cotton ""Tee"",\nBlue","2","499.50","PREPAID","04/12/2026 14:30","Ready to Ship","Asha"\r\n';
    const parsed = parseMeeshoCsv(Buffer.from(csvWithBom, "utf8"));
    assert.equal(parsed.headers.length, 10);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].values["Product Name"], 'Cotton "Tee",\nBlue');

    // Duplicate headers rejected
    assert.throws(
      () => parseMeeshoCsv(Buffer.from("SKU,sku\nA,B\n", "utf8")),
      (err) => err instanceof CsvParseError && err.code === "DUPLICATE_CSV_HEADERS"
    );

    // NUL byte rejected
    assert.throws(
      () => parseMeeshoCsv(new Uint8Array([0x41, 0x00, 0x42])),
      (err) => err instanceof CsvParseError && err.code === "INVALID_CSV_ENCODING"
    );

    // > 5,000 rows rejected
    const tooManyRows = ["SKU\n", ...Array.from({ length: 5001 }, (_, i) => `SKU-${i}\n`)].join("");
    assert.throws(
      () => parseMeeshoCsv(Buffer.from(tooManyRows, "utf8")),
      (err) => err instanceof CsvParseError && err.code === "TOO_MANY_ROWS"
    );

    // Formula-injection-safe export
    assert.equal(sanitizeCsvCell("=CMD('calc')"), "'=CMD('calc')");
    assert.equal(sanitizeCsvCell("+1234"), "'+1234");
    assert.equal(sanitizeCsvCell("-10"), "'-10");
    assert.equal(sanitizeCsvCell("@SUM(A1)"), "'@SUM(A1)");
    const safeCsv = buildFormulaSafeCsv(["msg"], [["=1+1"]]);
    assert.ok(safeCsv.includes("'=1+1"));
  });

  await t.test("2. Canonical mapping, IST dates, status rejection & multi-item order grouping", () => {
    const csv = [
      "Sub Order No,Line ID,SKU,Product Name,Quantity,Unit Price,Payment Mode,Order Date,Status,Customer",
      // Order 1: two distinct lines + one identical duplicate line
      "ORD-100,L1,SKU-A,Item A,2,250.00,PREPAID,04/12/2026 10:00,Ready to Ship,Ravi",
      "ORD-100,L2,SKU-B,Item B,1,100.00,PREPAID,04/12/2026 10:00,Ready to Ship,Ravi",
      "ORD-100,L1,SKU-A,Item A,2,250.00,PREPAID,04/12/2026 10:00,Ready to Ship,Ravi",
      // Order 2: conflicting line key
      "ORD-200,L1,SKU-C,Item C,1,300.00,COD,04/12/2026 11:00,Ready to Ship,Meera",
      "ORD-200,L1,SKU-C,Item C,2,300.00,COD,04/12/2026 11:00,Ready to Ship,Meera",
      // Order 3: unmapped unknown status
      "ORD-300,L1,SKU-D,Item D,1,150.00,PREPAID,04/12/2026 12:00,MYSTERY_STATUS,Kiran",
      // Order 4: conflicting order-level paymentMethod
      "ORD-400,L1,SKU-E,Item E,1,200.00,PREPAID,04/12/2026 12:00,Ready to Ship,Sita",
      "ORD-400,L2,SKU-F,Item F,1,200.00,Cash on Delivery,04/12/2026 12:00,Ready to Ship,Sita",
    ].join("\n");

    const parsed = parseMeeshoCsv(Buffer.from(csv, "utf8"));
    const preview = previewMeeshoCsvImport(parsed, BASE_MAPPING, BASE_OPTIONS);

    assert.equal(preview.validOrderCount, 1);
    assert.equal(preview.deduplicatedRowCount, 1);
    assert.equal(preview.validOrders[0].externalOrderId, "ORD-100");
    assert.equal(preview.validOrders[0].items.length, 2);
    assert.equal(preview.validOrders[0].subtotalAmount, "600.00");
    assert.equal(preview.validOrders[0].totalAmount, "600.00");
    assert.equal(preview.validOrders[0].orderedAt, "2026-12-04T04:30:00.000Z");

    const codes = preview.errors.map((e) => e.code);
    assert.ok(codes.includes("DUPLICATE_CONFLICTING_LINE_KEY"));
    assert.ok(codes.includes("ROW_VALIDATION_ERROR"));
    assert.ok(codes.includes("CONFLICTING_ORDER_FIELDS"));
  });

  await t.test("3. Signed preview token enforces HMAC, TTL, actor/workspace/account/digest/profile/options bindings", () => {
    const fileSha256 = crypto.createHash("sha256").update("csv-bytes").digest("hex");
    const importOptionsHash = computeImportOptionsHash(BASE_MAPPING, BASE_OPTIONS);
    const now = Date.now();
    const { token } = mintMeeshoPreviewToken({
      actorId: "usr_1",
      workspaceId: "ws_1",
      marketplaceAccountId: "acct_1",
      fileSha256,
      profileVersion: 1,
      importOptionsHash,
      nowMs: now,
    });

    const baseVerify = {
      token,
      actorId: "usr_1",
      workspaceId: "ws_1",
      marketplaceAccountId: "acct_1",
      fileSha256,
      profileVersion: 1,
      importOptionsHash,
      nowMs: now + 1000,
    };
    const verified = verifyMeeshoPreviewToken(baseVerify);
    assert.equal(verified.workspaceId, "ws_1");

    // Expired
    assert.throws(
      () => verifyMeeshoPreviewToken({ ...baseVerify, nowMs: now + 16 * 60 * 1000 }),
      (err) => err instanceof PreviewTokenError && err.code === "PREVIEW_TOKEN_EXPIRED"
    );

    // Tampered signature
    const tampered = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    assert.throws(
      () => verifyMeeshoPreviewToken({ ...baseVerify, token: tampered }),
      (err) => err instanceof PreviewTokenError && err.code === "INVALID_PREVIEW_TOKEN"
    );

    // Cross-actor / workspace / account / digest / profileVersion / options mismatches
    for (const override of [
      { actorId: "usr_2" },
      { workspaceId: "ws_2" },
      { marketplaceAccountId: "acct_2" },
      { fileSha256: "f".repeat(64) },
      { profileVersion: 2 },
      { importOptionsHash: "0".repeat(64) },
    ]) {
      assert.throws(
        () => verifyMeeshoPreviewToken({ ...baseVerify, ...override }),
        (err) => err instanceof PreviewTokenError && err.code === "IMPORT_PREVIEW_MISMATCH"
      );
    }
  });

  await t.test("4. Preview/Commit handlers authenticate before body consumption and enforce 5 MB streaming cap", async () => {
    let bodyReadAttempted = false;
    const unauthReq = {
      url: "http://localhost/api/integrations/meesho/import/preview",
      method: "POST",
      headers: new Headers({ "content-type": "multipart/form-data; boundary=x" }),
      body: {
        getReader() {
          bodyReadAttempted = true;
          throw new Error("Should not read body before auth");
        },
      },
    };

    const unauthRes = await meeshoHandlers.handleMeeshoPreviewRequest(unauthReq, {
      authenticateApiWorkspace: async () => {
        throw new ContextAuthorizationError("UNAUTHENTICATED_USER", "Not signed in");
      },
      getMeeshoManualImportProfile: async () => null,
      commitMeeshoOrderImport: async () => ({}),
    });
    assert.equal(unauthRes.status, 401);
    assert.equal(bodyReadAttempted, false);

    // Oversized stream without Content-Length rejected with 413
    const oversizedBytes = new Uint8Array(5 * 1024 * 1024 + 300 * 1024);
    const oversizedReq = new Request("http://localhost/api/integrations/meesho/import/preview", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=x" },
      body: oversizedBytes,
    });
    const oversizedRes = await meeshoHandlers.handleMeeshoPreviewRequest(oversizedReq, {
      authenticateApiWorkspace: async () => ({
        userId: "usr_b2_unit",
        workspaceId: "ws_b2_unit",
        tenantContext,
      }),
      getMeeshoManualImportProfile: async () => null,
      commitMeeshoOrderImport: async () => ({}),
    });
    assert.equal(oversizedRes.status, 413);
  });
});
