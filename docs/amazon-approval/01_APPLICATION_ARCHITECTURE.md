# SelloOMS — Application Architecture (Amazon SP-API Review)

**Operator:** Independent sole developer (India).  
**Status:** Local development & verification complete; production hosting not yet deployed.

## 1. System Separation
- **Public Marketing Website (`sellooms-marketing`):** Standalone Next.js repository (`sellooms.com`). Zero database, Supabase, or OMS dependencies.
- **SelloOMS SaaS Application (`oms`):** Multi-tenant Next.js 16.4.6 App Router application (`app.sellooms.com`), backed by PostgreSQL (Supabase), Prisma ORM, and a background worker (`apps/worker`).

## 2. Implemented Local Components
- **Web Application (`apps/web`):** Server-rendered dashboard, auth (`/login`, `/register`, `/auth/callback`), and `/api/integrations/amazon/callback` (`apps/web/src/app/api/integrations/amazon/callback/route.ts`).
- **Database & Services (`packages/database`):** Workspace-scoped services, `TenantContext` enforcement, `AuditLog` with secret redaction, and `CredentialVault` (`packages/database/src/security/credential-vault.ts`).
- **Background Worker (`apps/worker`):** Polls `MarketplaceSyncJob` (`AMAZON_ORDERS_SYNC`) and executes `syncAmazonOrdersForAccount` (`packages/database/src/services/amazon-orders.service.ts`).

## 3. Proposed Production Hosting Architecture (Not Yet Deployed)
- **Web:** Vercel (`app.sellooms.com`) with HTTPS/TLS termination.
- **Database & Storage:** Production Supabase PostgreSQL (pooled) + private Storage buckets.
- **Worker:** Persistent Node.js worker host + authenticated cron trigger (`/api/cron/trigger-sync-worker`).

```mermaid
flowchart LR
  Seller["Indian Amazon Seller (Browser)"] -->|HTTPS| Web["SelloOMS Web (Next.js / Vercel - Proposed)"]
  Web -->|Auth| SupaAuth["Supabase Auth"]
  Web -->|TenantContext + Prisma| DB["PostgreSQL (Supabase)"]
  Web -->|Encrypt/Decrypt| Vault["Credential Vault (AES-256-GCM)"]
  Worker["Background Worker (apps/worker)"] -->|Poll Jobs| DB
  Worker -->|LWA + Non-PII Orders v2026-01-01| SPAPI["Amazon SP-API EU (A21TJRUUN4KGV)"]
```
