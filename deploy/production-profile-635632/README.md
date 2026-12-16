# Production profile candidate — experimental, not approved

Preflight: branch 001-nachalo/fix-release, base 635632cf1b58148cfb0bef902fb93b65e0656fe9; installed Huawei 1.0.18 (219400607), API urtruck.kz. The deployed backend has mixed provenance; its single commit SHA is unknown. Baseline file identities and exact candidate identities are in manifest.json. No deployment is authorised by this package.

Scope: six profile/registration files, plus narrowly scoped patches for marketplace notifications, owner translations, filtered feed counts and push preference persistence. Apply the patches only against the exact production baseline. Do not replace production marketplace.py with the full branch file. Preserve the rest of the production service, its configuration, customer files, external data and database.

Patch is conditional on the exact baseline SHA-256 for each file. Recalculate every input and output hash and compare with manifest.json. Any mismatch stops preparation and requires investigation. Profile schema migration is additive and must preserve user_role_profiles on code rollback. Marketplace patch adds cargo_photo_upload_receipts; preserve it on rollback. This is a candidate definition, not an automated deployment procedure.

The notification translation patch adds the owner confirmation in RU, KK, ZH and EN. The marketplace guard returns 503 and rolls back if a required template is missing.

The marketplace patch also persists the bidder and owner notifications and outbox events in the same transaction. Repeated acceptance must not create duplicate notifications. Validate both recipients and deny unrelated users in the isolated API scenario.

Earlier evidence on isolated synthetic data: 121 related tests passed, including 27 file-reference checks and a two-role deal journey. The complete copied main.py service was run old → seven-file candidate → old, with external workers disabled; the existing synthetic session, vehicle and document reference survived; profile creation was idempotent and both switches passed; the newly created profile remained in the same database after code rollback. The old service exposes the original driver role. Full service checks of real documents/deals, actual production settings and a physical old client remain outstanding. The test service did not connect to production.

Rollback plan is provisional: stop promotion, restore the previously backed-up exact code files and restart the previous service without replacing the current database, added tables, config or storage; verify health, existing session, original account role, personal data and document access. If this fails, stop and investigate; never overwrite the current DB with an older snapshot without an independently approved data-recovery plan. Create and verify a fresh SQLite-consistent backup and code archive immediately before any separately approved deployment. Production deployment requires a separate owner approval after all required tests.

The current 13-file manifest adds the filtered count contract and push preference routes and schema. The API test covers two role cycles, list/count agreement, empty results, preference persistence and recipient isolation. Physical device acceptance and real push delivery remain separate gates. The optional preference categories require an end-to-end delivery-policy check before release.

The border context uses the authenticated session role. Driver vehicles, trips and deals are scoped to the active role; the original account role is preserved. The border-context-session patch requires the exact baseline in the manifest.
