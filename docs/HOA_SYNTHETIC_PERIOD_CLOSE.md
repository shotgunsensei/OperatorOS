# HOA-19 finite synthetic period-close review

This supplements the isolated HOA journal rehearsal. There is no application route, database release migration, setting, production role, or report export. Run only from the API workspace with a loopback PostgreSQL test database, a synthetic database URL, and `PARITY_DATABASE_IS_DISPOSABLE=1`:

```
node --test test/disposable/hoa-journal-period-close.test.mjs
```

The fixture predeclares a fixed synthetic evidence set, replays the existing exact-cent journal, and withholds the entire report when any source or independent line review is missing. An additional named fixture reviewer, who did not contribute to the journal, can close only that exact version. The database serializes competing candidates. An exact close retry returns the original receipt; no action can reopen or add events to that fixture period. Reconstructing the service confirms the receipt and report survive the process lifecycle. Report and receipts remain separate by synthetic scope and period. Scope-bound HMACs in the test simulate signatures and are not user authentication or production authorization.

The trial totals are net balances within the approved fixture activity only. They are not opening balances, a financial statement, a certified closed period, or a review of externally reconciled accounting records. All actual sources, period-close policy, and bookkeeper approval remain unverified. The business prerequisites listed in the original journal review still apply.
