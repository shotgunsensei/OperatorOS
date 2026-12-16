# HOA-19: disposable pre-close statement rehearsal

Run from the repository root with Node 24:

```sh
node --test apps/api/test/property-statement-rehearsal.test.ts
```

The test-only engine consumes no application database records. For each of operating and reserve, it uses an explicit prior-period opening, a versioned chart that classifies each fund/account pair and separately declared synthetic review records whose frozen journal must exactly match each proposed entry. A reviewed native evidence packet does not attest a journal and is never accepted by this fixture. Empty openings must be explicit. Mixed funds, periods or chart editions, partial/unclassified sources, unsupported transaction types, incomplete sources or non-reconciling statements return no report.

The report shows opening, period movement and ending trial-balance columns, period income and expenses, and the change in fund balance. Current-period income is included once in fund balance; disguised close entries posting between equity and period income or expense are refused. Positive balances and deficits are both tested. This is an unposted pre-close rehearsal, not certified statements, an actual close, or accounting replacement. It has no endpoint, tenant activation, permissions change or persistence. Handling real data, transfers between funds, accounting basis/policy, imports and independently verified posting/close require a bookkeeper-approved process and explicit authorization.
