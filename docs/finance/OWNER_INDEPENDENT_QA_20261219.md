# Independent finance V2 acceptance, 2026-12-19
Base: 725f50ef5e33a8f70c30be32a39a70ca9e40a195. Working tree: feat/finance-workspace-v2-pr-20261219; uncommitted changes, not a released candidate.
Scope: finance only. No production connection or data, no store upload.

Initial independent acceptance exposed three failures: direct fuel expense not reflected in cash result (3000 instead of 1500 USD), incoming/outgoing obligations on same context conflicted (409), and actual overpayment was rejected (422). Added backend/tests/test_finance_v2_acceptance.py; corrected backend independently using an additive payable table, cash flow including paid expenses, separate overpaid amount, currency consistency, and adjusted the test that previously expected rejection of overpay. Updated UI title/overpayment labels for nine languages, rate direction defaults and direction selector, and verified the pre-existing rate/role-switch test against the obligation API. All changes remain local, separate from existing production.

Checks on working changes:
- Backend via isolated fixture and existing Python venv: 17 passed (14 existing plus 3 new).
- Frontend targeted harness: 7 passed, role/locale combinations checked by harness.
- git diff --check: PASS.
- These are code-level checks only; no claim of device, screenshot, deployment, CI, or full functionality acceptance.
- Node modules are a local symlink to same-lock preview dependencies. Never commit this symlink.

Outstanding gates include real unified diary, per-context cash/margin correctness, independent income without a pre-existing obligation, two-way obligation UI, payment receipt attachment, separate personal financial trips and machines, calendar and role-mode UX verification, pagination/latency 100/1000/10000, full web/iOS/Android device acceptance and broader regression. Confirm each with explicit tests, do not infer PASS.

Additional measured local fixture validation: 100, 1000, 10000 synthetic expense records; summary count and cash exact, first and second page distinct (50 records each at the first page); summary / first-page wall times 2.5/3.7 ms, 9.7/10.1 ms, 84.2/94.5 ms respectively. Single local TestClient measurement, not production network latency. Current legacy expense route still loads owned rows in server memory before slicing, so bounded query pagination remains outstanding.
Local web export completed exit 0; QA flavor, local address http://127.0.0.1:18881, no store upload, no production endpoint, no release binary. This was an uncommitted build, not exact final SHA.

Additional work by project lead session: the files backend/tests/test_finance_v2_acceptance.py, tests/e2e/finance-v2-owner.spec.js, this note and node_modules symlink are intentional concurrent independent QA artifacts; preserve code/tests and do not commit the symlink. The lead also edited the finance backend/copy/screen/test for the three red acceptance cases. Do not revert these accepted changes. Existing backend legacy regression 46 passed and existing frontend 15 passed. Chromium fixture Web E2E: 1 passed (synthetic local 390x844, external requests blocked). The test opening the main, direct expense form with context, payments and reports produced 4 PNGs under /private/tmp/urtruck-finance-v2-owner-web-evidence-final; build was the earlier dirty-tree snapshot, so redo only after candidate changes. These results do not confirm full V2 or native apps.
