# HOA: private resident concerns, first API slice

A current unit resident submits a private issue with a stable reference. An acknowledged retry does not create another case. The resident sees a receipt, its status and only a deliberately resident-visible update. A manager receives a metadata-only routing queue, designates someone other than themselves/the reporter/an affected-unit resident, and can remove the designation. Only the named eligible reviewer sees the report/board notes and may update it; ordinary vendors and maintenance staff see none of this case. Central membership is checked in the transaction and a reviewer downgrade or revocation takes effect on the next request. Notes never enter the generic workflow table, shared activity feed, or request log. No automatic sanctions, notifications, document uploads, fines, dues or decisions about real cases.

Integration gates:
- Register `registerPropertyCaseRoutes` in the shared module shell only after dedicated resident and vendor admission prevents them from also opening generic module-wide views/exports/search. Explicit property-manager role mapping must preserve the tenant and module authority checks. This draft does not mount the registrar.
- Register `applyPropertyCasesSchema` in the root ordered DB release manifest with `verifyPropertyCasesSchema` as its read-only verification step and test tenant/user lifecycle before opening the route. The module DDL is idempotent and additive; the existing unit table is referenced, not copied. A code rollback should stop mounting the registrar without erasing the case tables.
- Mount the module-owned `PropertyPrivateCases` client in one allowed mode at a time; manager selectors must come from an already-authorized directory. The client implements intake and same-reference retry, own receipts, manager routing/residency grants, and assigned reviewer updates. No private fields may render into resident HTML, logs, exports, or caches. Exercise exact URL/session scope against a second unit and tenant; this draft includes service and authenticated Fastify acceptance, not a mounted browser workflow. Maintain a persistent portal-only principal fence: revoking the last active assignment cannot grant a generic workspace.
- A routine work order, if created later, should have its own object-level ACL and redacted brief. Do not attach the original private concern or internal note to a normal work order.

Disposable PostgreSQL test (an isolated loopback database whose name contains a test/disposable token is required; no production URL):

```bash
PARITY_DATABASE_IS_DISPOSABLE=1 DATABASE_URL='postgresql://test@127.0.0.1:55439/hoa_test' HOA_CASE_DISPOSABLE_PG_URL='postgresql://test@127.0.0.1:55439/hoa_test' node --import tsx --test apps/api/test/disposable/property-cases-postgres.test.ts apps/api/test/disposable/property-cases-http.test.ts
```
