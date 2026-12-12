# SelloOMS — Access Control and Tenant Isolation

## 1. Implemented Controls
- **Server-Derived `TenantContext`:** Authenticated via `@oms/database/server-auth` (`authenticateSessionTenantContext`); client-supplied `workspaceId` values are never trusted.
- **Workspace-Scoped Services:** All order, inventory, return, finance, and Amazon integration queries filter by `workspaceId`.
- **Composite Foreign Keys:** Database schema enforces `(workspaceId, ...)` composite FKs across tenant-owned tables.
- **Role Boundaries:** Business Owner access is restricted to their own workspace; Platform Admin (`workspaceId = null`) cannot access tenant operational data.
- **Session & Auth:** Supabase SSR authentication, host-only inactivity cookie (`oms_last_activity`), and security headers in `apps/web/src/proxy.ts`.
- **Automated Tests:** Verified by `packages/shared/tests/unit/pre-3-3-hardening.test.mjs` and `packages/shared/tests/unit/phase3-7-batch1-amazon-oauth.test.mjs`.

## 2. Limitations
- No formal independent third-party penetration test has been conducted.
