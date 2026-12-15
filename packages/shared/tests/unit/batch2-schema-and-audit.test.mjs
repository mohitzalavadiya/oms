import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { Prisma, $Enums } from "@prisma/client";
import * as dbModule from "@oms/database";
import { mintTenantContextViaServerAuth } from "./helpers/batch1-auth-fixture.mjs";

const {
  appendTransactionalAuditEvent,
  StrictAuditValidationError,
} = dbModule;

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
  "../../../../"
);

const MIGRATION_PATH = path.join(
  REPO_ROOT,
  "packages/database/prisma/migrations/20261201104215_phase3_2_oms_mvp_domain/migration.sql"
);

const F8_MIGRATION_PATH = path.join(
  REPO_ROOT,
  "packages/database/prisma/migrations/20261202104500_phase3_2_f8_shipment_readiness/migration.sql"
);

const EXPECTED_MVP_MODELS = [
  "MarketplaceAccount",
  "MarketplaceCredential",
  "Warehouse",
  "Product",
  "ProductVariant",
  "ProductCostHistory",
  "MarketplaceListing",
  "InventoryBalance",
  "InventoryMovement",
  "InventoryReservation",
  "InventoryShortage",
  "Order",
  "OrderItem",
  "Shipment",
  "ShipmentItem",
  "ShipmentDispatchItem",
  "MarketplaceSyncJob",
  "WebhookEvent",
];

const EXPECTED_PHASE2_MODELS = ["User", "Workspace", "AuditLog", "AuthRateLimit"];

const EXPECTED_PHASE3_5_MODELS = [
  "ReturnRequest",
  "ReturnItem",
  "ReturnShipment",
  "ReturnShipmentItem",
  "ReturnInspection",
  "ReturnInspectionMovement",
  "ReturnInspectionDispatchAllocation",
  "QCEvidence",
  "RefundTransaction",
  "RefundItem",
];

const EXPECTED_PHASE3_6_MODELS = [
  "SettlementImportProfile",
  "SettlementImportBatch",
  "SettlementBatch",
  "FinancialTransaction",
  "BankPayout",
  "BankReconciliationMatch",
  "ReconciliationDiscrepancy",
];

const FORBIDDEN_FUTURE_OR_EXCLUDED_MODELS = [
  "Package",
  "DeliveryAttempt",
];

const EXPECTED_ENUM_VALUES = {
  UserRole: ["PLATFORM_ADMIN", "BUSINESS_OWNER"],
  UserStatus: ["ACTIVE", "SUSPENDED"],
  Channel: ["AMAZON", "FLIPKART", "MEESHO"],
  AccountStatus: ["CONNECTED", "DISCONNECTED", "ERROR", "SUSPENDED"],
  ProductStatus: ["DRAFT", "ACTIVE", "INACTIVE", "ARCHIVED"],
  StockBucket: ["ON_HAND", "DAMAGED", "RESERVED", "SAFETY_STOCK"],
  MovementSourceType: [
    "OPENING_STOCK",
    "STOCK_RECEIPT",
    "MANUAL_ADJUSTMENT",
    "ORDER_RESERVE",
    "RESERVATION_RELEASE",
    "SHIPMENT_DISPATCH",
    "DISPATCH_REVERSAL",
    "RETURN_RESTOCK",
    "RETURN_DAMAGED",
    "RETURN_INSPECTION_REVERSAL",
    "DAMAGE_CORRECTION",
    "DAMAGE_WRITEOFF",
    "SAFETY_STOCK_ADJUSTMENT",
  ],
  OrderStatus: [
    "PENDING",
    "CONFIRMED",
    "PROCESSING",
    "PACKED",
    "SHIPPED",
    "DELIVERED",
    "CANCELLED",
    "RTO",
  ],
  PaymentMethod: ["PREPAID", "COD"],
  CodCollectionStatus: [
    "NOT_APPLICABLE",
    "UNVERIFIED",
    "PARTIALLY_COLLECTED",
    "COLLECTED",
  ],
  ShortageStatus: ["OPEN", "PARTIALLY_RESOLVED", "RESOLVED", "CANCELLED"],
  ShipmentInternalStatus: [
    "PENDING",
    "PARTIALLY_PACKED",
    "PACKED",
    "READY_TO_DISPATCH",
    "PARTIALLY_DISPATCHED",
    "DISPATCHED",
    "PARTIALLY_HANDED_OVER",
    "IN_TRANSIT",
    "DELIVERY_FAILED_AWAITING_RETRY",
    "PARTIALLY_DELIVERED",
    "DELIVERED",
    "RTO_IN_PROGRESS",
    "RTO_DELIVERED",
    "MIXED_DELIVERED_AND_RTO",
    "CANCELLED",
  ],
  ShipmentHandoverStatus: [
    "PENDING_HANDOVER",
    "PARTIALLY_HANDED_OVER",
    "HANDED_OVER",
    "RETURNED_TO_SELLER",
  ],
  DispatchEntryType: ["DISPATCH", "REVERSAL"],
  SyncJobType: [
    "ORDER_SYNC",
    "INVENTORY_PUSH",
    "LISTING_SYNC",
    "SHIPMENT_SYNC",
    "TOKEN_REFRESH",
  ],
  SyncJobStatus: ["QUEUED", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"],
  WebhookResolutionStatus: [
    "RESOLVED",
    "IGNORED",
    "FAILED",
    "UNRESOLVED_NO_DEDUP",
  ],
};

const EXPECTED_PHASE3_7_AND_SECURITY_MODELS = [
  "AmazonEasyShipSchedule",
  "AmazonEasyShipDocument",
  "SecurityIncident",
];

test("Batch 2 Schema Models, Enums & Immutability Contract (Offline)", async (t) => {
  await t.test("generated Prisma client exposes the 4 Phase 2 + 18 MVP + 10 Phase 3.5 Batch 1 + 7 Phase 3.6 Batch 1 + 3 Phase 3.7/Security models", () => {
    const dmmfModels = Prisma.dmmf.datamodel.models.map((m) => m.name);
    const expectedAll = [
      ...EXPECTED_PHASE2_MODELS,
      ...EXPECTED_MVP_MODELS,
      ...EXPECTED_PHASE3_5_MODELS,
      ...EXPECTED_PHASE3_6_MODELS,
      ...EXPECTED_PHASE3_7_AND_SECURITY_MODELS,
    ];

    assert.strictEqual(
      dmmfModels.length,
      42,
      `Expected exactly 42 models (4 Phase 2 + 18 MVP + 10 Phase 3.5 + 7 Phase 3.6 + 3 Phase 3.7/Security), found ${dmmfModels.length}: ${dmmfModels.join(", ")}`
    );

    for (const modelName of expectedAll) {
      assert.ok(dmmfModels.includes(modelName), `Missing expected Prisma model: ${modelName}`);
    }

    for (const forbidden of FORBIDDEN_FUTURE_OR_EXCLUDED_MODELS) {
      assert.ok(!dmmfModels.includes(forbidden), `Forbidden or deferred model must not exist in Batch 2: ${forbidden}`);
    }

    const dmmfEnums = Prisma.dmmf.datamodel.enums;
    assert.strictEqual(dmmfEnums.length, 41, "Expected 41 Prisma enums (2 Phase 2 + 15 Batch 2 + 9 Phase 3.5 + 11 Phase 3.6 + 4 Phase 3.7/Security)");
    for (const [enumName, expectedLabels] of Object.entries(EXPECTED_ENUM_VALUES)) {
      const enumDef = dmmfEnums.find((e) => e.name === enumName);
      assert.ok(enumDef, `Missing Prisma enum ${enumName}`);
      assert.deepStrictEqual(
        enumDef.values.map((v) => v.name),
        expectedLabels,
        `Enum labels mismatch for ${enumName}`
      );
      assert.ok($Enums[enumName], `$Enums.${enumName} must exist on generated Prisma client`);
    }
  });

  await t.test("enforces AuditLog idempotencyKey + composite index and immutability of ShipmentDispatchItem & InventoryMovement", () => {
    const modelMap = new Map(
      Prisma.dmmf.datamodel.models.map((m) => [m.name, m])
    );

    const auditLogModel = modelMap.get("AuditLog");
    const idempField = auditLogModel.fields.find((f) => f.name === "idempotencyKey");
    assert.ok(idempField, "AuditLog.idempotencyKey field must exist");
    assert.strictEqual(idempField.isRequired, false);
    assert.strictEqual(idempField.isUnique, true);

    const dispatchItemModel = modelMap.get("ShipmentDispatchItem");
    assert.ok(
      !dispatchItemModel.fields.some((f) => f.name === "updatedAt"),
      "ShipmentDispatchItem must be 100% immutable with zero updatedAt field"
    );

    const movementModel = modelMap.get("InventoryMovement");
    assert.ok(
      !movementModel.fields.some((f) => f.name === "updatedAt"),
      "InventoryMovement must be append-only with zero updatedAt field"
    );

    const productModel = modelMap.get("Product");
    const gstField = productModel.fields.find((f) => f.name === "gstRate");
    assert.ok(gstField && gstField.type === "Decimal" && !gstField.isRequired);

    const shipmentModel = modelMap.get("Shipment");
    for (const dimField of ["weightKg", "lengthCm", "widthCm", "heightCm"]) {
      const field = shipmentModel.fields.find((f) => f.name === dimField);
      assert.ok(field && field.type === "Decimal" && !field.isRequired, `Missing optional Decimal Shipment.${dimField}`);
    }

    const readinessVersionField = shipmentModel.fields.find((f) => f.name === "readinessVersion");
    const readyVersionField = shipmentModel.fields.find((f) => f.name === "readyVersion");
    const readyAtField = shipmentModel.fields.find((f) => f.name === "readyAt");
    assert.ok(
      readinessVersionField &&
        readinessVersionField.type === "Int" &&
        readinessVersionField.isRequired &&
        readinessVersionField.default === 0,
      "Shipment.readinessVersion must be required Int defaulting to 0"
    );
    assert.ok(
      readyVersionField && readyVersionField.type === "Int" && !readyVersionField.isRequired,
      "Shipment.readyVersion must be nullable Int"
    );
    assert.ok(
      readyAtField && readyAtField.type === "DateTime" && !readyAtField.isRequired,
      "Shipment.readyAt must be nullable DateTime"
    );
    assert.ok(
      !shipmentModel.fields.some((f) => f.name === "readyByUserId"),
      "Shipment must not duplicate actor attribution via readyByUserId"
    );
  });

  await t.test("retains tenant context security boundaries on @oms/database barrel exports", () => {
    assert.strictEqual(typeof dbModule.appendTransactionalAuditEvent, "function");
    assert.strictEqual("authenticateSessionTenantContext" in dbModule, false);
    assert.strictEqual("createTenantContext" in dbModule, false);
    assert.strictEqual("mintTenantContext" in dbModule, false);
  });
});

test("Batch 2 Migration SQL Structural & Constraint Audit (Offline)", async (t) => {
  await t.test("contains zero destructive DDL, 26 mandatory CFKs + 3 OPT-CFKs (all RESTRICT), 6 partial unique indexes, Option B functional index, and 52 CHECK constraints", () => {
    assert.ok(fs.existsSync(MIGRATION_PATH), `Expected Batch 2 migration file at ${MIGRATION_PATH}`);
    const sql = fs.readFileSync(MIGRATION_PATH, "utf8");

    assert.notStrictEqual(sql.charCodeAt(0), 0xfeff, "migration.sql must be UTF-8 without BOM");

    const upper = sql.toUpperCase();
    for (const forbidden of ["DROP TABLE", "DROP COLUMN", "DROP CONSTRAINT", "DROP INDEX", "TRUNCATE ", "DELETE FROM "]) {
      assert.ok(!upper.includes(forbidden), `Forbidden destructive DDL detected: ${forbidden}`);
    }

    const fkLines = sql
      .split(/\r?\n/)
      .filter((line) => line.includes("ADD CONSTRAINT") && line.includes("FOREIGN KEY ("));
    const cfks = fkLines.filter((line) => line.includes('FOREIGN KEY ("workspaceId",'));
    const ordinaryFks = fkLines.filter((line) => !line.includes('FOREIGN KEY ("workspaceId",'));

    assert.strictEqual(cfks.length, 29, "Expected exactly 29 composite FKs (26 mandatory + 3 OPT-CFK)");
    assert.strictEqual(ordinaryFks.length, 8, "Expected 8 new ordinary single-column FKs");
    for (const cfk of cfks) {
      assert.ok(
        cfk.includes("ON DELETE RESTRICT"),
        `Every composite FK must use ON DELETE RESTRICT (never SET NULL): ${cfk}`
      );
      assert.ok(
        !cfk.includes("ON DELETE SET NULL"),
        `Composite FK must never use ON DELETE SET NULL: ${cfk}`
      );
    }

    const expectedPartialIndexes = [
      "MarketplaceCredential_active_account_key",
      "ProductCostHistory_active_variant_cost_key",
      "MarketplaceListing_account_external_listing_key",
      "Shipment_order_external_shipment_key",
      "MarketplaceSyncJob_active_account_job_key",
      "WebhookEvent_resolved_account_event_key",
      "AuditLog_delivery_target_idx",
    ];
    for (const indexName of expectedPartialIndexes) {
      assert.ok(sql.includes(`"${indexName}"`), `Missing filtered index ${indexName} in migration.sql`);
    }

    assert.ok(
      sql.includes("WHERE \"action\" IN ('DELIVERY_CORRECTED', 'CARRIER_HANDOVER_CORRECTED')"),
      "AuditLog_delivery_target_idx must implement approved Option B predicate"
    );

    const checkMatches = [...sql.matchAll(/ADD CONSTRAINT "([^"]+)" CHECK /g)];
    assert.strictEqual(checkMatches.length, 52, "Expected 52 CHECK constraints in migration.sql");

    const allIdentifiers = [
      ...[...sql.matchAll(/ADD CONSTRAINT "([^"]+)"/g)].map((m) => m[1]),
      ...[...sql.matchAll(/CREATE (?:UNIQUE )?INDEX "([^"]+)"/g)].map((m) => m[1]),
    ];
    for (const id of allIdentifiers) {
      assert.ok(
        id.length <= 63,
        `PostgreSQL identifier exceeds 63-char NAMEDATALEN limit (${id.length}): ${id}`
      );
    }
  });

  await t.test("Stage 1 F.8 additive Shipment readiness migration SQL defines 3 fields, not-ready backfill, and all 3 CHECKs without destructive DDL", () => {
    assert.ok(fs.existsSync(F8_MIGRATION_PATH), `Expected F.8 migration file at ${F8_MIGRATION_PATH}`);
    const sql = fs.readFileSync(F8_MIGRATION_PATH, "utf8");
    const nonCommentSql = sql
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    const upper = nonCommentSql.toUpperCase();

    assert.notStrictEqual(sql.charCodeAt(0), 0xfeff, "F.8 migration.sql must be UTF-8 without BOM");
    for (const forbidden of ["DROP TABLE", "DROP COLUMN", "DROP CONSTRAINT", "DROP INDEX", "TRUNCATE ", "DELETE FROM ", "READYBYUSERID", "READY_TO_DISPATCH"]) {
      assert.ok(!upper.includes(forbidden), `Forbidden DDL or inferred readiness keyword in F.8 migration: ${forbidden}`);
    }

    assert.ok(nonCommentSql.includes('"readinessVersion" INTEGER NOT NULL DEFAULT 0'));
    assert.ok(nonCommentSql.includes('"readyVersion" INTEGER'));
    assert.ok(nonCommentSql.includes('"readyAt" TIMESTAMP(3)'));
    assert.match(
      nonCommentSql,
      /UPDATE "Shipment"\s+SET\s+"readinessVersion" = 0,\s+"readyVersion" = NULL,\s+"readyAt" = NULL\s*;/s
    );

    const checkMatches = [...nonCommentSql.matchAll(/ADD CONSTRAINT "([^"]+)" CHECK /g)];
    assert.strictEqual(checkMatches.length, 3, "Expected all 3 approved F.8 CHECK constraints");
    assert.ok(nonCommentSql.includes('"Shipment_readinessVersion_nonneg_chk"'));
    assert.ok(nonCommentSql.includes('"Shipment_ready_pair_chk"'));
    assert.ok(nonCommentSql.includes('"Shipment_ready_version_eq_chk"'));
    assert.ok(nonCommentSql.includes('"readinessVersion" >= 0'));
    assert.ok(nonCommentSql.includes('"readyVersion" IS NULL OR "readyVersion" = "readinessVersion"'));

    for (const m of checkMatches) {
      assert.ok(m[1].length <= 63, `Constraint ${m[1]} exceeds 63-char limit`);
    }
  });
});

test("Batch 2 Strict Audit Idempotency Key Persistence Contract (Offline)", async (t) => {
  await t.test("writes trimmed idempotencyKey into tx.auditLog.create when supplied and omits when absent", async (t) => {
    const { tenantContext } = await mintTenantContextViaServerAuth(t);
    const createdRows = [];
    const mockTx = {
      auditLog: {
        async create(args) {
          createdRows.push(args.data);
          return { id: `al_${createdRows.length}`, ...args.data };
        },
      },
    };

    await appendTransactionalAuditEvent(mockTx, {
      context: tenantContext,
      action: "DELIVERY_CONFIRMED",
      resource: "ShipmentDispatchItem",
      resourceId: "sdi_101",
      idempotencyKey: "  deliv:success:ws_1:sdi_101:IN_TRANSIT:evt_101  ",
      requireIdempotencyKey: true,
      metadata: { qtyDelta: 2 },
    });

    await appendTransactionalAuditEvent(mockTx, {
      context: tenantContext,
      action: "ADMIN_NOTE",
      resource: "ShipmentDispatchItem",
      resourceId: "sdi_101",
    });

    assert.strictEqual(createdRows.length, 2);
    assert.strictEqual(
      createdRows[0].idempotencyKey,
      "deliv:success:ws_1:sdi_101:IN_TRANSIT:evt_101"
    );
    assert.strictEqual("idempotencyKey" in createdRows[1], false);

    await assert.rejects(
      () =>
        appendTransactionalAuditEvent(mockTx, {
          context: tenantContext,
          action: "DELIVERY_CONFIRMED",
          resource: "ShipmentDispatchItem",
          resourceId: "sdi_101",
          idempotencyKey: "   ",
        }),
      (err) => err instanceof StrictAuditValidationError
    );
  });
});
