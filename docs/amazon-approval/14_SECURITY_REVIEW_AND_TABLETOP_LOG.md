# SelloOMS — Security Review and Tabletop Log

**Note:** No completed historical tabletop exercises or penetration tests are fabricated. This log establishes the required cadence prior to production launch.

| Activity | Required Cadence | Status | Next Action |
|---|---|---|---|
| Incident Response Policy Review | Every 6 months | Scheduled (Initial baseline 2026-12-12) | Conduct & record first 6-month review |
| Solo Incident Response Tabletop (LWA / 24h `security@amazon.com`) | Semi-annual / Annual | Pending execution | Execute walkthrough & record findings |
| Dependency Vulnerability Scan (`npm audit`) | Every 30 days & pre-release | Active locally | Configure GitHub Dependabot & CI checks |
| Independent Penetration Test | Annual (post-production deployment) | Pending production deployment | Schedule after `app.sellooms.in` launch |

---

## Solo Tabletop Exercise Template (Unexecuted — Simulation Only)

- **Exercise ID:** `TT-001`
- **Completion Date:** *(Leave blank until executed)*
- **Participants:** Mohit Zalavadiya (Solo Developer & Operator)
- **Scenario:** Suspected exposure of Amazon LWA refresh token or `CREDENTIAL_ENCRYPTION_KEYS` for an Amazon India (`A21TJRUUN4KGV`) Easy Ship seller.
- **Checklist & Findings:**
  1. **Detection & Assessment:** `[ ]` Simulated `SecurityIncident` creation (`detectedAt`, `Asia/Kolkata`, `involvesAmazonInformation = true`). Findings: *(blank)*
  2. **Containment:** `[ ]` Revoke `MarketplaceCredential.revokedAt`, rotate `CREDENTIAL_ENCRYPTION_KEYS` (`reencryptCredentialWithActiveKey`), `signOut({ scope: "global" })`. Findings: *(blank)*
  3. **Evidence Preservation:** `[ ]` Export `AuditLog` & `SecurityIncident` records without altering historical rows. Findings: *(blank)*
  4. **24-Hour Amazon Notification:** `[ ]` Verify 20h reminder & `security@amazon.com` notification procedure (`dispatchAmazonSecurityNotification` or manual fallback). Findings: *(blank)*
  5. **Recovery & Lessons Learned:** `[ ]` Validate clean state & record corrective actions. Findings: *(blank)*
