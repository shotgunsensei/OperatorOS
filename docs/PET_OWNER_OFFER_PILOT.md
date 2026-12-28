# PET-10: exact private household waitlist-offer response

A previously reviewed owner class request can produce a native waitlist record,
but that review is **not** permission for the household to accept a seat.
Staff can offer an opening through the ordinary native class queue, review the
same pet/class/viewer in the private class request desk, and explicitly release
the exact offer. The previously authorized household viewer then loads the
private class portal, confirms the specific offer, and accepts or declines it.
No charge, credit, automated outreach, SMS, email, or outside provider is involved.

This additive behavior has no schema migration. It uses two narrowly scoped
private workflow records, not ordinary roster types. It is disabled unless both
existing `OPERATOROS_PET_OWNER_CLASS_ENABLED=1`, its exact selected pilot tenant
`OPERATOROS_PET_OWNER_CLASS_PILOT_TENANT_ID`, and the new separate
`OPERATOROS_PET_OWNER_OFFER_ENABLED=1` are configured. Do not enable a real
tenant merely because synthetic proof passes.

## Authority, native transition, and recovery

- Manager release must match the original reviewed native waitlist, exact
  viewer explicit-deny access/membership, household, pet, published class,
  current native offer version/digest, and deadline. The original grant is
  still required and its expiry/class start also bounds the offer deadline.
- Owner can act only through a signed platform session for the exact selected
  viewer. Generic industry module permissions remain unchanged. The explicit
  confirmation chooses accept or decline. No native ID is exposed in the
  private response.
- The existing native waitlist/eligibility/prerequisite/conflict/capacity guard
  runs under the same tenant/module advisory lock and transaction. Accept
  creates the real reservation; decline withdraws the original offer without
  reserving a seat. The immutable response and audit commit together.
- Exact replay returns the existing response; opposite response, stale digest,
  elapsed deadline or wrong viewer fails closed. Readback independently checks
  the exact native waitlist and resulting reservation's stage, including later
  cancellation. Reload after lost response; never auto-repeat writes. Revoke
  the original grant to remove private access. Receipt readback remains limited
  to current original grant/household/class scope before class start.
- The private grant is not payment, credit, attendance or delivery proof; the
  response displays the native reservation stage and exact receipt.

Focused verification uses disposable PostgreSQL with the canonical v138/138
release verified before and after, real signed Fastify route requests for
release, concurrent replay, acceptance, decline, wrong viewer, expiry and
native roster state, and a desktop/390px Chromium component workflow with
synthetic transport (including lost responses). No real service was enabled.
This closes the scoped private response gap, not unconstrained self-booking,
all drop-in policies, household outreach, or production pilot acceptance.
