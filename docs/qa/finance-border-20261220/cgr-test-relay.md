# TEST-only public CGR access

The isolated TestFlight backend retains `PrivateNetwork=yes`. Do not remove network isolation to reach CGR. The dedicated local Unix relay is restricted to the TEST service account (directory 0700, socket 0600), and only forwards TCP to `cgr.qoldau.kz:443`. HTTPX negotiates TLS through the socket and verifies the official HTTPS certificate/hostname. There is no public TCP listener or generic proxy.

Use `CGR_TEST_UNIX_SOCKET=/run/urtruck-test-cgr-20261220/cgr.sock` only when both `ENV=test` and `URTRUCK_ENV=test` with the default official CGR HTTPS URL. Keep a distinct random TEST `CGR_IIN_SALT` and leave the production service/config/database unchanged. The TEST CGR catalogue bootstrap may mark old legacy checkpoint aliases inactive after a complete official directory scan; retain verified TEST snapshots before enabling. Production does not use the relay.

A transient proof from inside the existing TEST network namespace returned HTTP 200 with certificate verification intact. The official directory read on an independent synthetic database returned 51 records/4 pages, Bakhty official code `bahty_pokitu`, 61 calendar rows, and 15 board rows on its first page. These probes are not full native acceptance.
