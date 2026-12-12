# SelloOMS — Network and Endpoint Security

## 1. Control Classification
- **Application Controls (Implemented & Tested Locally):**
  - HTTP Security Headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy`, `COOP`, baseline `CSP`, and HTTPS-only `Strict-Transport-Security`) configured globally in `apps/web/next.config.ts` (`getAppSecurityHeaders()` / `packages/shared/src/security.ts`).
  - Route/session/inactivity enforcement in `apps/web/src/proxy.ts` and `CRON_SECRET` timing-safe authentication on `/api/cron/*`.
  - PostgreSQL-backed `AuthRateLimit` throttling (`packages/database/src/rate-limit.ts`) with explicit `TRUSTED_PROXY_STRATEGY` (not an IDS/IPS).
  - `AuditLog` secret redaction (`packages/database/src/audit.ts`, `audit-strict.ts`) — passive audit trail, not an IDS/IPS.
  - Public `robots.ts` disallowing crawler indexing of SaaS routes.
- **Database Role & RLS Controls (Prepared Locally — Migrations Unapplied):**
  - `20261212120000_enable_rls_public_tables` and `20261212150000_batch4_rls_and_runtime_roles` enable RLS on all **43** `public` tables, revoke `anon`/`authenticated`/`PUBLIC` PostgREST access, and separate `oms_web_runtime` / `oms_worker_runtime` (`NOBYPASSRLS`) per `20_BATCH4_DB_ROLE_RUNBOOK.md`.
- **Provider Controls (Required External Configuration — Not Yet Verified):**
  - **Vercel:** Edge TLS termination, DDoS mitigation, Vercel Firewall / WAF rules, and Log Drain / SIEM alerting (custom WAF & Log Drains require Vercel Pro ~\$20/mo).
  - **Supabase:** Network Restrictions (IP allowlisting) and PITR backups (require Supabase Pro ~\$25/mo); static worker egress IP (~\$5–\$10/mo VPS) if IP-restricting worker traffic.
- **Endpoint Protection & Segmentation:**
  - **Developer Windows Endpoint (Required External Evidence):** Microsoft Defender Antivirus (real-time protection), Windows Defender Firewall, BitLocker full-disk encryption, automatic OS updates, and screen-lock timeout.
  - **Network Segmentation:** Public marketing website (`sellooms-marketing`) is separated into an independent repository/deployment with zero DB/Supabase dependencies; `apps/worker` binds `/healthz` strictly to `127.0.0.1` and uses `@oms/database/worker-internal` (`OMS_WORKER_RUNTIME=1`).
