# Internal vendor quote / actual closeout review
Use an existing private HOA vendor work reference. A manager enters a verified external quote reference and USD integer cents; the quote is one immutable entry per job. An actual invoice reference and exact cents can be recorded only after the scoped vendor submitted proof and a manager accepted the work. Any nonzero variance needs a short internal reason; unchanged amount needs no reason. The same invoice reference cannot be attached twice to the same vendor, even with different capitalization. Original closeout evidence cannot be overwritten through this phase.

A different eligible current manager (not the quote or invoice recorder) can acknowledge the exact comparison digest. This records internal review only. The application does not verify original outside invoice paperwork, accept or make any payment, store account/bank details, send anything, post to an expense/accounting ledger, calculate tax, or create a balance. Never enter payment card data in a reference or variance reason. The review is private to unfenced HOA managers; being the assigned vendor grants no access to quote or invoice data.

Use `applyPropertyVendorCloseoutSchema` + `verifyPropertyVendorCloseoutSchema` after verified private vendor work schema. The additive v96 release orders the schema and mounts the route in the manager shell. Non-owner/admin module-manager grants are rechecked in the same transaction. The standalone authenticated disposable PostgreSQL test is `apps/api/test/disposable/property-vendor-closeout-http.test.ts`.

The standalone `PropertyVendorCloseout` desk is opt-in only for explicitly server-admitted, unfenced managers. It chooses an existing work reference, converts dollars directly to cents, asks for an explanation on a nonzero variance, withholds invoice entry until accepted work, and shows the exact comparison digest before a different eligible manager acknowledges it. The routed 390px fixture `apps/web/e2e/property-vendor-closeout-desk.spec.ts` checks quote, accepted-work prerequisite, exact variance, blocked self-review and a synthetic independent review receipt. Do not mount in the vendor portal or enable payments.

### Recover an uncertain independent review

If the confirmation response is lost or does not match the requested work
reference and comparison, the manager can check the existing record without
submitting it again. Only the same review, work reference and digest with a
recorded review timestamp show success. A different comparison or unclear
result remains unconfirmed. If a fresh authorized read shows the same accepted
comparison is still awaiting this manager's review, an explicit retry sends
the same original confirmation. It does not create a vendor notice, accounting
entry, or payment.
