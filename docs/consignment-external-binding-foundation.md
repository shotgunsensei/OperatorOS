# CS-15 unmounted Consignment external binding foundation

**Not a product route, private stock reader or enabled customer permission.** This package is a scoped helper and disposable signed fixture only. No Consignment or shared authorization code imports or mounts it. It creates no identity, organization membership, module grant, invitation, email, portal token, customer/consignor view or other account.

The private manager command requires an already-signed subject and real same-tenant owner/admin membership with an active Consignment grant, an existing active native consignor, and a separate machine-verified active external-subject claim for exactly that tenant and signed user ID. Claim evidence is injected by a trusted server adapter; it cannot come from management JSON, an email, a display name, a Consignment viewer role, HOA, or a public token. As of the inspected #154 base, there is no qualified production adapter for those claims.

Activation rejects target tenant members and owners, members/owners of a known workspace in that tenant, platform admins, inactive accounts and existing Consignment module-grant holders. One active binding is allowed per tenant user and per consignor. All changes serialize in a tenant-local transaction; activation requires version zero, revocation checks the exact tuple and current version, and references are replay-safe for the identical actor/command. Revocation leaves a sticky marker, with separate immutable lifecycle evidence and actor audit. An external marker never grants portal access or changes a normal staff grant.

The proposed fence predicate applies only to Consignment staff access and does not replace existing authentication. It denies an authoritative scoped external subject or a retained active/revoked marker; otherwise it tells the caller to run existing staff authorization. No generic authorization uses it today. It is not a cross-app/global authentication fallback.

## Do not mount until independently proven

1. Supply an authoritative production external principal registry and scope-aware server adapter, or keep the feature unavailable. Verify ownership of the external login and manager authority to bind it to the exact native consignor.
2. Centrally fence external Consignment principals across module launches, direct signed routes, legacy work items, generic industry reads/writes, search, exports, file/download, delegated jobs, session handoff, and cross-app shells. Membership creation and role changes must not race external grant checks; this draft does not modify those writers.
3. On every later own-stock read, recheck live signed subject, exact active binding, no staff membership, same tenant, exact consignor object, and current revocation; never return contacts, tenders, payouts or other consignors. Verify copied IDs and reused sessions before and after revocation. No stock read, external holder login, or browser route exists in this increment.

The signed disposable fixture alone mounts its private test endpoint and injects a synthetic claim map. It exercises two-party and subject fences and concurrent exact replay/terminal revocation. It is not proof of production shared auth or self-service.
