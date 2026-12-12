# SelloOMS — Amazon Approval Gap Register

| Requirement | Existing Evidence | Status | Remaining Action | Responsible Party |
|---|---|---|---|---|
| Public Developer Onboarding | SPP identity verification complete | Partially implemented | Complete SPP profile matching `sellooms.com` | Developer / Amazon |
| API Role Approval (Orders + Easy Ship) | Orders `v2026-01-01` local; Easy Ship `v2022-03-23` planned | Missing / Amazon-dependent | Implement Easy Ship & submit role request | Developer / Amazon |
| Restricted Role Security Assessment | `docs/amazon-approval/*`, `credential-vault.ts` | Partially implemented | Finalize policies & submit assessment | Developer / Amazon |
| Production OAuth | `/api/integrations/amazon/callback` local | Production-dependent | Deploy `app.sellooms.com` & register URIs | Developer |
| Public HTTPS Website | `sellooms-marketing` standalone repo | Production-dependent | Purchase `sellooms.com`, deploy, publish Privacy/Contact | Developer |
| Production Application & Worker | `oms` + `apps/worker` local | Production-dependent | Deploy to Vercel, prod Supabase, worker host | Developer |
| Easy Ship Implementation | `PHASE_3_7_MASTER_SPEC.md` | Missing | Implement `v2022-03-23` + `POST_EASYSHIP_DOCUMENTS` | Developer |
| PII / Document Controls | Non-PII Orders enforced (`D3.7-2`) | Partially implemented | Add transient/TTL controls for Easy Ship PDFs | Developer |
| Appstore Listing | None | Amazon-dependent | Prepare screenshots & submit after prod approval | Developer / Amazon |
