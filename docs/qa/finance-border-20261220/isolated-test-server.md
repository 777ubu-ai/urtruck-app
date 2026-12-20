# Isolated TEST server — 2026-12-20
Authorization: owner approved isolated TEST on existing host, no production service/data changes. No legacy QA2 use. Candidate source a2cf17a4314a5c070dc3b2fa705117312bc6a761; tracked archive at 35a0888f9b0ff3d1a774c7eb1014594200de02da (docs-only difference).
 
## Deployment
- Source and separate copied package dependencies: /opt/urtruck-test-20261220; archive backend only, no production environment or database.
- Transient systemd unit urtruck-test-20261220, DynamicUser, ProtectHome=yes, ProtectSystem=strict, PrivateNetwork=yes (distinct network namespace), PrivateTmp, NoNewPrivileges, StateDirectoryMode=0700, separate /var/lib/urtruck-test-20261220/security.db and storage.
- Internal Unix socket /run/urtruck-test-20261220/api.sock; not reachable from internet. MemoryMax=768M, CPUQuota=50%; observed about 91 MB memory.
- Generic scheduler, live CGR, external feed/import, Telegram and Sentry off. No production credentials. Fresh seeded checkpoint catalogue: 17. No live border or feed data acceptance.
- /api/version 200, /health 200, /api/v1/borders/catalog 200, unauthorized finance contexts 401.
- Real HTTP through Unix socket: synthetic email OTP (mock, private), real session tokens, two test-role fixtures, private trip USD 100.00; incoming USD 30.25; duplicate idempotent, changed replay 409; expense USD 12.30 with valid PNG receipt; owner reads receipt; other account 404 and empty journal. Summary remaining USD 69.75, cash USD 17.95.
- First receipt probe rejected invalid PNG (422); confirmed valid PNG passed.
- Production nginx, factory and Telegram feed services remained active; public prod /api/version 200. No production config or data modified. Existing pro-test domain has valid TLS but currently targets the same inactive port as QA2 (502). Not modified.
 
## Open gate
Public TEST HTTPS exposure must be authenticated and fail closed; do not expose mock OTP for arbitrary addresses or share the QA2 upstream. Need dedicated HTTPS ingress, restricted test sign-in, independently verify accessible test API and explicit build flavor, then test signed candidate on device and upload only to TestFlight. No claim of store upload. Build 139 preserved.
 
## Rollback
Stop only the transient test unit: sudo systemctl stop urtruck-test-20261220. Keep source and separate state directory intact; no production service restart, no data deletion. Unit is transient and must be deliberately reconstructed after host reboot.
