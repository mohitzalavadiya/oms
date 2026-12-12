import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const { ContextAuthorizationError } = dbModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_FINANCE_DIR = path.join(REPO_ROOT, "apps/web/src/lib/finance");

test("finance-export-handlers enforce auth, reject tenant params, and produce formula-safe INR CSVs", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "oms-p36-b4-unit-"));
  try {
    const nextServerShim = path.join(tempDir, "next-server.mjs");
    fs.writeFileSync(
      nextServerShim,
      `export class NextResponse extends Response {
        static json(body, init) {
          return new Response(JSON.stringify(body), {
            status: init?.status ?? 200,
            headers: { "content-type": "application/json" },
          });
        }
      }`,
      "utf8"
    );

    let src = fs.readFileSync(
      path.join(WEB_FINANCE_DIR, "finance-export-handlers.ts"),
      "utf8"
    );
    src = src
      .replaceAll('"next/server"', `"${pathToFileURL(nextServerShim).href}"`)
      .replaceAll(
        '"@oms/database"',
        `"${pathToFileURL(path.join(REPO_ROOT, "packages/database/dist/index.js")).href}"`
      )
      .replaceAll(
        '"@oms/shared"',
        `"${pathToFileURL(path.join(REPO_ROOT, "packages/shared/dist/index.js")).href}"`
      );
    const outPath = path.join(tempDir, "finance-export-handlers.mjs");
    fs.writeFileSync(
      outPath,
      ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
        },
      }).outputText,
      "utf8"
    );

    const mod = await import(pathToFileURL(outPath).href);

    // 1. Formula-safe CSV builders
    const csv = mod.buildDiscrepanciesExportCsv([
      {
        id: "disc_1",
        category: "COD_UNVERIFIED",
        status: "OPEN",
        settlementBatchId: "sb_1",
        orderId: "ord_1",
        expectedAmount: { toString: () => "0.00" },
        actualAmount: { toString: () => "500.00" },
        varianceAmount: { toString: () => "-125.50" },
        reopenCount: 1,
        resolutionNotes: "=CMD('calc')",
        createdAt: new Date("2026-12-09T00:00:00Z"),
      },
    ]);
    assert.match(csv, /'=CMD\('calc'\)/);
    assert.match(csv, /-125\.50/);

    // 2. Unauthenticated -> 401
    const unauth = await mod.handleFinanceExportRequest(
      new Request("http://localhost/api/finance/reports/export?kind=settlements"),
      {
        authenticateApiWorkspace: async () => {
          throw new ContextAuthorizationError("UNAUTHENTICATED_USER", "Auth required");
        },
      }
    );
    assert.equal(unauth.status, 401);

    const auth = await mintTenantContextViaServerAuth(t, {
      userId: "usr_1",
      workspaceId: "ws_1",
    });

    // 3. Forbidden workspaceId param -> 400
    const forbidden = await mod.handleFinanceExportRequest(
      new Request(
        "http://localhost/api/finance/reports/export?kind=settlements&workspaceId=ws_evil"
      ),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext: auth.tenantContext,
        }),
      }
    );
    assert.equal(forbidden.status, 400);
    assert.equal((await forbidden.json()).error, "FORBIDDEN_TENANT_FIELD");

    // 4. Invalid kind -> 400
    const badKind = await mod.handleFinanceExportRequest(
      new Request("http://localhost/api/finance/reports/export?kind=unknown"),
      {
        authenticateApiWorkspace: async () => ({
          userId: "usr_1",
          workspaceId: "ws_1",
          tenantContext: auth.tenantContext,
        }),
      }
    );
    assert.equal(badKind.status, 400);
    assert.equal((await badKind.json()).error, "INVALID_EXPORT_KIND");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
