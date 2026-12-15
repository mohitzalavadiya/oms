# SelloOMS — Amazon Phase A Readiness Preparation Report

**Date:** 2026-12-14  
**Mode:** Documentation & Checklist Preparation Only (Zero code, DB, env, DNS, or external provider changes)  
**Verdict:** **PHASE A DOCUMENTATION READY — OWNER EXTERNAL ACTIONS PENDING**

---

## 1. Files Inspected & Changed
- **Inspected:** `docs/amazon/AMAZON_READINESS_PHASE_A_B_PREIMPLEMENTATION_REVIEW.md`, `docs/amazon-approval/07_INCIDENT_RESPONSE_PLAN.md`, `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md`, `23_AMAZON_RESUBMISSION_READINESS.md`, `24_AMAZON_DEVELOPER_PROFILE_ANSWERS.md`, `25_AMAZON_RESUBMISSION_COVER_LETTER.md`.
- **Changed:** `07_INCIDENT_RESPONSE_PLAN.md`, `14_SECURITY_REVIEW_AND_TABLETOP_LOG.md`, `23_AMAZON_RESUBMISSION_READINESS.md`, `24_AMAZON_DEVELOPER_PROFILE_ANSWERS.md`, `25_AMAZON_RESUBMISSION_COVER_LETTER.md`.
- **Created:** `docs/amazon/AMAZON_PHASE_A_READINESS_PREPARATION_REPORT.md`.

---

## 2. Placeholder Inventory & Unresolved Owner Inputs
- `[OWNER_FULL_NAME]` → Replaced with **Mohit Zalavadiya** in `07_`, `24_`, `25_`.
- `[OWNER_SECURITY_EMAIL]` → **Retained as placeholder** (proposed: `mhzalavadiya1504@gmail.com`; must be confirmed as actively monitored before replacing).
- `[OWNER_PHONE]` → **Retained as placeholder** (awaiting verified owner phone number).
- `[SUBMISSION_DATE]` → **Retained as placeholder** in `25_AMAZON_RESUBMISSION_COVER_LETTER.md:3`.

---

## 3. Domain Consistency Findings
- Corrected `app.sellooms.com` → **`app.sellooms.in`** in `14_`, `23_`, `24_`, and `25_`. (Historical audit snapshots `01_`, `10_`, `16_` were left untouched.)

---

## 4. Security Claim Classification (`24_` & `25_`)

| Security Claim | Classification | Evidence / Limitation |
|---|---|---|
| 12+ char password + complexity + 365-day expiry (`null` fail-closed) | **Implemented & Supported by Code Evidence** | `constants.ts`, `validation/index.ts`, `tenant-context.ts`; `130000` unapplied. |
| Mandatory TOTP MFA (`aal2`) across SSR & `/api/*` | **Implemented & Supported by Code Evidence** | `tenant-context.ts`, `session.ts`; Supabase Auth Dashboard toggle unverified. |
| `CredentialVault` (`AES-256-GCM` + AAD) | **Implemented & Supported by Code Evidence** | `credential-vault.ts`, `aad.ts`, `key-ring.ts`. |
| RLS on 43 `public` tables & `NOBYPASSRLS` runtime roles | **Documented / Prepared Locally (Unapplied)** | `120000`, `150000`, `20_BATCH4_DB_ROLE_RUNBOOK.md`. |
| Resend 24h `security@amazon.com` & 20h reminder | **Implemented in Code / Not Operationally Verified** | `security-incident.service.ts`; `RESEND_API_KEY` & DNS pending. |
| Windows Defender AV, Firewall & BitLocker | **Documented / Not Externally Verified** | Pending owner workstation screenshots. |
| Vercel WAF/Log Drain, Supabase PITR/Network Restrictions, Restore Drill | **Planned / Pending** | Pending Phase B/C cutover & restore drill. |

---

## 5. Supabase Auth Verification Checklist (Manual — Safe Order)
*(Distinguishes Supabase Dashboard settings from SelloOMS app-level `PASSWORD_REGEX` / `isPasswordExpired()`.)*
1. **Verify Existing Admin First:** Confirm your `PLATFORM_ADMIN` account has an active recovery email/method before enforcing MFA.
2. **Minimum Password Length:** In Supabase Dashboard → **Authentication → Providers → Email**, set minimum password length to **`12`**.
3. **TOTP MFA:** In **Authentication → Multi-Factor Authentication**, enable **TOTP (App Authenticator)**.
4. **Test Without Lockout:** Enroll TOTP on `/settings/account` in an incognito window while keeping your primary session open, then verify `aal2` login succeeds.

---

## 6. Resend DNS & Delivery Checklist (Manual)
1. Add sending domain (`sellooms.in` or subdomain) in **Resend Dashboard → Domains**.
2. **Check existing SPF TXT record** on the domain before adding/merging `include:amazonses.com` (or Resend's exact SPF record shown in your dashboard — never create two `v=spf1` records on the same host).
3. Add the exact **DKIM** (`TXT`) and **DMARC** (`TXT` `_dmarc.sellooms.in`) records provided by Resend Dashboard.
4. Wait for **Verified** status in Resend, then run one controlled-inbox delivery test (never send test emails to `security@amazon.com`).

---

## 7. Endpoint Security Evidence Checklist (Windows Workstation)
Capture dated screenshots showing:
- [ ] **Windows Security → Virus & threat protection:** Microsoft Defender Antivirus active, **Real-time protection: On**, and recent **Security intelligence update** date.
- [ ] **Windows Security → Firewall & network protection:** Domain/Private/Public firewalls **On**.
- [ ] **Windows Settings → Privacy & security → Device encryption / BitLocker:** **On** for OS drive (`C:`).
- [ ] Record evidence capture date: `YYYY-MM-DD`.

---

## 8. Solo Tabletop Exercise Procedure & Blank Template
- Simulation-only walkthrough (`TT-001`) added to `docs/amazon-approval/14_SECURITY_REVIEW_AND_TABLETOP_LOG.md` with **blank** completion date and findings. Do **not** create real incidents, revoke tokens, or email `security@amazon.com` during the simulation.

---

## 9. Remaining Blockers & Manual Owner Actions
1. Confirm monitored security email (`mhzalavadiya1504@gmail.com` or alternative) and verified `[OWNER_PHONE]`.
2. Execute Checklists 5, 6, 7, and 8 above and record evidence dates/screenshots.
3. Wait for Amazon Case `24329919721` approval before Phase B/C DB cutover and Production app registration.

## 10. Final Readiness Verdict
**PHASE A DOCUMENTATION READY — OWNER EXTERNAL ACTIONS PENDING**
