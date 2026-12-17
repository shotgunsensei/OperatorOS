import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { NINJAMATION_REPOSITORY, NINJAMATION_REPOSITORY_BRANCH } from '../src/lib/ninjamation-phase36.js';
import { reviewedCatalogRelease, type CatalogVersionProof, type ReviewedCatalogRelease } from '../src/lib/ninjamation-reviewed-catalog.js';

const versionContent = 'Write-Output "synthetic, not executed"';
const versionSha256 = createHash('sha256').update(versionContent).digest('hex');
const proof: CatalogVersionProof = {
  source: 'catalog_import', repository: NINJAMATION_REPOSITORY, branch: NINJAMATION_REPOSITORY_BRANCH,
  scriptPath: 'packs/synthetic-test-only.ps1', versionCommit: '1'.repeat(40), versionBlob: '2'.repeat(40),
  versionSha256, versionContent, status: 'draft', syncState: 'active', criticalCount: 0,
};
const record: ReviewedCatalogRelease = {
  repository: NINJAMATION_REPOSITORY, branch: NINJAMATION_REPOSITORY_BRANCH, commit: '1'.repeat(40),
  path: 'packs/synthetic-test-only.ps1', blob: '2'.repeat(40), sha256: versionSha256, reviewRef: 'synthetic-test-only',
};

test('no official artifacts have been approved; the default manifest fails closed even for a fitting shape', () => {
  assert.equal(reviewedCatalogRelease(proof), null);
});

test('an exact reviewed version matches a synthetic manifest without changing its draft status', () => {
  assert.deepEqual(reviewedCatalogRelease(proof, [record]), record);
  assert.equal(proof.status, 'draft');
});

test('modified bytes, incomplete provenance, inactive versions, lookalikes and user drafts do not qualify', () => {
  const rejected: Partial<CatalogVersionProof>[] = [
    { versionContent: 'substituted bytes' }, { versionSha256: 'a'.repeat(64) },
    { versionCommit: '3'.repeat(40) }, { versionBlob: '3'.repeat(40) }, { scriptPath: 'packs/copy.ps1' },
    { repository: 'anothersource/AutomationPacks' }, { branch: 'test' }, { source: 'manual' }, { source: 'ai_generated' },
    { syncState: 'deprecated' }, { status: 'retired' }, { criticalCount: 1 },
    { versionBlob: null }, { versionCommit: null }, { criticalCount: NaN },
  ];
  for (const changed of rejected) assert.equal(reviewedCatalogRelease({ ...proof, ...changed }, [record]), null);
  assert.equal(reviewedCatalogRelease(proof, [{ ...record, reviewRef: '' }]), null);
  assert.equal(reviewedCatalogRelease(proof, [record, record]), null);
});
