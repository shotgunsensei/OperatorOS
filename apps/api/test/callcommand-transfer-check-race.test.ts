import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
const route=readFileSync(new URL('../src/routes/callcommand-commercial-routes.ts',import.meta.url),'utf8');
const check=route.slice(route.indexOf('app.post(`${base}/transfer-targets/:id/verification/check`'),route.indexOf('app.patch(`${base}/commercial/runtime-settings`'));
test('external verification check shares start lock, serializes provider calls and requires exact current challenge and destination before approval',()=>{
 const lock=check.indexOf('pg_advisory_xact_lock');
 const provider=check.indexOf('checkTwilioVerification(String(target.phone_e164), code)');
 const rowLock=check.indexOf('FOR UPDATE OF t');
 assert.ok(lock>0&&rowLock>lock&&provider>rowLock);
 assert.match(check,/callcommand-transfer-verification:\$\{tenant\(request\)\}:\$\{targetId\}/);
 assert.match(check,/attempt_count<5/);
 // Credential rejection is unavailable, not a user's failed OTP attempt.
 const unavailable=check.indexOf("if (provider.status === 'provider_unavailable')");
 const counted=check.indexOf('const attempts = Number(target.attempt_count ?? 0) + 1');
 assert.ok(unavailable>provider&&counted>unavailable);
 assert.match(check.slice(unavailable,counted),/return \{kind:'unavailable'/);
 assert.match(check,/expires_at>clock_timestamp\(\)/);
 assert.match(check,/RETURNING id/);
 assert.match(check,/if\s*\(!changed\.rows\.length\)/);
 assert.match(check,/phone_e164=\$\{String\(target\.phone_e164\)\}/);
 assert.match(check,/kind='external'/);
});

test('a changed transfer number cannot reuse a pending SMS challenge for the former number',()=>{
 const start=route.slice(route.indexOf('app.post(`${base}/transfer-targets/:id/verification/start`'),route.indexOf('app.post(`${base}/transfer-targets/:id/verification/check`'));
 assert.match(start,/status='canceled'[\s\S]*?destination_fingerprint<>\$\{phoneFingerprint\(String\(target\.phone_e164\)\)\}/);
 assert.match(start,/SELECT id,provider_reference,expires_at[\s\S]*?destination_fingerprint=\$\{phoneFingerprint\(String\(target\.phone_e164\)\)\}/);
});
