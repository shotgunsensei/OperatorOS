# OperatorOS V2 subscription launch configuration (not activation)

The source introduces a distinct V2 live checkout and payment lifecycle. Existing
legacy and application stack subscriptions are preserved. New V2 monthly plans
are Solo $10, Tenant 10 $50, Tenant 25 $100, Tenant 50 $200. Tenant annual tiers
are $500, $1,000 and $2,000; no annual Solo. Annual amounts and previous paid
annual terms use distinct persisted contract slugs; old annual access is not
repriced. New checkout is explicitly gated and requires exact provider objects.

## Existing Stripe account readiness

Use the authorized OperatorOS live account only. Configure secrets on the
production deployment without exposing or copying them into logs, source,
client storage or chat. This is a configuration checklist, not authority to
create a live subscription or charge.

- `OPERATOROS_V2_PRICING=1`: public plan comparison and workspace billing.
- `OPERATOROS_V2_SUBSCRIPTION_ACCESS=1`: exact V2 entitlement contract.
- `OPERATOROS_V2_LIVE_STRIPE_ACCOUNT`: exact authorized live account ID.
- `OPERATOROS_V2_LIVE_STRIPE_KEY`: dedicated live Stripe key with necessary
  read access and Checkout/Portal permissions.
- `OPERATOROS_V2_LIVE_WEBHOOK_ENDPOINT`: exact enabled Stripe endpoint ID
  for `https://api.operatoros.net/v1/billing/v2/live/webhook`.
- `OPERATOROS_V2_LIVE_WEBHOOK_SECRET`: this endpoint's distinct signing
  secret; cannot equal generic or existing billing endpoint signing secret.
- `OPERATOROS_V2_LIVE_PORTAL_CONFIGURATION`: exact active live configuration
  with plan/quantity changes disabled, period-end cancellation, invoice history
  and payment-method update enabled.
- `OPERATOROS_V2_LIVE_PRODUCT_<PLAN>` = exact live product for SOLO/TENANT10/
  TENANT25/TENANT50. Product metadata must identify `operatoros_catalog=operatoros-v2`
  and `operatoros_plan=<lowercase plan key>`.
- `OPERATOROS_V2_LIVE_PRICE_<PLAN>_MONTH` or `_YEAR`: exact active USD
  licensed recurring Price ID, one per-unit month/year. Lookup key
  `operatoros_v2_<plan>_monthly_v1` or `operatoros_v2_<plan>_annual_v1`,
  matching the stated amount and pinned product.
- `OPERATOROS_V2_LIVE_CHECKOUT=1`: enable only after isolated verification and
  separately approved live configuration. Without it, plan comparison works
  but checkout is unavailable. Optional `OPERATOROS_V2_LIVE_NEW_SALES_PAUSED=1`
  pauses new checkout while supporting existing settlement reconciliation.

Dedicated webhook exact events are defined in v2-live-checkout-policy.ts:
checkout.session.completed, checkout.session.async_payment_succeeded,
checkout.session.async_payment_failed, checkout.session.expired, invoice.paid,
invoice.payment_failed, customer.subscription.created,
customer.subscription.updated, customer.subscription.deleted,
customer.subscription.paused, customer.subscription.resumed, charge.refunded,
charge.dispute.created, radar.early_fraud_warning.created. Wildcard event sets
and a different endpoint are rejected before checkout. The existing legacy
webhook remains separate. Do not send an event or charge to prove configuration.

## Acceptance boundary

The public plan CTA preserves plan/interval on the exact app hostname and
requires the verified owner of the chosen organization to explicitly open
Stripe checkout. The server checks occupied seats, catalog, endpoint and
portal, existing contracts, one saved attempt per tenant and bounded Stripe
idempotency. Returning from checkout cannot grant access. A signed and
independently retrieved exact provider settlement grants that tenant's
subscription period and marks only the matching platform trial converted.
Renewal, past-due, cancellation, refund and dispute lifecycle remain pinned.

The current exact settlement contract is a single standard licensed recurring
item, full USD amount, no provider tax, credits, custom amount, discounts,
proration or split invoice. Do not enable these variants or new-price migration
of active contracts without extending and verifying the settlement contract.
All external paid services, usage, tools and separately sold products remain
outside V2 subscription scope. Owner-side contract replacement after a
canceled subscription currently requires reconciliation rather than automatic
repeat checkout. Verify isolated test/provider evidence and current production
readiness before any live charge, then reconcile real paid acceptance separately.
