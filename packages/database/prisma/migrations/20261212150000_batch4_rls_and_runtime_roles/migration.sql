-- SelloOMS Batch 4: SecurityIncident RLS Closure & Role-Scoped Runtime Policies (ADR-007)
--
-- IMPORTANT ARCHITECTURAL NOTE:
-- 1. Policies below use `TO <role> USING (true) WITH CHECK (true)` which provide
--    ROLE-LEVEL isolation (blocking PostgREST `anon`/`authenticated`/`PUBLIC` and
--    separating `oms_worker_runtime` from finance/payout/QC/incident tables).
-- 2. They do NOT provide workspace-level row isolation in PostgreSQL. Per ADR-007,
--    workspace-level tenant isolation is enforced by server-derived `TenantContext`,
--    mandatory `workspaceId` service scoping, and composite `(workspaceId, id)` FKs,
--    preserving PgBouncer transaction pooling (:6543) with zero `SET LOCAL` dependency.
-- 3. `DIRECT_URL` (`postgres`) remains strictly for Prisma migrations.
-- 4. FAIL-CLOSED: Both `oms_web_runtime` and `oms_worker_runtime` MUST be provisioned
--    before executing this migration; missing roles raise an explicit exception.
-- 5. Prepared locally; DO NOT apply without explicit staging/production authorization.

-- 1. Enable RLS on SecurityIncident (omitted from 20261212120000) and lock down API roles
ALTER TABLE "public"."SecurityIncident" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."SecurityIncident" FROM anon, authenticated, PUBLIC;

-- 2. Fail closed if required runtime roles do not exist, then create role-scoped policies
DO $$
DECLARE
  tbl TEXT;
  web_tables TEXT[] := ARRAY[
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
    'SecurityIncident',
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
    'AmazonEasyShipDocument'
  ];
  worker_tables TEXT[] := ARRAY[
    'AuditLog',
    'AuthRateLimit',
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
    'ProductVariant',
    'Shipment',
    'ShipmentDispatchItem',
    'ShipmentItem',
    'User',
    'Warehouse',
    'WebhookEvent',
    'Workspace',
    'AmazonEasyShipSchedule',
    'AmazonEasyShipDocument'
  ];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'oms_web_runtime') THEN
    RAISE EXCEPTION 'Required runtime role oms_web_runtime does not exist. Provision runtime roles via 20_BATCH4_DB_ROLE_RUNBOOK.md before running migrations.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'oms_worker_runtime') THEN
    RAISE EXCEPTION 'Required runtime role oms_worker_runtime does not exist. Provision runtime roles via 20_BATCH4_DB_ROLE_RUNBOOK.md before running migrations.';
  END IF;

  FOREACH tbl IN ARRAY web_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS oms_web_runtime_all ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY oms_web_runtime_all ON public.%I FOR ALL TO oms_web_runtime USING (true) WITH CHECK (true)',
      tbl
    );
  END LOOP;

  FOREACH tbl IN ARRAY worker_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS oms_worker_runtime_all ON public.%I', tbl);
    EXECUTE format(
      'CREATE POLICY oms_worker_runtime_all ON public.%I FOR ALL TO oms_worker_runtime USING (true) WITH CHECK (true)',
      tbl
    );
  END LOOP;
END $$;
