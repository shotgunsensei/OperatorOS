# Permit & Warranty change-order planning integration gate

This checkpoint includes private planning contract and client component only. Neither is wired to the live workspace. A change proposal compares one proposed signed cost/schedule delta to an accepted estimate. It does not stack multiple proposals, alter the accepted baseline, apply a schedule revision, trigger a notice, create a signature, or collect money.

## Single shared-route write (integration owner)
1. In the construction domain contract, import `constructionChangeOrder` from `./construction-change-order.js` and register `change_order_plan: constructionChangeOrder`. Existing `managerOnly: true` prevents member list/create/patch, and its parent is the immutable estimate.
2. In `apps/api/src/routes/industry-operations-routes.ts`, import `checkConstructionChangeOrderBaseline` from the separate module file. Within existing `enforce`'s parent branch, immediately **after** querying `parent` constrained by tenant/module, parent ID and exact kind, and its `if (!parent) throw notFound()`, add:

   ```ts
   if (slug === 'permit-warranty' && kind === 'change_order_plan') {
     try { checkConstructionChangeOrderBaseline(parent, next); }
     catch (error) {
       if (error instanceof Error) throw badState(error.message);
       throw error;
     }
   }
   ```

   This runs under the existing mutation transaction and tenant/module lock; never look up a bare estimate ID. Do not change the shared parent contract, role policy, or runtime schema.
3. In the manager-only estimate workspace, render `ConstructionChangeOrderPlanner` with the selected project, tenant-scoped records, `enabled={canWrite && canManage}`, `working={disabled}`, and existing `create`/`update` handlers. Keep internal pricing out of turnover exports.

## Required proof before exposing
- Signed-in isolated PG: ordinary member POST 403, GET omits manager-only proposals, direct PATCH 404; other tenant’s accepted estimate 404; same-tenant draft/presented estimate 409; accepted baseline works and remains unchanged after adding proposal.
- Draft cannot include externally sourced baseline totals, resulting total cannot go out of range, and a stale or edited ready-for-review proposal cannot overwrite the recorded review or withdrawal; never infer a customer accepted the proposal.
- At 390px prove draft → ready for internal review → withdrawal; negative price and schedule deltas remain visibly hypothetical, and earlier snapshots are retained. No raw payment, PDF, signature workflow, or external calls.
