# CH-16 private care: integrated source candidate and activation checklist

The Church Ops private care tab is available in source only and fails closed unless the signed tenant has a reviewed enabled policy and a dedicated encryption key. No default policy exists. The operator must not configure production until the following gates are accepted.

## Customer outcome

A signed subject saves one immutable bounded private request, reopens it after reload, selects only an independently approved recipient who volunteered to receive care, confirms exact sharing separately, and can revoke or withdraw. The current assigned recipient can view the exact request only while consent, role, original membership and cutoff remain current. Neither tenant managers nor platform operators have blanket case access. The roster review contains only recipient participation, no requests or content. No attachment, notification, email, clinical workflow, child record or crisis dispatch. Never put actual pastoral cases in any test.

Request bodies are scoped AES-256-GCM and authenticated against tenant, case and subject with an independent key; keyed retry digest is not a plaintext fingerprint. No text on disk outside encrypted database fields, no browser local/session storage, no generic record/search/export or event dispatch. Browser hides the text when hidden or at cutoff.

## Migration and verification

Register `ensureChurchPrivateCareTables` from `apps/api/src/lib/industry/church-private-care-db-init.ts` as the next allocated ordered additive migration. The release readiness check must require the four exact tables. Do not assign a version in this isolated slice. Hook `deleteChurchPrivateCareTenantData(executor,tenantId)` into existing authorized tenant hard-delete transaction and `deleteChurchPrivateCareUserData(tx,id)` into existing platform user hard-delete transaction before membership/user rows are removed. Both helpers no-op when schema is absent; their query order removes only target scope and preserves other subjects' text. Normal account suspend/remove membership is immediately denied by current user/membership checks; rejoined membership cannot inherit old approval. Tenant/user deletion and cross-tenant fixture evidence are required before activation.

Run only fresh disposable local PostgreSQL with exact fixture URL and synthetic signing secret:
```sh
NODE_ENV=test APP_ENV=test PARITY_DATABASE_IS_DISPOSABLE=1 CHURCH_CARE_INTEGRATED_FIXTURE=1 \
  pnpm exec tsx --test --test-concurrency=1 apps/api/test/disposable/church-care-consent-routes.integration.test.ts
```
The fixture refuses non-loopback host, non-fixture username, non-test database and missing explicit fixture flag. Required signed browser outcome: 390px subject saves and reopens one request, independently approved recipient cannot see before consent, receives exact content after grant, loses access after revoke; manager cannot read it; expired/withdrawn text inaccessible. Browser proof remains open until executed. No production verification or publication.

## Explicit human gates for private pilot

- Confirm permitted pastoral care scope and sensitive-data handling, age policy, only vetted recipient roster; consent wording, withdrawal and escalation/training.
- Approve dedicated server-only `CHURCH_CARE_ENCRYPTION_KEY` (exact 32-byte random key) and `CHURCH_CARE_ENCRYPTION_KEY_VERSION` plus protected backup/restore and rotation policy. Key rotation requiring historical keys is not implemented; never replace an existing version blindly. Never log or export the key.
- Explicitly approve per-tenant policy row (retention hours 24–168, roster approval hours 24–720). No default seed. Establish independently authorized audit/backup retention for opaque subject/assignment/consent metadata; expired text is inaccessible but retained encrypted until approved purge.
- Confirm purge policy, approved restore retention, and deployment of `CHURCH_CARE_PURGE_WORKER_ENABLED=true` only after signed disposable proof. It removes at most 200 expired encrypted bodies per minute, only on tenant rows with purge enabled. Turn worker off by omitting flag; disable case access by setting approved tenant policy enabled=false, no deletion by disabling access alone. Withdrawal by exact signed subject removes their stored private text; neither action claims removal from backups. Metadata expiry and destruction beyond authorized account/tenant erasure need separately approved policy.
