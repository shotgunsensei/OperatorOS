# V2 new-tenant checkout: isolated owner test release

## Status and scope

The new owner checkout is a complete **test-mode** path, not a public sale. Public v2 checkout remains closed. The test routes are not registered in published production, and no live Stripe credentials, payments, customer data, provider operations or production migrations are required to run the synthetic acceptance. It uses the existing `operatoros-v2` subscription reader and seat gate. The existing legacy/stack and single-tenant sandbox routes are unchanged.

A selected tenant owner starts a server-priced Stripe Checkout subscription under the pinned test account. The application first records one durable private checkout attempt, with a server-generated provider idempotency key. Reloading or a lost response resumes that exact attempt. A different quote/request is refused until an unpaid session has been authoritatively reported expired. New paid tenants only: pre-existing legacy paid/Stripe/stack contracts, prior V2 subscriptions and unresolved attempts are refused, not migrated. Test payment success is not inferred from a browser return. Only a separately signed webhook can grant the test period; the private attempt/receipt and subscription update commit atomically. Current period, failed invoice, cancel-at-period-end, canceled status, and exact charge refund/dispute/early-fraud binding are reconciled; a risk hold requires manual review. Old invoice events cannot grant a different period. No raw event payload, payment details, checkout URL or API key is stored. Test subscription IDs use an explicit hashed test marker which the V2 entitlement reader rejects outside the disposable test environment.

The seat issue/acceptance transaction shares the same tenant seat lock. Pending attempts reserve the selected tier's limit; only a verified paid subscription grants product access. Settlement also checks current membership/active ownership/occupancy. That prevents a post-selection invite from silently exceeding the purchased tier. A rejected or ambiguous provider settlement grants no new entitlement and requires operator review; the test slice never initiates refunds, changes a subscription, buys a number, sends email, activates live billing, or replaces legacy records.

## Test account setup (future authorized test rehearsal only)

Use an independent Stripe sandbox, not a live account. Keep test and live credentials separate and put restricted test credentials and the dedicated signing secret in the approved server-side secrets vault; never in Git, client bundles, or chat. Set:

- `NODE_ENV=test`, `APP_ENV=test`, `STRIPE_MODE=test`
- `OPERATOROS_V2_OWNER_TEST_CHECKOUT=1`, `OPERATOROS_V2_SUBSCRIPTION_ACCESS=1`, `PARITY_DATABASE_IS_DISPOSABLE=1`
- Explicit `DATABASE_URL` to a fresh loopback `127.0.0.1` disposable/test database (e.g. a name containing `_test_`); the captured connection and actual database name/client/server addresses must agree. Generic `STRIPE_SECRET_KEY` must be absent; old fixture/sandbox opt-ins must be off.
- `OPERATOROS_V2_OWNER_TEST_STRIPE_KEY`: dedicated restricted test credential with only necessary account/catalog/Checkout creation and Subscription, Invoice, InvoicePayment, PaymentIntent and Charge read permissions.
- `OPERATOROS_V2_OWNER_TEST_STRIPE_ACCOUNT`: exact expected `acct_…` ID (verified with the authenticated account before any checkout or settlement provider requests).
- `OPERATOROS_V2_OWNER_TEST_WEBHOOK_SECRET`: separate test endpoint signing secret, not the legacy billing webhook secret.
- `OPERATOROS_V2_OWNER_TEST_RETURN_ORIGIN`: exact local UI origin such as `http://127.0.0.1:5000` (no production host).
- Products: `OPERATOROS_V2_OWNER_TEST_PRODUCT_SOLO`, `..._TENANT10`, `..._TENANT25`, `..._TENANT50`. Use a distinct test Product per tier, active, test mode, with metadata `operatoros_catalog=operatoros-v2`, `operatoros_plan=<solo|tenant10|tenant25|tenant50>`.
- One test Price per configured tier/interval: `OPERATOROS_V2_OWNER_TEST_PRICE_SOLO_MONTH`, `..._TENANT10_MONTH`, `..._TENANT10_YEAR`, `..._TENANT25_MONTH`, `..._TENANT25_YEAR`, `..._TENANT50_MONTH`, `..._TENANT50_YEAR`. Exact lookup keys `operatoros-v2-<tier>-month` for monthly and `operatoros-v2-<tier>-year-v2` for discounted annual prices, USD, active flat-rate recurring licensed quantity 1, interval count 1, product ID matching the tier and cents matching the canonical SDK catalog. No discounts, tax, trial, add-ons, prorations, metered contracts or out-of-band payment marks are accepted by this isolated slice. Unconfigured pairs are not offered; ambiguous IDs are refused.

Register/forward only the dedicated **test** webhook `POST /v1/billing/v2/owner-test/webhook` with the separate test signing secret. Event families:

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`
- `invoice.paid`, `invoice.payment_failed`
- `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`
- `charge.refunded`, `charge.dispute.created`, `radar.early_fraud_warning.created`

Use the webhook/API version matching the repository's pinned Stripe SDK and confirm actual returned object shapes. Signed events are hints to re-read provider objects through the pinned server account. A receipt records only the exact event ID, raw payload SHA-256 and result. Initial checkout and recurring paid invoice require one matching subscription item and one unambiguous paid invoice payment whose PaymentIntent and Charge both show succeeded, full exact USD payment, no refund/dispute. If an asynchronous provider payload is incomplete, retry via the provider delivery history (do not fabricate a signature or grant access directly). Unknown commit outcomes retain the pending attempt; no duplicate charge is attempted after the safe idempotency retention window.

## Acceptance

1. Sign in on the loopback UI as an actual selected new tenant owner. Open Tenant Settings. The isolated test panel offers configured canonical plans only; staff/platform-superuser override cannot start a purchase. One exact attempt persists across reload.
2. Confirm a test-only Checkout URL, make payment **with Stripe's documented test payment details** only in an explicitly authorized sandbox rehearsal, and return. The return alone does not settle. Refresh the saved settlement status after the dedicated Stripe signature is received. A verified test period appears in the disposable database; no actual income or live entitlement exists.
3. Verify renewal payment, failed payment, at-period-end cancel and cancellation, risk hold, retry/reorder, and seat/tenant boundaries through the actual pinned sandbox account and separately through synthetic signed integration. A manual risk hold, expired paid contract, upgrade/downgrade, plan change, refund administration, missing provider evidence or non-new tenant is not an automatic new sale.
4. Before real sales: prove actual sandbox provider acceptance (not just local fake provider), exact merchant/account ownership, all seven SKUs, dedicated live signing and ingestion isolation/idempotent recovery, failure/DLQ operational visibility, tax registration/price behavior, customer subscription management and support policy, plus merchant/security review and owner's separate live-charge authorization. This pull request does **not** remove the test-only environment/database/mode gates. No public checkout until an explicit release implements and verifies the production contract.

Official references: [Stripe Checkout subscriptions](https://docs.stripe.com/billing/subscriptions/design-an-integration), [subscription lifecycle webhooks](https://docs.stripe.com/billing/subscriptions/webhooks), [webhook signatures](https://docs.stripe.com/webhooks#verify-events), [Invoice API](https://docs.stripe.com/api/invoices/object), [Stripe Tax for recurring payments](https://docs.stripe.com/billing/taxes/collect-taxes), [API key management](https://docs.stripe.com/keys-best-practices).
