# Church giving review pilot verification

These tests require the isolated fixture and fail if it is absent. They are
not part of the required API glob. Run each against a different fresh local
PostgreSQL cluster and discard it upon completion. The fixture DDL is not
idempotent and must never be executed against a deployed database.

Use loopback host 127.0.0.1, disposable role `church_fixture`, and database
`operatoros_church_giving_test`. In a dedicated test shell, point
`DATABASE_URL` at that database and use a test-only `SESSION_SECRET`.
Do not load deployment settings or provider credentials.

Run from the repository root. Set `suffix=''` for the store fixture and
`suffix='-routes'` for the separate signed route fixture.

```sh
NODE_ENV=test APP_ENV=test PARITY_DATABASE_IS_DISPOSABLE=1 \
  CHURCH_GIVING_SIGNED_FIXTURE=1 CHURCH_GIVING_FIXTURE_DATABASE_URL="$DATABASE_URL" \
  pnpm exec tsx --test "apps/api/test/disposable/church-giving-review-pilot${suffix}.integration.test.ts"
```

For the signed phone/desktop scenario, use another fresh cluster and run
`apps/web/test/pilots/church-giving-review-signed.test.ts` with
`CHURCH_GIVING_SIGNED_FIXTURE=1` and an installed Chromium. The tests
use fictional numbered cash/check rows; they do not authorize or post payments.
