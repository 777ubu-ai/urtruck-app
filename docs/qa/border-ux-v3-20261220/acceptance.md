# Border UX V3 — checkpoint (PARTIAL)
## Completed
- Scoped Border palette, compact tabs, visible selected controls, no change to global navigation.
- Checkpoints: separate 1/100 MRP cards, queue vs daily limits, timestamp; distinguish unchecked/empty/error; calendar and board entry.
- Board: quick all/pending/called filters, exact filtered total, known status colors, preserve unknown source text.
- Vehicles: clearer own vehicle CTA, existing plate/save/booking/watches retained, format ISO booking time without changing raw identity or timezone.
- Calendar: compact known dates and availability, tariff selection, error/retry, official CGR handoff; not yet full seven-column month view.
## Evidence
- npm run lint PASS; targeted frontend 46/46 PASS; expo web export PASS; isolated mobile-viewport Playwright 1/1 PASS (synthetic API; no external calls). Four screenshots in evidence/ contain synthetic entries, not real bookings.
- No changes to backend, database, credentials, native stores, live deployment, finance branch.
## Remaining acceptance (not complete)
- Finish seven-column month design with weekday captions, missing-day versus sold-out distinction, no fabricated slots.
- Refine booking detail, search result and reminders, explicit own vs saved-number UX; validate slot expiry and permission language without changing backend.
- Shipper deals/GPS and both roles, nine locales incl. smallest screen, native iOS and Android, offline, loading, errors, dark theme, accessibility.
- Verify actual candidate via CI and isolated environment; no deployment to QA2 until isolation verified; no production/store release without separate authorization.
- Global web push permission banner is existing browser UI and intentionally not changed by this patch.
Rollback: revert this branch's commit or discard this branch only; no database restoration is required.
