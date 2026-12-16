# Compare the five CHECK constraints without touching production data

Use this only when an authorized administrator has already verified separate read-only connections for OperatorOS production and its intended Replit development database. The scripts do not find connections, handle credentials, authorize a release, modify a database, normalize SQL semantics, or review the rest of the migration. Do not select customer rows, use production credentials in chat, or guess a database target.

`scripts/sql/collect-replit-publish-constraints.sql` begins a read-only transaction, selects metadata from `pg_catalog` for five pinned entries in `public`, and rolls back. It emits schema, database major version, exact rendered CHECK definitions and flags; it does not emit database/user names, access URLs, settings beyond read-only and major version, or customer data.

Example for a terminal with administrator-created PostgreSQL service profiles. These example profile names are placeholders, not saved connection details.

```sh
psql "service=operatoros-prod-readonly" -X -qAt -v ON_ERROR_STOP=1 -f scripts/sql/collect-replit-publish-constraints.sql > prod-checks.json
psql "service=operatoros-dev-readonly" -X -qAt -v ON_ERROR_STOP=1 -f scripts/sql/collect-replit-publish-constraints.sql > dev-checks.json
node scripts/compare-replit-publish-constraints.mjs prod-checks.json dev-checks.json
```

- Both captures must be complete and read-only. Exit 0 means the five exact catalog definitions and observed flags match on the same PostgreSQL major version. The output still says `publishAuthorized: false`.
- Exit 3 means the comparison was not established: a row is missing, unvalidated, different, or taken from a different PostgreSQL major version. A formatting difference alone is not proof either of semantic equivalence or of a defect. Do not remove/recreate constraints on the basis of this result.
- Exit 2 means the capture or command is invalid. Do not proceed with partial evidence.

A code-only publish needs an empty, exact Replit database review. An additive release needs its own verified production baseline, the ordered migration plan against a representative disposable database, and review of the exact Replit-generated SQL. Both need the normal validation, rollback and approval gates. If either route still proposes replacing these constraints, cancel the publish and compare its actual SQL to these captures. Avoid exporting captures from the approved private workspace.

Run local comparator tests with `node --test scripts/compare-replit-publish-constraints.test.mjs`. These tests do not contact any database.
