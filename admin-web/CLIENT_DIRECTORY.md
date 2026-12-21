# Client directory

The directory reads driver and client records and excludes guest sessions. Search and pagination use the backend database. Login email and contact email are displayed separately.

The owner, super_admin and support roles may reveal contacts. Other roles with users access see masked phones and email availability. The web app records staff identity and the target in its existing audit log. The backend also records contact access and fails closed if its audit path is unavailable.

Before a test deployment, configure URTRUCK_CONTACT_AUDIT_PATH on the backend to a private writable persistent file and verify permissions, retention and backup. Configure existing admin-web staff storage and audit storage for persistence. Keep backend credentials server-side. Verify the staff permission matrix and test a denied reveal and an audited reveal with test accounts.

No mailing, contact verification or data migration is performed. Existing registration records can contain unverified contact values. Do not treat a login email as marketing consent.
