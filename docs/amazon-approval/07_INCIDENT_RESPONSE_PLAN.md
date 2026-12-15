# SelloOMS — Incident Response Plan (Solo Operator)

**Status:** Policy documented & durable `SecurityIncident` + Resend HTTPS API delivery (`sendResendEmail`, `dispatchAmazonSecurityNotification`, independent 20-hour reminder, 5-attempt retry/`DEAD_LETTER`, `/api/cron/cleanup-rate-limits`) implemented and unit-tested locally (`20261212140000_security_incident_notifications` unapplied). Live `RESEND_API_KEY`, SPF/DKIM/DMARC DNS verification, and tabletop execution remain pending external setup.

## 1. Roles, Responsibilities & Point of Contact
- **Named Incident Management Point of Contact:** Mohit Zalavadiya, sole developer/operator of SelloOMS (`[OWNER_SECURITY_EMAIL]` — proposed: `mhzalavadiya1504@gmail.com` pending monitoring confirmation, `[OWNER_PHONE]` — pending verified phone number).
- **Decision Authority & Availability:** Sole developer/operator holds full containment, credential revocation, and external notification authority, available 7 days/week for SEV-1 / Amazon Information incidents.

## 2. Severity Classification & Scenarios
- **SEV-1 (Critical):** Suspected LWA credential/`CREDENTIAL_ENCRYPTION_KEYS` compromise, unauthorized database/storage access, cross-tenant data exposure, or Amazon Information leakage.
- **SEV-2 (High):** Repeated authentication/MFA brute-force spikes, worker/API outage, or anomalous sync activity.
- **Covered Scenarios:** (a) Database breach, (b) Unauthorized administrative or tenant access, (c) LWA/Credential Vault compromise, (d) Accidental or malicious data leakage.

## 3. Lifecycle: Detection, Containment, Eradication, Recovery & Chain of Custody
1. **Detection & Triage:** Create `SecurityIncident` record (`createSecurityIncident`), recording `detectedAt` (`Asia/Kolkata`) and automatically triggering operator email alert via Resend.
2. **Containment:** Revoke compromised `MarketplaceCredential` rows (`revokedAt`), rotate `CREDENTIAL_ENCRYPTION_KEYS` (`reencryptCredentialWithActiveKey`), invalidate Supabase sessions (`logoutAllDevicesAction` / `signOut({ scope: "global" })`), and restrict compromised IP/endpoint access.
3. **Eradication & Recovery:** Patch root cause, verify clean `npm audit --omit=dev` & `AuditLog` integrity, restore from clean PITR/backup if needed, and monitor post-recovery.
4. **Evidence Preservation & Chain of Custody:** Export immutable `AuditLog` and `SecurityIncident` records (with Resend `messageId` references) and retain timestamps/hashes without altering historical logs.
5. **Lessons Learned:** Document root cause, timeline, and preventive action items in `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md`.

## 4. 24-Hour Amazon Notification Procedure (`security@amazon.com`)
1. `calculateAmazonNotificationDeadline(detectedAt)` sets `amazonNotifyDeadlineAt = detectedAt + 24 hours`.
2. `runScheduledAmazonIncidentEscalationCheck` (invoked by `/api/cron/cleanup-rate-limits`) sends an **independent** urgent 20-hour reminder (`deadline - 4 hours`) if `amazonNotifiedAt` is still null, with up to 5 durable retries before `DEAD_LETTER` manual fallback.
3. Never wait for complete forensic investigation before notifying **`security@amazon.com`**.
4. Dispatch via `dispatchAmazonSecurityNotification` (or verified manual email during Resend outage) and record `amazonNotifiedAt` + `amazonNotifyEvidenceRef` only after confirmed delivery.

## 5. Six-Month & Post-Change Review Cadence
- **Scheduled Review:** Every **6 months** (baseline `2026-12-12`, tracked in `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md`).
- **Event-Driven Review:** Required after any significant infrastructure, database-role, authentication, or Amazon SP-API scope change, or after any SEV-1/SEV-2 incident.
