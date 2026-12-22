# Church private-care consent pilot verification

Run these checks outside the mandatory API glob. They deliberately fail if
the isolated fixture is missing. Do not point them at an existing tenant or
run the pilot DDL against a deployed database.

Start the local fixture from a fresh disposable PostgreSQL cluster listening
only at 127.0.0.1. Create the disposable role `church_fixture` and the empty
database `operatoros_church_care_test`. In a clean test shell, set
`DATABASE_URL` to that fixture URL and use a signing secret created for this
test only. Do not load deployment configuration or provider credentials.

From the repository root, run once with `lane=store` and again with
`lane=routes` against a **different fresh cluster**. The fixture DDL is not
idempotent.

```sh
NODE_ENV=test APP_ENV=test PARITY_DATABASE_IS_DISPOSABLE=1 \
  CHURCH_CARE_SIGNED_FIXTURE=1 CHURCH_CARE_FIXTURE_DATABASE_URL="$DATABASE_URL" \
  pnpm exec tsx --test --test-concurrency=1 \
    "apps/api/test/disposable/church-care-consent-${lane}.integration.test.ts"
```

For the phone workflow, use another clean copy of the fixture with the same
connection guards and run
`apps/web/test/pilots/church-private-care-signed.test.ts` with the
`CHURCH_CARE_SIGNED_FIXTURE=1` flag and installed Chromium. Discard each
fixture after use. These checks do not register the pilot in the deployed app
or establish an approved retention policy.
