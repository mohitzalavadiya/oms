# SelloOMS — Data Inventory and Classification (Amazon SP-API Scope)

| Data Category | Fields Retrieved / Stored | PII? | Storage Location | Purpose | Access Control | Retention / Deletion | Implementation Status |
|---|---|---|---|---|---|---|---|
| Amazon Seller Credentials | LWA `refresh_token` | No (Secret) | `MarketplaceCredential` (AES-256-GCM) | Obtain LWA access tokens for sync | Server-only `CredentialVault` | Deleted/revoked on disconnect (see Doc 06) | Implemented locally |
| Seller Account Identifiers | `selling_partner_id`, `marketplaceId` (`A21TJRUUN4KGV`) | No | `MarketplaceAccount` | Bind Amazon seller to `workspaceId` | `TenantContext` | Retained while account connected | Implemented locally |
| Order Identifiers | `amazonOrderId`, `orderItemId`, `SKU`, `ASIN` | No | `Order`, `OrderItem` | Order tracking & inventory allocation | `TenantContext` | Retained in workspace | Implemented locally |
| Order / Item / Proceeds Data | Status, timestamps, quantities, proceeds/amounts, payment method | No | `Order`, `OrderItem` | OMS fulfilment & reporting | `TenantContext` | Retained in workspace | Implemented locally |
| Buyer / Recipient PII | Name, address, phone, email | Yes | **Not retrieved or stored** | Excluded per `D3.7-2` | N/A | N/A | Intentionally excluded |
| Future Easy Ship Labels & Invoices | Label/invoice PDFs (contain buyer name/address) | **Yes** | Planned: in-memory stream or short-TTL private encrypted Storage | Seller label printing | Planned: `TenantContext` | Planned: short TTL + auto-delete | **Not implemented** |
