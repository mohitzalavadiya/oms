-- SelloOMS Production Supabase RLS Security Remediation (ADR-007 Compliant)
--
-- Why RLS is enabled WITHOUT FORCE ROW LEVEL SECURITY and WITHOUT client policies:
-- 1. All public schema access goes exclusively through server-side Prisma (connecting as
--    table owner `postgres` with `rolbypassrls = true`), using server-derived TenantContext
--    and composite workspace foreign keys.
-- 2. Enabling RLS without client policies blocks all PostgREST (`anon` / `authenticated`)
--    access by default while keeping PgBouncer transaction-pooled Prisma queries functional.
-- 3. `FORCE ROW LEVEL SECURITY` is intentionally omitted so `postgres` (Prisma runtime
--    and migrations) is never locked out.

DO $$
DECLARE
  tbl TEXT;
  target_tables TEXT[] := ARRAY[
    'AuditLog',
    'AuthRateLimit',
    'BankPayout',
    'BankReconciliationMatch',
    'FinancialTransaction',
    'InventoryBalance',
    'InventoryMovement',
    'InventoryReservation',
    'InventoryShortage',
    'MarketplaceAccount',
    'MarketplaceCredential',
    'MarketplaceListing',
    'MarketplaceSyncJob',
    'Order',
    'OrderItem',
    'Product',
    'ProductCostHistory',
    'ProductVariant',
    'QCEvidence',
    'ReconciliationDiscrepancy',
    'RefundItem',
    'RefundTransaction',
    'ReturnInspection',
    'ReturnInspectionDispatchAllocation',
    'ReturnInspectionMovement',
    'ReturnItem',
    'ReturnRequest',
    'ReturnShipment',
    'ReturnShipmentItem',
    'SettlementBatch',
    'SettlementImportBatch',
    'SettlementImportProfile',
    'Shipment',
    'ShipmentDispatchItem',
    'ShipmentItem',
    'User',
    'Warehouse',
    'WebhookEvent',
    'Workspace',
    'AmazonEasyShipSchedule',
    'AmazonEasyShipDocument',
    '_prisma_migrations'
  ];
BEGIN
  FOREACH tbl IN ARRAY target_tables LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = tbl
        AND table_type = 'BASE TABLE'
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    END IF;
  END LOOP;
END
$$;

-- Revoke PostgREST API-role and PUBLIC privileges on existing public tables and sequences
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated, PUBLIC;

-- Ensure future tables and sequences created by postgres do not grant anon/authenticated/PUBLIC access
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, PUBLIC;
