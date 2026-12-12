# SelloOMS — Network Security & Infrastructure Executive Summary

**Audit Date:** 2026-12-12  
**Full Report:** [16_NETWORK_SECURITY_AND_INFRASTRUCTURE_AUDIT.md](./16_NETWORK_SECURITY_AND_INFRASTRUCTURE_AUDIT.md)  
**Compliance Verdict:** **NOT READY** to claim compliance with Amazon SP-API network-security and incident-notification requirements.

---

## Key Posture Summary

SelloOMS implements strong **application-level** security controls (AES-256-GCM + AAD `CredentialVault`, capability-branded `TenantContext`, composite workspace FKs, `AuthRateLimit`, strict `AuditLog` redaction, 12-character password policy/expiry, `aal2` on `requireAuth()`, and non-PII Orders `v2026-01-01`). However, **infrastructure, perimeter, database-role, and operational alerting controls** are either unimplemented or unverified in production.

### Critical & High-Risk Findings

1. **No Verified Edge Firewall / WAF / DDoS (`NOT VERIFIABLE` — Critical):** No `vercel.json`, `.github/workflows/*`, or Vercel Firewall/WAF evidence exists in the repository.
2. **No Network/Host IDS/IPS (`FAIL` — Critical):** `AuthRateLimit` and `AuditLog` only throttle/record locally; there is no managed WAF/IDS alerting, SIEM log drain, or endpoint AV/EDR evidence.
3. **Database Segmentation & RLS Gaps (`FAIL / NOT VERIFIABLE` — Critical):** Supabase IP Network Restrictions are unverified; web and worker share the same `DATABASE_URL` role (`postgres` with `rolbypassrls = true` per migration notes); migration `20261212120000_enable_rls_public_tables` is unapplied and omits the new `SecurityIncident` table.
4. **Incident Notification Sends Zero Alerts (`FAIL` — Critical):** `security-incident.service.ts` and `/api/cron/cleanup-rate-limits` only write `SecurityIncident` and `AuditLog` rows—there is no email or webhook integration to alert the operator or notify `security@amazon.com` within 24 hours.
5. **Server-Wide `aal2` MFA Bypass on Direct APIs (`FAIL` — High):** `authenticateSessionTenantContext` and `authenticateSessionPlatformAdminContext` (used by `/api/*` and `requireWorkspace`) do not verify `aal2`, unlike `requireAuth()`.
6. **Degraded Production Rate Limiting (`PARTIAL` — High):** `TRUSTED_PROXY_STRATEGY` defaults to `"none"`, causing `checkRateLimit()` to skip DB writes (`degradedMode: true`) in production unless explicitly set; 9 of 11 `/api/*` routes have no rate limiting.
7. **Runtime Dependency Vulnerability (`PARTIAL` — High):** `npm audit --omit=dev --json` reports 12 vulnerabilities (6 high, 6 moderate, 0 critical), including `exceljs` -> `unzipper <=0.12.4` (CWE-22 Zip Slip, CVSS 8.1) used at runtime in `packages/shared/src/settlement-import.ts`.
8. **No Production Backups / PITR Evidence (`FAIL` — High):** No production backups or restore drills have been executed.
9. **Worker `SHIPMENT_SYNC` Blocked (`FAIL` — Medium):** `apps/worker/src/dispatcher.ts` omits `SHIPMENT_SYNC` from `isSupported`, releasing Easy Ship sync jobs without execution.

---

## Consolidated Remediation Priority

- **P0 (Before Resubmission / Production):** Configure Vercel Firewall/WAF + log drains; enable Supabase Network Restrictions, daily backups + PITR, and least-privilege DB roles; include `SecurityIncident` in RLS and apply pending migrations; enforce `aal2` inside `authenticateSessionTenantContext` / `authenticateSessionPlatformAdminContext`; wire real email/webhook delivery into `security-incident.service.ts`; fix `SHIPMENT_SYNC` in `dispatcher.ts`; remediate `exceljs` (`unzipper` Zip Slip).
- **P1 (Operational Hardening):** Add `.github/workflows/*` CI security checks (`typecheck`, `lint`, `test`, `npm audit`, secret scan); configure `TRUSTED_PROXY_STRATEGY` in prod and rate-limit `/api/*` endpoints; fix `/api/returns/qc-evidence` 401 handling; add `CREDENTIAL_ENCRYPTION_KEYS` to `.env.example`; run a restore drill and incident tabletop exercise.
