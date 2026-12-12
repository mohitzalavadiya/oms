# SelloOMS — Amazon Information Handling Standard

- **Orders API (`v2026-01-01`):** Retrieves non-PII order, item, and proceeds data only (`D3.7-2`). Buyer/recipient names, addresses, phones, and emails are excluded.
- **Easy Ship (`v2022-03-23`) & Feeds (`v2021-06-30` `POST_EASYSHIP_DOCUMENTS`):** Shipping label PDFs containing recipient shipping details are streamed in-memory to the authenticated workspace seller (`Cache-Control: no-store`, `apps/web/src/app/api/integrations/amazon/easy-ship/documents/route.ts`) and never persisted in database columns or public storage.
- **Credentials:** LWA refresh tokens are encrypted at rest with AES-256-GCM + AAD (`CredentialVault`) and never logged or sent to browsers.
