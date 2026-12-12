# SelloOMS — Data Retention, Deletion and Seller Disconnect

## 1. Existing Behavior
- **Seller Disconnect:** `MarketplaceAccount` / `MarketplaceCredential` disconnect removes/invalidates the stored encrypted LWA refresh token in the workspace.
- **Order & Audit Data:** Synchronized `Order`, `OrderItem`, and `AuditLog` records are retained in the workspace database; no automated time-based purge job is implemented.
- **Backups:** Local development database has no automated production backup retention policy.

## 2. Missing Controls & Planned Easy Ship Requirements
- **Approved Retention Policy:** Formal retention periods for orders, audit logs, and disconnected accounts require an approved business policy before production launch.
- **Planned Easy Ship Documents:** Future label/invoice PDFs (containing buyer PII) must be streamed in memory or stored in private encrypted Storage with a short TTL and automated deletion.
