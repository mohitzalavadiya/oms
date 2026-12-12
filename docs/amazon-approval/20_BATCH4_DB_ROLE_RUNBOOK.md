# SelloOMS — Batch 4 Least-Privilege Database Role Runbook & 43-Table Matrix

**Status:** Prepared Locally (Blocker 1 & Blocker 2 Remediated — Not Applied)  
**Migration File:** `packages/database/prisma/migrations/20261212150000_batch4_rls_and_runtime_roles/migration.sql`  
**Architecture:** ADR-007 Preserved (Shared PostgreSQL + PgBouncer `:6543`, `TenantContext`, composite `(workspaceId, id)` FKs, zero `SET LOCAL`).

---

## 1. Deterministic Provisioning & Migration Sequence

1. **Provision runtime roles first** (via `DIRECT_URL` / Supabase SQL Editor, Section 2A below). Re-running is idempotent and enforces `NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`.
2. **Verify role attributes** (`pg_roles` check: `rolbypassrls = false`, `rolsuper = false`, `rolcanlogin = true`).
3. **Run Prisma migrations** (`prisma migrate deploy` via `DIRECT_URL`, `:5432`). Migration `20261212150000` **fails closed** (`RAISE EXCEPTION`) if either role is missing.
4. **Apply idempotent table/sequence grants** (Section 2B below) and verify `pg_policies`, `pg_tables` (`rowsecurity = true` on all 43 tables), and `information_schema.table_privileges`.
5. **Switch runtime `DATABASE_URL` (`:6543`)** to `oms_web_runtime` / `oms_worker_runtime` only after verification.

---

## 2A. Step 1 SQL — Idempotent Role Provisioning (Run BEFORE `prisma migrate deploy`)

```sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'oms_web_runtime') THEN
    CREATE ROLE oms_web_runtime LOGIN PASSWORD '<STRONG_WEB_PASSWORD>'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  ELSE
    ALTER ROLE oms_web_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'oms_worker_runtime') THEN
    CREATE ROLE oms_worker_runtime LOGIN PASSWORD '<STRONG_WORKER_PASSWORD>'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  ELSE
    ALTER ROLE oms_worker_runtime WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END $$;
```

## 2B. Step 4 SQL — Idempotent Table & Sequence Grants (Run AFTER `prisma migrate deploy`)

```sql
GRANT USAGE ON SCHEMA public TO oms_web_runtime, oms_worker_runtime;

-- Web runtime grants (42 application tables; excludes _prisma_migrations)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public."AuditLog", public."AuthRateLimit", public."BankPayout",
  public."BankReconciliationMatch", public."FinancialTransaction",
  public."InventoryBalance", public."InventoryMovement",
  public."InventoryReservation", public."InventoryShortage",
  public."MarketplaceAccount", public."MarketplaceCredential",
  public."MarketplaceListing", public."MarketplaceSyncJob",
  public."Order", public."OrderItem", public."Product",
  public."ProductCostHistory", public."ProductVariant", public."QCEvidence",
  public."ReconciliationDiscrepancy", public."RefundItem",
  public."RefundTransaction", public."ReturnInspection",
  public."ReturnInspectionDispatchAllocation", public."ReturnInspectionMovement",
  public."ReturnItem", public."ReturnRequest", public."ReturnShipment",
  public."ReturnShipmentItem", public."SecurityIncident",
  public."SettlementBatch", public."SettlementImportBatch",
  public."SettlementImportProfile", public."Shipment",
  public."ShipmentDispatchItem", public."ShipmentItem", public."User",
  public."Warehouse", public."WebhookEvent", public."Workspace",
  public."AmazonEasyShipSchedule", public."AmazonEasyShipDocument"
TO oms_web_runtime;

-- Worker runtime grants (minimum operational & ORDER_SYNC inventory privileges)
GRANT SELECT, INSERT ON public."AuditLog", public."InventoryMovement" TO oms_worker_runtime;
GRANT SELECT, INSERT, UPDATE ON public."InventoryBalance" TO oms_worker_runtime;
GRANT SELECT ON public."AuthRateLimit", public."User", public."Workspace",
  public."Warehouse", public."Product", public."ProductVariant",
  public."MarketplaceListing" TO oms_worker_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public."InventoryReservation", public."InventoryShortage",
  public."MarketplaceAccount", public."MarketplaceCredential",
  public."MarketplaceSyncJob", public."WebhookEvent",
  public."Order", public."OrderItem",
  public."Shipment", public."ShipmentItem", public."ShipmentDispatchItem",
  public."AmazonEasyShipSchedule", public."AmazonEasyShipDocument"
TO oms_worker_runtime;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO oms_web_runtime, oms_worker_runtime;
```

---

## 3. Complete 43-Table RLS, Policy, Grant & Isolation Matrix

| Table | RLS Status | Policy | Permitted Roles | Exact Grants | Isolation Mechanism |
|---|---|---|---|---|---|
| `User` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `S` | `TenantContext` / `PlatformAdminContext` |
| `Workspace` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `S` | `Workspace.ownerId` unique FK + `TenantContext` |
| `AuditLog` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `SI` | `TenantContext` / `PlatformAdminContext` + redaction |
| `AuthRateLimit` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `S` | HMAC-SHA256 `bucketKey` |
| `InventoryBalance` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `SIU` | `TenantContext` + composite `(workspaceId, id)` FK |
| `InventoryMovement` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `SI` | `TenantContext` + composite `(workspaceId, id)` FK |
| `InventoryReservation`, `InventoryShortage` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `SIUD` | `TenantContext` + composite `(workspaceId, id)` FKs |
| `MarketplaceAccount`, `MarketplaceCredential`, `MarketplaceSyncJob`, `WebhookEvent` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `SIUD` | `TenantContext` + composite `(workspaceId, id)` FK + `CredentialVault` AAD |
| `Order`, `OrderItem`, `Shipment`, `ShipmentItem`, `ShipmentDispatchItem`, `AmazonEasyShipSchedule`, `AmazonEasyShipDocument` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `SIUD` | `TenantContext` + composite `(workspaceId, id)` FKs |
| `Warehouse`, `Product`, `ProductVariant`, `MarketplaceListing` | Enabled (`20261212120000`) | `oms_web_runtime_all`, `oms_worker_runtime_all` | `oms_web_runtime`, `oms_worker_runtime`, `postgres` | Web: `SIUD`; Worker: `S` | `TenantContext` + composite `(workspaceId, id)` FKs |
| `ProductCostHistory` | Enabled (`20261212120000`) | `oms_web_runtime_all` | `oms_web_runtime`, `postgres` | Web: `SIUD`; Worker: **None** | `TenantContext` + composite `(workspaceId, id)` FK |
| `ReturnRequest`, `ReturnItem`, `ReturnShipment`, `ReturnShipmentItem`, `ReturnInspection`, `ReturnInspectionMovement`, `ReturnInspectionDispatchAllocation`, `QCEvidence`, `RefundTransaction`, `RefundItem` | Enabled (`20261212120000`) | `oms_web_runtime_all` | `oms_web_runtime`, `postgres` | Web: `SIUD`; Worker: **None** | `TenantContext` + composite `(workspaceId, id)` FKs |
| `SettlementImportProfile`, `SettlementImportBatch`, `SettlementBatch`, `FinancialTransaction`, `BankPayout`, `BankReconciliationMatch`, `ReconciliationDiscrepancy` | Enabled (`20261212120000`) | `oms_web_runtime_all` | `oms_web_runtime`, `postgres` | Web: `SIUD`; Worker: **None** | `TenantContext` + composite `(workspaceId, id)` FKs |
| `SecurityIncident` | Enabled (`20261212150000`) | `oms_web_runtime_all` | `oms_web_runtime`, `postgres` | Web: `SIUD`; Worker: **None** | `PlatformAdminContext` |
| `_prisma_migrations` | Enabled (`20261212120000`) | None (migrations only) | `postgres` (`DIRECT_URL`) | Owner only | Migration-only system table |

*(Legend: `S` = SELECT, `I` = INSERT, `U` = UPDATE, `D` = DELETE. `anon`, `authenticated`, and `PUBLIC` have **zero** grants on all 43 tables. `USING (true)` provides role-level isolation only; workspace isolation is enforced via ADR-007 `TenantContext` + composite FKs.)*

---

## 4. Rollback Procedure
- Revert `DATABASE_URL` in Vercel and worker environment variables back to the `postgres` pooler string. No schema rollback is required.
