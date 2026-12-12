# SelloOMS — Incident Response Plan (Solo Operator)

**Status:** Documented procedure; **not yet operationally tested** (no production environment exists).

## 1. Identification & Severity
- **SEV-1 (Critical):** Suspected LWA credential/key compromise, cross-tenant data exposure, or unauthorized Amazon Information access.
- **SEV-2 (High):** Repeated auth failures, worker/API outage, or anomalous sync activity.

## 2. Containment & Remediation
1. **Revoke & Rotate:** Immediately revoke affected `MarketplaceCredential` rows, rotate `CREDENTIAL_ENCRYPTION_KEYS` / `AMAZON_OAUTH_STATE_SECRET` / `CRON_SECRET`, and pause `apps/worker`.
2. **Preserve Evidence:** Capture `AuditLog` entries, server logs, and affected `workspaceId` / `selling_partner_id` scope.
3. **Notification:** Evaluate Amazon's 24-hour security incident notification obligation once production SP-API access is active (not yet operationally tested).
4. **Post-Incident Review:** Document root cause and deploy fix before re-enabling worker sync.
