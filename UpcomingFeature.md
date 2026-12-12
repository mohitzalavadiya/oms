OMS product roadmap
1. Phase 3.1 — Research and domain specification
   Accepted / Frozen
   Product scope, data model, domain rules, architecture, security and marketplace strategy.
2. Phase 3.2 — Backend domain foundation
   Accepted / Frozen
   Database, inventory, orders, shipments, delivery events, sync-job and webhook foundations.
3. Phase 3.3 — Connection and credential security
   Next — planning needed
   Credential vault, secure sync runner, cron/webhook ingress, integrations backend and UI.
4. Phase 3.4 — Flipkart adapter and core operational workflows
   Future
   Actual marketplace connection and the associated end-to-end operational workflows.
5. Phase 3.5 — Returns and RTO
   Future
   Return lifecycle, inspection, inventory disposition and related workflows.
6. Phase 3.6 — Settlements and reconciliation
   Future
   Marketplace settlements, financial reconciliation and related records.
7. Phase 3.7 — Amazon SP-API, reporting and scaling
   Future
   Amazon integration, reporting and scaling work.




   Pre-3.3 — Security and application hardening
P0 · First priority
Fix authentication boundaries, redirects, settings data integrity, password changes, rate-limit drift, security headers, accessibility and framework security updates.

Outcome: A safe, trustworthy application shell.



Phase 3.3 — Connection and credential security foundation
P0 · Second priority
- AES-256-GCM credential vault and key rotation.
- Secure marketplace account lifecycle.
- Cross-tenant fenced sync runner.
- Secured cron and verified webhook ingress.
- Integrations pages connected to real data.
- Safe sync history and error visibility.
Outcome: The application can securely manage marketplace connections and execute supported background jobs.



Phase 3.4 — Core OMS operations and marketplace MVP
P0 · Third priority
- Flipkart Seller API v3.
- Meesho CSV/XLSX import.
- Product and SKU management.
- Inventory and stock adjustments.
- Order management and processing.
- Packing, shipments and dispatch.
- Delivery and RTO tracking.
- Dashboard with real business data.
- Operational admin screens.
- Full seller browser E2E tests.
Outcome: A real Indian seller can use the OMS for daily operations.



Phase 3.5 — Customer returns and reverse inventory
P2
Returns, QC inspection, damaged/restocked inventory, refunds and reverse movement tracking.



Phase 3.6 — Settlements and financial reconciliation
P2
Marketplace settlement imports, commissions, shipping fees, GST deductions, bank payout matching and reconciliation.



Phase 3.7 — Amazon, analytics and SaaS maturity
P3
Amazon SP-API, advanced analytics, profitability, notifications, subscription/billing management, observability and scaling.




OMS roadmap
1. Phase 3.7 — Amazon integration completion
   Currently working toward Batch 4
   - Complete Batch 4.
   - Independent audit.
   - Fix any acceptance-blocking findings.
   - Product Owner acceptance and freeze.
   - Complete external Amazon onboarding when available.
   - Verify real seller order synchronization.
2. Phase 3.8 — Flipkart integration
   Proposed — external prerequisites
   - Verify official API contracts.
   - Obtain partner and sandbox access.
   - Implement authentication and seller connection.
   - Build order synchronization.
   - Verify live payloads and error handling.
   - Add integration UI and operational diagnostics.
3. Phase 3.9 — Meesho integration expansion
   Proposed — API dependent
   - Verify official Supplier API availability.
   - Preserve CSV/XLSX import as a supported fallback.
   - Implement API authentication if authorized.
   - Implement incremental order synchronization.
   - Reconcile imported/API orders without duplication.
4. Phase 4.0 — Production Readiness & Reliability
   Proposed
   - Security and tenant-isolation audit.
   - Multi-instance worker and queue assessment.
   - Shared replay protection for finance imports.
   - Monitoring and alerting.
   - Backup/recovery validation.
   - Deployment and rollback readiness.
   - Full regression and browser E2E.
5. Phase 4.1 — Seller Experience & Onboarding
   Proposed
   - Seller onboarding.
   - Marketplace setup guidance.
   - Product and order import experience.
   - Operational dashboards.
   - Better exception and recovery workflows.
   - Pilot feedback and usability improvements.
6. Phase 4.2 — Scale & Advanced Operations
   Future proposal
   - Evidence-based queue scaling.
   - Advanced operational analytics.
   - Improved reporting and exports.
   - Additional marketplace capabilities.
   - Further automation based on real seller needs.







   Registration process
1. Create a Solution Provider Portal account
   
   Use the appropriate Amazon developer identity.
2. Register the developer profile
   
   Explain what OMS does, its users, data processing, intended operations and security controls.
3. Request the required API roles
   
   Amazon evaluates the requested roles. Restricted roles receive additional scrutiny.
4. Register a sandbox application
   
   Configure the application credentials and permitted API operations.
5. Test the authorization and API workflows
   
   Verify the application using Amazon's supported sandbox.
6. Register a production application
   
   Configure production application details and redirect URLs.
7. Complete production verification
   
   Test against authorized production seller accounts and validate the requested capabilities.
8. Complete public Appstore requirements
   
   Prepare the listing and satisfy the applicable Amazon review and publication requirements.
This sequence follows Amazon's official onboarding guide. 
developer-docs.amazon+1


Official starting point: Amazon SP-API Onboarding Overview.





1. Phase A — Technical and infrastructure audit
   
   Inspect the actual SelloOMS repository, production configuration, Supabase, Vercel, developer accounts and endpoint environment. Identify which controls exist and which are missing.
2. Phase B — Network security remediation
   
   Implement or enable firewall, IDS/IPS, anti-malware and network segmentation controls. Obtain provider evidence.
3. Phase C — Organizational security policies
   
   Create the incident response, 24-hour notification, password and MFA policies. Assign responsibilities accurately.
4. Phase D — Authentication and application hardening
   
   Implement missing authentication protections and validate existing credential management, tenant isolation and access controls.
5. Phase E — Security testing and evidence
   
   Run acceptance tests, conduct a tabletop exercise, record results and prepare the evidence package.
6. Phase F — Amazon resubmission
   
   Review all Developer Profile answers, update the profile and submit a new case only after the security readiness gate passes.