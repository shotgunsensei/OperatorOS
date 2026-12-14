# Permit private file: real ClamAV acceptance gate

**Blocked in this cloud workspace; no real scan was run.** The private rehearsal has signed PostgreSQL/Chromium evidence at `f6fcba3f`, but its queue uses a synthetic scanner. The selected workspace had no `clamd`, `clamscan`, `freshclam`, Docker, or Podman executable on its path; no installed ClamAV package, cached ClamAV package, ordinary signature directory, or pinned ClamAV runtime artifact was found. Do not download an unverified binary or attempt to bypass package/network controls. Do not install anything on a customer or user's computer.

## Provision the disposable scanner

1. In an approved disposable runner, use an official package with verified upstream signature or an approved ClamAV image pinned by digest. Save package version, image/binary digest, and provenance verification to the run record. Do not substitute a TCP simulator, inject a clean flag, set an override in the app, or treat the existing fake-response tests as engine evidence.
2. Give a dedicated low-privilege daemon a fresh fixture-only signature/temp/log area. Load a current verified official signature database using the platform's approved process. Independently record daemon and signature database versions. Do not permit customer directories, credentials, persistent app volume mounts, or any shared application DB in this runner.
3. Configure foreground `clamd` with `TCPSocket <dedicated-port>`, `TCPAddr 127.0.0.1`, and `DatabaseDirectory <verified-fixture-db>`. Set `StreamMaxLength` above the pilot limit (256 KiB); do not loosen the app limit. Confirm the port is owned by that daemon and bound only to loopback. No public socket; ClamAV TCP does not authenticate peers. Require startup to report loaded signatures and verify `zPING` and `zVERSION` against the exact daemon. Verify the process/artifact as well as its response: a socket reply alone is not proof of daemon identity.
4. Use only generated harmless content. Use the standard EICAR positive scanner control acquired from an approved official source into the disposable fixture directory. It is a known test marker, not malware; keep its bytes off the product source tree and out of a human mailbox. Record its digest, not file contents. Do not prepend, disguise or reframe the marker to get it past the application's PNG/PDF/JPEG intake. The positive control is an **adapter-only** input; a raw marker correctly fails normal Pilot MIME framing.

Primary references: [ClamAV daemon scanning](https://docs.clamav.net/manual/Usage/Scanning.html), [signature database setup](https://docs.clamav.net/manual/Usage/SignatureManagement.html), [ClamD INSTREAM protocol](https://docs.clamav.net/manual/Usage/ClamdProtocol.html).

## Prove transport without app startup

From the repository root, pass the disposable scanner's verified loopback port and its approved marker file path. This invokes the actual repository transport directly, does not set application scanner environment variables, and never opens PostgreSQL or the production app. Save the command, tested Git commit/tree, scanner version, signature version, SHA-256 digests, and exit code together.

```bash
env -i PATH="$PATH" HOME="$HOME" CLAMD_FIXTURE_PORT="<dedicated-port>" CLAMD_MARKER_PATH="<disposable-marker-file>" \
  node --import tsx --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createClamAvScanner} from './apps/api/src/lib/clamav-scanner.ts';
const port=Number(process.env.CLAMD_FIXTURE_PORT);
assert.ok(Number.isSafeInteger(port)&&port>1024&&port<=65535);
const positive=readFileSync(process.env.CLAMD_MARKER_PATH);
assert.ok(positive.length>0&&positive.length<=1024);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64');
const scanner=createClamAvScanner({host:'127.0.0.1',port,timeoutMs:15_000});
for(const [content,detectedMimeType,expected] of [[png,'image/png','clean'],[positive,'text/plain','infected']]){
  const sha256=createHash('sha256').update(content).digest('hex');
  const result=await scanner.scan({content,detectedMimeType,sha256});
  assert.equal(result,expected);
  console.log(JSON.stringify({sha256,size:content.length,result}));
}
JS
```

Gracefully stop **only** the fixture daemon. Verify no listener remains, then repeat the same adapter in a separate process against that same endpoint with the clean PNG; require rejection with `ATTACHMENT_SCANNER_UNAVAILABLE`, never `clean` or a successful retry fallback. Restore the fixture daemon only for tests that need it. Protocol-test outcomes for partial, oversized, extra, or missing responses remain separate from these engine controls.

## Verify the full private path separately

The existing deterministic acceptance harness intentionally disables normal ClamAV activation, and the test-only Permit registrar is not mounted in a normal runtime. The transport test above must not be represented as proving the real queue-to-receipt path. A subsequent isolated harness should explicitly wire the real loopback adapter **only** into the fixture worker dependency, conditioned on verified test mode, actual disposable loopback PostgreSQL, and the dedicated authenticated fixture tenant. Do not flip production mode or disable deterministic/loopback guards to force it on. Standard startup and test CI must continue to run with no route/no live scanner connection unless that exact disposable fixture is selected. A CI runner without genuine daemon provenance, signatures, or a disposable environment must say **not tested** and cannot award a real scanner pass.

- Trace generated fixture PNG SHA-256 and length from native assignment/evidence upload to queued attachment, exact scanned bytes and clean persisted receipt, through the private download's same digest and length. Verify a single exact idempotent receipt; no paths, customer text, or binary bodies in audit output.
- Practice a daemon outage before scan on a different disposable receipt. Verify pending, timed out/unavailable, and any withheld status expose no bytes; wrong tenant, non-assignee, revocation, changed proof version and expiry remain denied. Keep normal MIME rejection and positive-control test separate unless an independently reviewed harmless, valid accepted-type scanner fixture is available.
- Do not conflate **expiry/withheld reads** with **deletion**. Before any live mount, approve file type/size/scanner update ownership, least-privilege receipt access, encryption, storage/backup isolation, retention rules, and purge behavior covering primary blobs, queued jobs, logs, backups and documented exceptions. Demonstrate fixture teardown by destroying only the dedicated scanner temp area and disposable DB and verifying no retained fixture bytes; apply no production DDL or delete any persistent data.

The approved workflow ledger remains unchanged until its end-to-end acceptance is met.
