# HOA-07 manager-only receivable source review

This narrow workflow lets staff attest a separately retained historical source against the exact confirmed assessment review, specifically one included active unit and its primary-owner designation as of the effective date. Staff enter only a narrow opaque internal reference and independently checked integer cents. Server compares the amount and original review digest, rechecks the dated ownership receipt under a unit lock, and records immutable exact source facts. A different authorized manager can witness final review, but not the represented owner or attesting manager. Stale sources block writes and preserve redacted historical receipts. The reference is an assertion by staff, not confirmation from an accounting system.

No balance, amount due, opening credit, refund/collection history, ledger posting or obligation is created or inferred. Even after independent review, the projection remains unresolved. No statements, legal claims, notices or collections. No resident/vendor role, identity in responses, generic list, or exports.

Registrar defaults off, no migration number or shared route. A future release owner must apply/verify the isolated schema and attach the component only to an exact unit within a confirmed review. Use synthetic data only for tests; signed selector property-receivable-review-http.test.ts and 390px routed property-receivable-review.spec.ts.

## Integration bridge

No capability endpoint is added. The preexisting manager-only approved assessment GET and confirmation response gain an optional true capability only after same Fastify instance successfully verifies prerequisite assessment and isolated evidence schemas and mounts. Flag off or schema rejection omits the capability. Existing receipt JSON remains unchanged. The client offers only named exact units already frozen in the approved assessment; duplicate labels are disambiguated by short ID suffix. No automatic exact-source request before selection. User/session identity, review and selected unit scope the pane; unit/session change or denial discards the old pane. Same route tenant gates and manager/portal checks apply on every read/write.

Release-owner anchor: apply/verify receivable review after assessment schema; add `mountPropertyReceivableReviewIfEnabled(app, environment)` to the existing module-shell after assessment registration. Flag `OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED=1` deliberately not set. The draft changes no central scope or version. Standard evidence registrars reused from verified #175, with bridge-specific runtime checks `property-receivable-bridge-http.test.ts` and `property-receivable-bridge.spec.ts`.

Integrated candidate only: ordered additive schema entries are under root release verification; rollout flags remain off. This is not production activation.
