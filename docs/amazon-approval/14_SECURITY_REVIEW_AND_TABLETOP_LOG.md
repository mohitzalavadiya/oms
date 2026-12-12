# SelloOMS — Security Review and Tabletop Log

**Note:** No completed historical tabletop exercises or penetration tests are fabricated. This log establishes the required cadence prior to production launch.

| Activity | Required Cadence | Status | Next Action |
|---|---|---|---|
| Incident Response Policy Review | Every 6 months | Scheduled (Initial baseline 2026-12-12) | Conduct & record first 6-month review |
| Solo Incident Response Tabletop (LWA / 24h `security@amazon.com`) | Semi-annual / Annual | Pending execution | Execute walkthrough & record findings |
| Dependency Vulnerability Scan (`npm audit`) | Every 30 days & pre-release | Active locally | Configure GitHub Dependabot & CI checks |
| Independent Penetration Test | Annual (post-production deployment) | Pending production deployment | Schedule after `app.sellooms.com` launch |
