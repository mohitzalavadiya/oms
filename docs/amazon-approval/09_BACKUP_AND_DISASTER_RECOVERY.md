# SelloOMS — Backup and Disaster Recovery

**Status:** Proposed production approach; **no production backups or restore tests have been executed**.

- **Local Development:** Development Supabase instance only; no production customer data.
- **Proposed Production Supabase:** Managed daily automated PostgreSQL backups + point-in-time recovery (PITR) where enabled.
- **Private Storage Buckets:** Bucket versioning/lifecycle policies for any future private document storage.
- **Encryption Key Recovery:** `CREDENTIAL_ENCRYPTION_KEYS` must be backed up in an offline/secure password manager or KMS; losing keys renders `MarketplaceCredential` rows unrecoverable.
- **Worker Recovery:** Stateless `apps/worker` restarts safely using `MarketplaceSyncJob` leases and `lastSyncedAt` watermarks.
