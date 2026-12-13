# Consignment CS-17 synthetic store-credit evidence (not shippable)

## Production blocker
Native Consignment checkout and stock records have no tenant-scoped retail buyer identity or proof that the buyer owns an original checkout receipt. A consignor is a supplier/payable party, not a buyer. Directory contacts, TradeFlow customer profiles and Pet households are not a substitute. Do not attach buyer credit to one of those identities or an anonymous external tender reference.

## Covered in this fixture
- The signed test harness explicitly enables one disposable tenant and a tiny allowlist of synthetic buyer aliases. The fixture registrar validates the captured loopback disposable PostgreSQL pool before registering anything. Its optional route is under `/__fixture` and is never registered by the production application, module, catalog or frontend.
- A manager records a fake, already-observed paper amount with integer cents, synthetic source reference and fixed synthetic reason. A full void must bind to the exact original observation and buyer. Exact actor/reference retries reuse the first record and a second void with any reference is denied. Original observations remain immutable.
- The computed number is **observed synthetic balance**, not an available or redeemable amount. It has no application to tender, refunds, checkout or consignor payables. No payment, provider, instrument, digital voucher, customer registration, free-text PII, actual audit-book export or communications.
- The signed fixture checks normal route absence, unauthenticated/member/foreign denial, allowlisted synthetic IDs, concurrent issue replay, cross-buyer/partial reversal denial, double-use prevention, immutable issuance history, and no native Consignment ledger rows.

## Required before a production design
Define a Consignment-owned buyer identity, least-privilege visibility, tenant/object scope, a truthful source link to the original receipt or other verified outside acceptance, and approved real store-credit policy and liability treatment. Decide separately whether actual redemption, transfers, merging identities, partial usage, expiration and customer statements are permitted. Any future redemption requires atomic consumption and reconciliation tests on an explicitly approved real ledger; this test fixture is not a migration or retrofit for live data.

## Disposable tests
Run the two `consignment-store-credit-*.test.ts` files with the repository's standard Node/TypeScript unit and real loopback PostgreSQL gate. The database-backed suite intentionally does not boot or publish a web module. Never point its test harness at any live workspace.
