# SelloOMS — Amazon SP-API Data Flow

## 1. Implemented OAuth & Non-PII Orders Flow
1. **Initiation:** Authenticated Business Owner triggers Amazon connection; `initiateAmazonOAuth` (`packages/database/src/services/amazon-oauth.service.ts`) mints an HMAC-signed state bound to `(actorId, workspaceId, marketplaceAccountId, nonce)`.
2. **Authorization:** Seller authorizes SelloOMS on Amazon Seller Central.
3. **Callback:** Amazon redirects to `/api/integrations/amazon/callback` (`apps/web/src/app/api/integrations/amazon/callback/route.ts`).
4. **Validation & Exchange:** `completeAmazonOAuthCallback` verifies session `TenantContext`, state signature, and one-time nonce in `AuditLog`, then exchanges `spapi_oauth_code` for an LWA refresh token.
5. **Encryption:** Refresh token is encrypted via `CredentialVault` (`AES-256-GCM`) and stored in `MarketplaceCredential`.
6. **Worker Sync:** `apps/worker` decrypts the refresh token in memory, calls `fetchAmazonLwaAccessToken`, and invokes `searchAmazonOrdersV2026` (`v2026-01-01`, `A21TJRUUN4KGV`, non-PII only) in `packages/database/src/services/amazon-orders.service.ts`.
7. **Storage & Display:** `mapAmazonOrderV2026ToOmsInput` persists non-PII order/item/proceeds data scoped to `workspaceId` for display in `/orders` and `/reports/amazon`.

## 2. Planned Future Flow — Amazon Easy Ship India (Not Implemented)
- **Planned:** `listHandoverSlots` → `createScheduledPackage` (`v2022-03-23`) → `POST_EASYSHIP_DOCUMENTS` via Feeds API (`v2021-06-30`) for label/invoice PDFs.

```mermaid
sequenceDiagram
  participant Seller
  participant Web as SelloOMS Web
  participant DB as PostgreSQL + Vault
  participant Worker as apps/worker
  participant Amazon as Amazon SP-API (EU)

  Seller->>Web: Click Connect Amazon
  Web->>Amazon: Redirect with HMAC-signed state
  Amazon-->>Web: Callback (code, state, selling_partner_id)
  Web->>DB: Verify nonce + exchange code + encrypt refresh token
  Worker->>DB: Read & decrypt refresh token
  Worker->>Amazon: LWA token + searchOrders (v2026-01-01, non-PII)
  Amazon-->>Worker: Non-PII order & item data
  Worker->>DB: Upsert Order / OrderItem (workspaceId)
```
