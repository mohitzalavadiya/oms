import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import ExcelJS from "exceljs";
import * as shared from "@oms/shared";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  SETTLEMENT_IMPORT_LIMITS,
  CsvParseError,
  parseSignedInrToPaise,
  formatPaiseToInrString,
  validateSettlementProfileConfig,
  canonicalizeSettlementProfileConfig,
  parseSettlementReportBytes,
  previewSettlementCsvImport,
  buildSettlementErrorCsv,
} = shared;

const {
  ContextAuthorizationError,
  DomainConflictError,
  IdempotencyConflictError,
  ProviderUnavailableError,
} = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_FINANCE_DIR = path.join(REPO_ROOT, "apps/web/src/lib/finance");

function makeBaseProfileConfig(overrides = {}) {
  return {
    fileFormat: "CSV",
    columnMapping: {
      externalSettlementId: "settlement_id",
      settlementDate: "settlement_date",
      externalTransactionId: "tx_id",
      transactionType: "tx_type",
      amount: "amount_inr",
      occurredAt: "tx_date",
      externalOrderId: "order_ref",
      currency: "currency",
    },
    transactionTypeMapping: {
      SALE: "ORDER_SALE",
      COMM: "COMMISSION",
      REFUND: "REFUND_DEDUCTION",
      TCS: "TAX_WITHHOLDING_TCS",
    },
    signConvention: {
      mode: "SIGNED_AMOUNT",
    },
    requiredFields: {
      requireExternalTransactionId: false,
      requireExternalOrderIdForOrderTypes: false,
      dateFormatMode: "AUTO_IST",
    },
    ...overrides,
  };
}

test("parseSignedInrToPaise and formatPaiseToInrString handle exact integer paise", () => {
  assert.equal(parseSignedInrToPaise("1,234.50", "amount"), 123450);
  assert.equal(parseSignedInrToPaise("-45.05", "amount"), -4505);
  assert.equal(parseSignedInrToPaise("500", "amount"), 50000);
  assert.equal(parseSignedInrToPaise("12.3", "amount"), 1230);
  assert.equal(parseSignedInrToPaise("0.00", "amount"), 0);

  assert.equal(formatPaiseToInrString(123450), "1234.50");
  assert.equal(formatPaiseToInrString(-4505), "-45.05");
  assert.equal(formatPaiseToInrString(0), "0.00");

  assert.throws(() => parseSignedInrToPaise("", "amount"), /Decimal\(12,2\)/);
  assert.throws(() => parseSignedInrToPaise("12.345", "amount"), /Decimal\(12,2\)/);
  assert.throws(() => parseSignedInrToPaise("abc", "amount"), /Decimal\(12,2\)/);
});

test("validateSettlementProfileConfig rejects ambiguous mappings and empty transactionTypeMapping", () => {
  validateSettlementProfileConfig(makeBaseProfileConfig());

  assert.throws(
    () =>
      validateSettlementProfileConfig(
        makeBaseProfileConfig({
          columnMapping: {
            externalSettlementId: "same_col",
            settlementDate: "settlement_date",
            externalTransactionId: "same_col",
            transactionType: "tx_type",
            amount: "amount_inr",
            occurredAt: "tx_date",
          },
        })
      ),
    /mapped to both|ambiguous|duplicate/i
  );

  assert.throws(
    () =>
      validateSettlementProfileConfig(
        makeBaseProfileConfig({
          transactionTypeMapping: {},
        })
      ),
    /transactionTypeMapping/i
  );

  const c1 = canonicalizeSettlementProfileConfig(makeBaseProfileConfig());
  const c2 = canonicalizeSettlementProfileConfig({
    requiredFields: {
      dateFormatMode: "AUTO_IST",
      requireExternalOrderIdForOrderTypes: false,
      requireExternalTransactionId: false,
    },
    transactionTypeMapping: {
      TCS: "TAX_WITHHOLDING_TCS",
      REFUND: "REFUND_DEDUCTION",
      COMM: "COMMISSION",
      SALE: "ORDER_SALE",
    },
    columnMapping: {
      currency: "currency",
      externalOrderId: "order_ref",
      occurredAt: "tx_date",
      amount: "amount_inr",
      transactionType: "tx_type",
      externalTransactionId: "tx_id",
      settlementDate: "settlement_date",
      externalSettlementId: "settlement_id",
    },
    signConvention: { mode: "SIGNED_AMOUNT" },
    fileFormat: "CSV",
  });
  assert.equal(c1, c2);
});

test("parseSettlementReportBytes parses UTF-8 CSV and rejects binary/XLSX signatures on CSV", async () => {
  const csvBytes = Buffer.from(
    "\uFEFFsettlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency\r\n" +
      'SET-1,2026-12-01,TX-1,SALE,"1,000.00",2026-12-01,ORD-1,INR\r\n',
    "utf8"
  );
  const parsed = await parseSettlementReportBytes(csvBytes, "CSV");
  assert.equal(parsed.headers.length, 8);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].values.amount_inr, "1,000.00");

  // ZIP/XLSX magic bytes rejected even if CSV format requested
  const xlsxMagic = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  await assert.rejects(
    () => parseSettlementReportBytes(xlsxMagic, "CSV"),
    (err) => err instanceof CsvParseError && err.code === "FILE_SIGNATURE_MISMATCH"
  );
});

test("parseSettlementReportBytes parses valid XLSX with CSV parity and rejects malformed, multi-sheet, formula, macro & zip-bomb inputs", async () => {
  const config = makeBaseProfileConfig({ fileFormat: "XLSX" });

  // 1. Valid single-sheet XLSX -> exact parity with CSV
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Settlements");
  ws.addRow([
    "settlement_id",
    "settlement_date",
    "tx_id",
    "tx_type",
    "amount_inr",
    "tx_date",
    "order_ref",
    "currency",
  ]);
  ws.addRow(["SET-1", "2026-12-01", "TX-1", "SALE", 500, "2026-12-01", "ORD-1", "INR"]);
  ws.addRow(["SET-1", "2026-12-01", "TX-2", "COMM", -50.25, "2026-12-01", "ORD-1", "INR"]);
  const xlsxBuf = new Uint8Array(await wb.xlsx.writeBuffer());

  const parsedXlsx = await parseSettlementReportBytes(xlsxBuf, "XLSX");
  assert.equal(parsedXlsx.rows.length, 2);

  const csvEquivalent = Buffer.from(
    [
      "settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency",
      "SET-1,2026-12-01,TX-1,SALE,500,2026-12-01,ORD-1,INR",
      "SET-1,2026-12-01,TX-2,COMM,-50.25,2026-12-01,ORD-1,INR",
    ].join("\n"),
    "utf8"
  );
  const parsedCsv = await parseSettlementReportBytes(csvEquivalent, "CSV");

  const xlsxPreview = previewSettlementCsvImport({
    parsedCsv: parsedXlsx,
    config,
    existingTransactionsByExtId: new Map(),
  });
  const csvPreview = previewSettlementCsvImport({
    parsedCsv,
    config: makeBaseProfileConfig({ fileFormat: "CSV" }),
    existingTransactionsByExtId: new Map(),
  });
  assert.deepEqual(xlsxPreview.summary, csvPreview.summary);
  assert.equal(xlsxPreview.summary.expectedPayablePaise, 44975);

  // 2. Malformed XLSX
  await assert.rejects(
    () =>
      parseSettlementReportBytes(
        Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03]),
        "XLSX"
      ),
    (err) => err instanceof CsvParseError && err.code === "MALFORMED_XLSX"
  );

  // 3. Multi-sheet XLSX -> AMBIGUOUS_WORKSHEET_COUNT
  const multiWb = new ExcelJS.Workbook();
  multiWb.addWorksheet("Sheet1").addRow(["a"]);
  multiWb.addWorksheet("Sheet2").addRow(["b"]);
  const multiBuf = new Uint8Array(await multiWb.xlsx.writeBuffer());
  await assert.rejects(
    () => parseSettlementReportBytes(multiBuf, "XLSX"),
    (err) => err instanceof CsvParseError && err.code === "AMBIGUOUS_WORKSHEET_COUNT"
  );

  // 4. Formula cell -> FORMULA_CELL_NOT_ALLOWED
  const formulaWb = new ExcelJS.Workbook();
  const fws = formulaWb.addWorksheet("Settlements");
  fws.addRow(["settlement_id", "settlement_date", "tx_type", "amount_inr", "tx_date"]);
  fws.addRow(["SET-1", "2026-12-01", "SALE", { formula: "100+200", result: 300 }, "2026-12-01"]);
  const formulaBuf = new Uint8Array(await formulaWb.xlsx.writeBuffer());
  await assert.rejects(
    () => parseSettlementReportBytes(formulaBuf, "XLSX"),
    (err) => err instanceof CsvParseError && err.code === "FORMULA_CELL_NOT_ALLOWED"
  );

  // 5. Macro-enabled ZIP central directory -> XLSX_MACROS_NOT_ALLOWED
  const macroHeader = Buffer.alloc(128);
  macroHeader.set([0x50, 0x4b, 0x03, 0x04], 0);
  macroHeader.set([0x50, 0x4b, 0x01, 0x02], 4);
  const vbaName = Buffer.from("xl/vbaProject.bin", "utf8");
  macroHeader.writeUInt16LE(vbaName.length, 4 + 28);
  vbaName.copy(macroHeader, 4 + 46);
  await assert.rejects(
    () => parseSettlementReportBytes(new Uint8Array(macroHeader), "XLSX"),
    (err) => err instanceof CsvParseError && err.code === "XLSX_MACROS_NOT_ALLOWED"
  );

  // 6. Oversized uncompressed ZIP -> XLSX_ARCHIVE_TOO_LARGE
  const bombHeader = Buffer.alloc(64);
  bombHeader.set([0x50, 0x4b, 0x03, 0x04], 0);
  bombHeader.set([0x50, 0x4b, 0x01, 0x02], 4);
  bombHeader.writeUInt32LE(30 * 1024 * 1024, 4 + 24);
  await assert.rejects(
    () => parseSettlementReportBytes(new Uint8Array(bombHeader), "XLSX"),
    (err) => err instanceof CsvParseError && err.code === "XLSX_ARCHIVE_TOO_LARGE"
  );

  // 7. ZIP path traversal (Zip Slip ../) -> XLSX_UNSAFE_ARCHIVE_PATH
  const traversalHeader = Buffer.alloc(128);
  traversalHeader.set([0x50, 0x4b, 0x03, 0x04], 0);
  traversalHeader.set([0x50, 0x4b, 0x01, 0x02], 4);
  const evilName = Buffer.from("../../evil.xml", "utf8");
  traversalHeader.writeUInt16LE(evilName.length, 4 + 28);
  evilName.copy(traversalHeader, 4 + 46);
  await assert.rejects(
    () => parseSettlementReportBytes(new Uint8Array(traversalHeader), "XLSX"),
    (err) => err instanceof CsvParseError && err.code === "XLSX_UNSAFE_ARCHIVE_PATH"
  );
});

test("previewSettlementCsvImport normalizes amounts, enforces sign/currency, and detects duplicates vs conflicts", async () => {
  const config = makeBaseProfileConfig();
  const csv = [
    "settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency",
    "SET-1,2026-12-01,TX-NEW,SALE,500.00,2026-12-01,ORD-1,INR",
    "SET-1,2026-12-01,TX-EXACT,COMM,-50.00,2026-12-01,ORD-1,INR",
    "SET-1,2026-12-01,TX-CONFLICT,COMM,-75.00,2026-12-01,ORD-1,INR",
    "SET-1,2026-12-01,TX-TCS,TCS,-5.00,2026-12-01,ORD-1,INR",
  ].join("\n");

  const parsed = await parseSettlementReportBytes(Buffer.from(csv, "utf8"), "CSV");
  const existing = new Map([
    [
      "TX-EXACT",
      {
        id: "ft_1",
        externalTransactionId: "TX-EXACT",
        transactionType: "COMMISSION",
        amountPaise: -5000,
        externalOrderId: "ORD-1",
      },
    ],
    [
      "TX-CONFLICT",
      {
        id: "ft_2",
        externalTransactionId: "TX-CONFLICT",
        transactionType: "COMMISSION",
        amountPaise: -6000,
        externalOrderId: "ORD-1",
      },
    ],
  ]);

  const preview = previewSettlementCsvImport({
    parsedCsv: parsed,
    config,
    existingTransactionsByExtId: existing,
  });

  assert.equal(preview.errors.length, 0);
  assert.equal(preview.summary.totalRows, 4);
  assert.equal(preview.summary.validNewCount, 2);
  assert.equal(preview.summary.exactDuplicateCount, 1);
  assert.equal(preview.summary.conflictCount, 1);
  assert.equal(preview.summary.errorCount, 0);
  assert.equal(preview.summary.expectedPayablePaise, 49500);

  // Blocking errors: wrong currency, wrong sign, zero amount
  const badCsv = [
    "settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency",
    "SET-1,2026-12-01,TX-USD,SALE,100.00,2026-12-01,ORD-1,USD",
    "SET-1,2026-12-01,TX-SIGN,COMM,50.00,2026-12-01,ORD-1,INR",
    "SET-1,2026-12-01,TX-ZERO,SALE,0.00,2026-12-01,ORD-1,INR",
  ].join("\n");
  const badPreview = previewSettlementCsvImport({
    parsedCsv: await parseSettlementReportBytes(Buffer.from(badCsv, "utf8"), "CSV"),
    config,
    existingTransactionsByExtId: new Map(),
  });
  assert.equal(badPreview.summary.errorCount, 3);
  assert.deepEqual(
    badPreview.errors.map((e) => e.code),
    ["UNSUPPORTED_CURRENCY", "INVALID_TRANSACTION_SIGN", "ZERO_AMOUNT_NOT_ALLOWED"]
  );
});

test("previewSettlementCsvImport supports TYPE_DRIVEN_ABSOLUTE and DD_MM_YYYY_IST dates", async () => {
  const config = makeBaseProfileConfig({
    signConvention: { mode: "TYPE_DRIVEN_ABSOLUTE" },
    requiredFields: {
      requireExternalTransactionId: false,
      requireExternalOrderIdForOrderTypes: false,
      dateFormatMode: "DD_MM_YYYY_IST",
    },
  });
  const csv = [
    "settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency",
    "SET-1,08/12/2026,TX-1,SALE,1000.00,08/12/2026,ORD-1,INR",
    "SET-1,08/12/2026,TX-2,COMM,120.50,08/12/2026,ORD-1,INR",
  ].join("\n");
  const preview = previewSettlementCsvImport({
    parsedCsv: await parseSettlementReportBytes(Buffer.from(csv, "utf8"), "CSV"),
    config,
    existingTransactionsByExtId: new Map(),
  });
  assert.equal(preview.errors.length, 0);
  assert.equal(preview.validRows[0].amountPaise, 100000);
  assert.equal(preview.validRows[1].amountPaise, -12050);
  assert.ok(preview.validRows[0].occurredAtIso.startsWith("2026-12-0"));
});

test("buildSettlementErrorCsv neutralizes CSV formula injection", () => {
  const csv = buildSettlementErrorCsv([
    {
      rowNumber: 2,
      code: "VALIDATION_ERROR",
      message: "=CMD('calc')",
      externalTransactionId: "+1234",
      externalSettlementId: "@SUM(A1)",
      externalOrderId: null,
    },
  ]);
  assert.match(csv, /'=CMD\('calc'\)/);
  assert.match(csv, /'\+1234/);
  assert.match(csv, /'@SUM\(A1\)/);
});

test("settlement-preview-token and settlement-import-handlers enforce HMAC binding, replay protection, and error mapping", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-p36-b2-unit-"));
  const origSecret = process.env.IMPORT_PREVIEW_SECRET;
  process.env.IMPORT_PREVIEW_SECRET = "0123456789abcdef0123456789abcdef";

  try {
    const nextServerShim = path.join(tempDir, "next-server.mjs");
    fs.writeFileSync(
      nextServerShim,
      `export const NextResponse = {
        json(body, init) {
          return new Response(JSON.stringify(body), {
            status: init?.status ?? 200,
            headers: { "content-type": "application/json" },
          });
        },
      };`,
      "utf8"
    );

    const tokenSrc = fs.readFileSync(
      path.join(WEB_FINANCE_DIR, "settlement-preview-token.ts"),
      "utf8"
    );
    const tokenOut = path.join(tempDir, "settlement-preview-token.mjs");
    fs.writeFileSync(
      tokenOut,
      ts.transpileModule(tokenSrc, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
        },
      }).outputText,
      "utf8"
    );

    let handlersSrc = fs.readFileSync(
      path.join(WEB_FINANCE_DIR, "settlement-import-handlers.ts"),
      "utf8"
    );
    handlersSrc = handlersSrc
      .replaceAll('"next/server"', `"${pathToFileURL(nextServerShim).href}"`)
      .replaceAll(
        '"@oms/database"',
        `"${pathToFileURL(path.join(REPO_ROOT, "packages/database/dist/index.js")).href}"`
      )
      .replaceAll(
        '"@oms/shared"',
        `"${pathToFileURL(path.join(REPO_ROOT, "packages/shared/dist/index.js")).href}"`
      )
      .replaceAll(
        '"./settlement-preview-token"',
        `"${pathToFileURL(tokenOut).href}"`
      );
    const handlersOut = path.join(tempDir, "settlement-import-handlers.mjs");
    fs.writeFileSync(
      handlersOut,
      ts.transpileModule(handlersSrc, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
        },
      }).outputText,
      "utf8"
    );

    const tokenMod = await import(pathToFileURL(tokenOut).href);
    const handlersMod = await import(pathToFileURL(handlersOut).href);

    const now = 1_700_000_000_000;
    const tok = tokenMod.mintSettlementPreviewToken(
      {
        actorId: "usr_1",
        workspaceId: "ws_1",
        marketplaceAccountId: "ma_1",
        importProfileId: "prof_1",
        profileVersion: 1,
        profileConfigHash: "hash_cfg",
        fileSha256: "hash_file",
        ttlSeconds: 60,
      },
      now
    );

    assert.throws(
      () =>
        tokenMod.verifySettlementPreviewToken(
          tok + "tamper",
          {
            actorId: "usr_1",
            workspaceId: "ws_1",
            marketplaceAccountId: "ma_1",
            importProfileId: "prof_1",
            fileSha256: "hash_file",
          },
          { nowMs: now + 1000, consume: false }
        ),
      /signature/i
    );

    assert.throws(
      () =>
        tokenMod.verifySettlementPreviewToken(
          tok,
          {
            actorId: "usr_1",
            workspaceId: "ws_OTHER",
            marketplaceAccountId: "ma_1",
            importProfileId: "prof_1",
            fileSha256: "hash_file",
          },
          { nowMs: now + 1000, consume: false }
        ),
      /does not match/i
    );

    assert.throws(
      () =>
        tokenMod.verifySettlementPreviewToken(
          tok,
          {
            actorId: "usr_1",
            workspaceId: "ws_1",
            marketplaceAccountId: "ma_1",
            importProfileId: "prof_1",
            fileSha256: "hash_file",
          },
          { nowMs: now + 61_000, consume: false }
        ),
      /expired/i
    );

    const verified = tokenMod.verifySettlementPreviewToken(
      tok,
      {
        actorId: "usr_1",
        workspaceId: "ws_1",
        marketplaceAccountId: "ma_1",
        importProfileId: "prof_1",
        fileSha256: "hash_file",
      },
      { nowMs: now + 1000 }
    );
    assert.equal(verified.profileVersion, 1);

    assert.throws(
      () =>
        tokenMod.verifySettlementPreviewToken(
          tok,
          {
            actorId: "usr_1",
            workspaceId: "ws_1",
            marketplaceAccountId: "ma_1",
            importProfileId: "prof_1",
            fileSha256: "hash_file",
          },
          { nowMs: now + 2000 }
        ),
      /already been consumed/i
    );

    const tenantContext = await mintTenantContextViaServerAuth(t, {
      userId: "usr_1",
      workspaceId: "ws_1",
    });

    const unauthRes = await handlersMod.handleSettlementPreviewRequest(
      new Request("http://localhost/api/finance/settlements/import/preview", {
        method: "POST",
      }),
      {
        authenticateApiWorkspace: async () => {
          throw new ContextAuthorizationError(
            "UNAUTHENTICATED_USER",
            "Auth required"
          );
        },
        previewSettlementImport: async () => {
          throw new Error("should not reach");
        },
        commitSettlementImport: async () => {
          throw new Error("should not reach");
        },
      }
    );
    assert.equal(unauthRes.status, 401);

    const csvFile = new File(["a,b\n1,2\n"], "report.csv", {
      type: "text/csv",
    });
    const forbiddenFd = new FormData();
    forbiddenFd.set("workspaceId", "ws_evil");
    forbiddenFd.set("marketplaceAccountId", "ma_1");
    forbiddenFd.set("importProfileId", "prof_1");
    forbiddenFd.set("file", csvFile);

    const forbiddenRes = await handlersMod.handleSettlementPreviewRequest(
      new Request("http://localhost/api/finance/settlements/import/preview", {
        method: "POST",
        body: forbiddenFd,
      }),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext,
        }),
        previewSettlementImport: async () => {
          throw new Error("should not reach");
        },
        commitSettlementImport: async () => {
          throw new Error("should not reach");
        },
      }
    );
    assert.equal(forbiddenRes.status, 400);
    assert.equal((await forbiddenRes.json()).error, "FORBIDDEN_TENANT_FIELD");

    const fileBytes = Buffer.from(
      "settlement_id,settlement_date,tx_id,tx_type,amount_inr,tx_date,order_ref,currency\nSET-1,2026-12-01,TX-1,SALE,100.00,2026-12-01,ORD-1,INR\n",
      "utf8"
    );
    const expectedSha = crypto
      .createHash("sha256")
      .update(fileBytes)
      .digest("hex");

    const previewFd = new FormData();
    previewFd.set("marketplaceAccountId", "ma_1");
    previewFd.set("importProfileId", "prof_1");
    previewFd.set(
      "file",
      new File([fileBytes], "settlement.csv", { type: "text/csv" })
    );

    const previewRes = await handlersMod.handleSettlementPreviewRequest(
      new Request("http://localhost/api/finance/settlements/import/preview", {
        method: "POST",
        body: previewFd,
      }),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext,
        }),
        previewSettlementImport: async () => ({
          profile: { version: 2 },
          profileConfigHash: "cfg_hash_1",
          fileSha256: expectedSha,
          preview: {
            summary: {
              totalRows: 1,
              validNewCount: 1,
              exactDuplicateCount: 0,
              conflictCount: 0,
              errorCount: 0,
              grossCreditsPaise: 10000,
              totalDeductionsPaise: 0,
              expectedPayablePaise: 10000,
            },
            batches: [],
            validRows: [],
            exactDuplicates: [],
            conflicts: [],
            errors: [],
          },
        }),
        commitSettlementImport: async () => {
          throw new Error("not used");
        },
      }
    );
    assert.equal(previewRes.status, 200);
    const previewJson = await previewRes.json();
    assert.equal(previewJson.canCommit, true);
    assert.equal(previewJson.fileSha256, expectedSha);
    assert.ok(previewJson.previewToken);

    const commitFd = new FormData();
    commitFd.set("marketplaceAccountId", "ma_1");
    commitFd.set("importProfileId", "prof_1");
    commitFd.set("previewToken", previewJson.previewToken);
    commitFd.set("idempotencyKey", "idem-1");
    commitFd.set(
      "file",
      new File([fileBytes], "settlement.csv", { type: "text/csv" })
    );

    const commitRes = await handlersMod.handleSettlementCommitRequest(
      new Request("http://localhost/api/finance/settlements/import/commit", {
        method: "POST",
        body: commitFd,
      }),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext,
        }),
        previewSettlementImport: async () => {
          throw new Error("not used");
        },
        commitSettlementImport: async () => ({
          idempotent: false,
          importBatch: { id: "sib_1" },
          settlementBatches: [{ id: "sb_1" }],
          importedTransactionsCount: 1,
          duplicateRowsCount: 0,
          quarantinedConflictsCount: 0,
        }),
      }
    );
    assert.equal(commitRes.status, 200);
    assert.equal((await commitRes.json()).importedTransactionsCount, 1);

    const reuseRes = await handlersMod.handleSettlementCommitRequest(
      new Request("http://localhost/api/finance/settlements/import/commit", {
        method: "POST",
        body: commitFd,
      }),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext,
        }),
        previewSettlementImport: async () => {
          throw new Error("not used");
        },
        commitSettlementImport: async () => {
          throw new Error("should not reach");
        },
      }
    );
    assert.equal(reuseRes.status, 409);
    assert.equal((await reuseRes.json()).error, "PREVIEW_TOKEN_REUSED");

    const previewFd2 = new FormData();
    previewFd2.set("marketplaceAccountId", "ma_1");
    previewFd2.set("importProfileId", "prof_1");
    previewFd2.set(
      "file",
      new File([fileBytes], "settlement.csv", { type: "text/csv" })
    );
    const previewRes2 = await handlersMod.handleSettlementPreviewRequest(
      new Request("http://localhost/api/finance/settlements/import/preview", {
        method: "POST",
        body: previewFd2,
      }),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext,
        }),
        previewSettlementImport: async () => ({
          profile: { version: 2 },
          profileConfigHash: "cfg_hash_1",
          fileSha256: expectedSha,
          preview: {
            summary: {
              totalRows: 1,
              validNewCount: 1,
              exactDuplicateCount: 0,
              conflictCount: 0,
              errorCount: 0,
              grossCreditsPaise: 10000,
              totalDeductionsPaise: 0,
              expectedPayablePaise: 10000,
            },
            batches: [],
            validRows: [],
            exactDuplicates: [],
            conflicts: [],
            errors: [],
          },
        }),
        commitSettlementImport: async () => {
          throw new Error("not used");
        },
      }
    );
    const p2Json = await previewRes2.json();
    const commitFd2 = new FormData();
    commitFd2.set("marketplaceAccountId", "ma_1");
    commitFd2.set("importProfileId", "prof_1");
    commitFd2.set("previewToken", p2Json.previewToken);
    commitFd2.set("idempotencyKey", "idem-2");
    commitFd2.set(
      "file",
      new File([fileBytes], "settlement.csv", { type: "text/csv" })
    );
    const storageFailRes = await handlersMod.handleSettlementCommitRequest(
      new Request("http://localhost/api/finance/settlements/import/commit", {
        method: "POST",
        body: commitFd2,
      }),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext,
        }),
        previewSettlementImport: async () => {
          throw new Error("not used");
        },
        commitSettlementImport: async () => {
          throw new ProviderUnavailableError(
            "Bucket missing",
            "SETTLEMENT_STORAGE_UPLOAD_FAILED"
          );
        },
      }
    );
    assert.equal(storageFailRes.status, 503);
    assert.equal(
      (await storageFailRes.json()).error,
      "SETTLEMENT_STORAGE_UPLOAD_FAILED"
    );

    assert.equal(SETTLEMENT_IMPORT_LIMITS.MAX_FILE_BYTES, 5 * 1024 * 1024);
    assert.ok(DomainConflictError && IdempotencyConflictError);
  } finally {
    if (origSecret === undefined) {
      delete process.env.IMPORT_PREVIEW_SECRET;
    } else {
      process.env.IMPORT_PREVIEW_SECRET = origSecret;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
