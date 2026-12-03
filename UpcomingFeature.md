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