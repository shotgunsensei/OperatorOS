import test from 'node:test';
import { DATABASE_RELEASE_CONTRACT, DATABASE_RELEASE_STEPS } from '../src/lib/database-release-contract.js';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const verifier = await import(pathToFileURL(resolve(__dirname, '../../../scripts/verify-production-runtime.mjs')).href);

const registration = {
  clientId: 'operatoros:techdeck',
  productionBaseUrl: 'https://techdeck.operatoros.net',
  exactRedirectUris: ['https://techdeck.operatoros.net/sso'],
};

function secureHeaders() {
  const headers = new Headers({
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
  });
  for (const name of ['operatoros_sso_state', 'operatoros_sso_nonce', 'operatoros_sso_verifier']) {
    headers.append('set-cookie', `${name}=opaque; Path=/; HttpOnly; Secure; SameSite=Lax`);
  }
  return headers;
}

test('production verifier loads an enabled platform and the current canonical registry', async () => {
  const registry = await verifier.loadRegistry();
  assert.equal(registry.filter((entry: { moduleId: string }) => entry.moduleId === 'operatoros').length, 1);
  assert.equal(registry.find((entry: { moduleId: string }) => entry.moduleId === 'operatoros')?.enabled, true);
  assert.equal(registry.find((entry: { slug: string }) => entry.slug === 'outcall')?.enabled, true);
});

test('authorization redirect validator enforces exact PKCE request, safe next, headers, and host-only cookies', () => {
  const location = new URL('https://auth.operatoros.net/login');
  location.searchParams.set('next', 'https://techdeck.operatoros.net/assets');
  location.searchParams.set('client_id', registration.clientId);
  location.searchParams.set('redirect_uri', registration.exactRedirectUris[0]);
  location.searchParams.set('state', 's'.repeat(43));
  location.searchParams.set('nonce', 'n'.repeat(43));
  location.searchParams.set('code_challenge', 'c'.repeat(43));
  location.searchParams.set('code_challenge_method', 'S256');
  assert.deepEqual(verifier.validateAuthorizationRedirect(location.href, registration, secureHeaders()), []);

  location.searchParams.set('token', 'must-not-appear');
  location.searchParams.set('next', 'https://evil.example/');
  const issues = verifier.validateAuthorizationRedirect(location.href, registration, new Headers());
  assert.ok(issues.some((issue: string) => issue.includes('credential query')));
  assert.ok(issues.some((issue: string) => issue.includes('originating registered host')));
  assert.ok(issues.some((issue: string) => issue.includes('no-store')));
  assert.ok(issues.some((issue: string) => issue.includes('cookie is missing')));
});

test('diagnostic validator requires production exact host/origin and host-only cookie mode', () => {
  const valid = {
    ok: true,
    environment: 'production',
    host: { normalized: 'techdeck.operatoros.net' },
    hostRole: 'module',
    publicOrigin: 'https://techdeck.operatoros.net',
    cookieDomainMode: 'host-only',
    cookieDomain: null,
  };
  assert.deepEqual(verifier.validateDiagnostics(valid, 'techdeck.operatoros.net', 'module'), []);
  assert.ok(verifier.validateDiagnostics({ ...valid, publicOrigin: 'http://localhost:5000' }, 'techdeck.operatoros.net', 'module').length > 0);
  assert.deepEqual(verifier.validateDiagnostics({
    ...valid,
    host: { normalized: 'operatoros.net' },
    hostRole: 'root',
    publicOrigin: 'https://operatoros.net',
  }, 'operatoros.net', 'root'), []);
});

test('release identity validator requires the intended commit, database release, and deployment time', () => {
  const commit = 'a'.repeat(40);
  const valid = {
    status: 'identified',
    contractVersion: 1,
    commit,
    buildId: 'b'.repeat(24),
    builtAt: '2026-07-29T20:00:00.000Z',
    deployedAt: '2026-07-29T20:05:00.000Z',
    lockfileSha256: 'c'.repeat(64),
    databaseRelease: {
      contractVersion: DATABASE_RELEASE_CONTRACT.contractVersion,
      releaseVersion: DATABASE_RELEASE_CONTRACT.releaseVersion,
      stepCount: DATABASE_RELEASE_STEPS.length,
      lastStep: DATABASE_RELEASE_STEPS.at(-1)!.id,
    },
  };
  assert.deepEqual(verifier.validateReleaseIdentity(valid, commit), []);
  assert.ok(verifier.validateReleaseIdentity({ ...valid, deployedAt: 'invalid' }, commit).length > 0);
  for (const mismatch of [
    { contractVersion: valid.databaseRelease.contractVersion + 1 },
    { releaseVersion: valid.databaseRelease.releaseVersion - 1 },
    { stepCount: valid.databaseRelease.stepCount - 1 },
    { lastStep: DATABASE_RELEASE_STEPS.at(-2)!.id },
  ]) {
    assert.ok(verifier.validateReleaseIdentity({
      ...valid, databaseRelease: { ...valid.databaseRelease, ...mismatch },
    }, commit).some((issue: string) => issue.includes('database release identity')));
  }
  assert.ok(verifier.validateReleaseIdentity(valid, 'd'.repeat(40)).length > 0);
});

test('public verifier follows canonical root health and authorization entries', async () => {
  const requested: string[] = [];
  const registry = await verifier.loadRegistry();
  const fetchImpl = async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    if (url.endsWith('/api/health')) {
      return Response.json({ status: 'healthy', service: 'operatoros-api' });
    }
    throw new Error(`stop after root health: ${url}`);
  };

  await verifier.verifyProductionRuntime({ fetchImpl, registry });
  assert.equal(requested[0], 'https://operatoros.net/api/health');

  const source = await import('node:fs/promises').then(({ readFile }) =>
    readFile(resolve(__dirname, '../../../scripts/verify-production-runtime.mjs'), 'utf8'));
  assert.match(source, /entry\.slug === 'operatoros'[\s\S]*https:\/\/operatoros\.net\/login/);
  assert.match(source, /entry\.slug === 'operatoros-app'[\s\S]*entry\.productionBaseUrl/);
  assert.match(source, /entry\.launchPath/);
  assert.doesNotMatch(source, /\['os_sso_state', 'os_sso_nonce', 'os_sso_verifier'\]/);
});

test('production verifier derives database identity from the authoritative release manifest', () => {
  const source = `
    export const DATABASE_RELEASE_CONTRACT = { contractVersion: 1, releaseVersion: 2 };
    export const DATABASE_RELEASE_STEPS = [
      { id: 'base_tables', kind: 'ddl' },
      { id: 'current_tables', kind: 'ddl' },
    ];
  `;
  assert.deepEqual(verifier.parseDatabaseReleaseContract(source), {
    contractVersion: 1,
    releaseVersion: 2,
    stepCount: 2,
    lastStep: 'current_tables',
  });
  assert.throws(
    () => verifier.parseDatabaseReleaseContract(source.replace('releaseVersion: 2', 'releaseVersion: 3')),
    /internally inconsistent/,
  );
});

test('OutCall public readiness distinguishes explicit provider state without claiming delivery', async () => {
  const registry = await verifier.loadRegistry();
  for (const provider of ['disabled', 'configured', 'unknown']) {
    const fetchImpl = async (input: string | URL | Request) => {
      if (String(input) === 'https://outcall.operatoros.net/api/modules/outcall/health') {
        return Response.json({ status: 'ok', module: 'outcall', provider });
      }
      throw new Error('Other surfaces are outside this isolated fixture');
    };
    const report = await verifier.verifyProductionRuntime({ fetchImpl, registry });
    const readiness = report.results.find((result: { name: string }) => result.name === 'outcall explicit provider readiness');
    assert.ok(readiness);
    assert.equal(readiness.ok, provider !== 'unknown');
  }
});

test('a new registration is checked without a verifier count change', async () => {
  const registry = await verifier.loadRegistry();
  const extra = { ...registry[1], moduleId: 'fixture-extra', slug: 'fixture-extra', clientId: 'operatoros:fixture-extra',
    productionBaseUrl: 'https://fixture-extra.operatoros.net', exactRedirectUris: ['https://fixture-extra.operatoros.net/sso'], launchPath: '/' };
  const seen = [];
  const fetchImpl = async (input) => { seen.push(String(input)); throw new Error('isolated fixture; no network'); };
  const report = await verifier.verifyProductionRuntime({ registry: [...registry, extra], fetchImpl });
  assert.ok(seen.includes(extra.productionBaseUrl + '/api/diagnostics/public-url'));
  assert.ok(seen.includes(extra.productionBaseUrl + '/'));
  assert.ok(report.results.some(item => item.name === 'fixture-extra callback route'));
});

test('registry verifier rejects missing incumbent modules and duplicates before requesting anything', async () => {
  const registry = await verifier.loadRegistry();
  const fetchImpl = async () => { assert.fail('invalid registry must fail before a request'); };
  const missing = registry.filter(entry => entry.moduleId !== 'tradeflowkit');
  const unrelated = { ...registry[1], moduleId: 'fixture-extra', slug: 'fixture-extra', productionBaseUrl: 'https://fixture-extra.operatoros.net' };
  await assert.rejects(verifier.verifyProductionRuntime({ registry: [...missing, unrelated], fetchImpl }), /missing.*tradeflowkit/i);
  await assert.rejects(verifier.verifyProductionRuntime({ registry: [...registry, registry[1]], fetchImpl }), /duplicate.*tradeflowkit/i);
});
