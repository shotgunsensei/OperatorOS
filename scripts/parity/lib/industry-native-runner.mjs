import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BUILD_ROOT, REPOSITORY_ROOT } from './compiler.mjs';
import { assertLocalBrowserTestEnvironment } from './database.mjs';
import { auditIndustryNativeProof, industryNativeProofGroups } from './industry-native-proof.mjs';
import { runCaptured } from './process.mjs';

export async function runNativeProofs(browserEnv) {
  assertLocalBrowserTestEnvironment(browserEnv, { requireExactHosts: true });
  const run = randomUUID().replaceAll('-', '');
  const output = join(BUILD_ROOT, 'industry-native-proof-audit.json');
  mkdirSync(BUILD_ROOT, { recursive: true });
  rmSync(output, { force: true });
  const base = new URL(browserEnv.DATABASE_URL);
  const { Client } = createRequire(join(REPOSITORY_ROOT, 'apps/api/package.json'))('pg');
  const control = new Client({ connectionString: base.href });
  await control.connect();
  const observed = [];
  const completed = [];
  let failed = false;
  try {
    const { rows: [scope] } = await control.query("SELECT current_database() AS db, host(inet_server_addr()) AS ip, inet_server_port() AS port, current_user AS usr");
    if (scope?.db !== decodeURIComponent(base.pathname.slice(1)) || scope?.usr !== decodeURIComponent(base.username)
      || !['127.0.0.1', '::1'].includes(scope?.ip) || scope?.port !== Number(base.port || 5432)) {
      throw new Error('Native proof requires an exact guarded loopback database listener');
    }
    for (const [index, {id}] of industryNativeProofGroups.entries()) {
      // Identifiers derive exclusively from the local random run ID and ordinal.
      const name = 'operatoros_native_test_' + run + '_' + (index + 1);
      const url = new URL(base);
      url.pathname = '/' + name;
      const env = { ...browserEnv, DATABASE_URL: url.href, OPERATOROS_NATIVE_PROOF_RUN: run };
      const witness = join(BUILD_ROOT, 'industry-native-proof-' + run + '-' + id + '.json');
      let owned = false;
      try {
        await control.query('CREATE DATABASE "' + name + '" TEMPLATE template0');
        owned = true;
        const schema = await runCaptured(process.execPath,
          ['--conditions=production', 'apps/api/dist/apps/api/src/scripts/database-release.js', '--apply'],
          { cwd: REPOSITORY_ROOT, env: { ...env, APP_ENV: 'production', NODE_ENV: 'production', OPERATOROS_DATABASE_RELEASE_MODE: 'apply' } });
        if (schema.status !== 0) throw new Error('Could not prepare disposable schema for native proof ' + id);
        const result = await runCaptured(process.execPath,
          ['scripts/parity/run-browser-tests.mjs','--suite','industry-native-proof-group','--proof-group',id],
          { cwd: REPOSITORY_ROOT, env });
        if (result.status !== 0) failed = true;
        const proof = JSON.parse(readFileSync(witness, 'utf8'));
        if (proof.run !== run || proof.group !== id || !Array.isArray(proof.observed)) throw new Error('Invalid native group witness');
        observed.push(...proof.observed);
        completed.push(id);
      } catch (error) {
        failed = true;
        console.error(error instanceof Error ? error.message : String(error));
      } finally {
        if (owned) {
          // No force termination and never target the caller's existing DB.
          try { await control.query('DROP DATABASE "' + name + '"'); }
          catch { failed = true; console.error('Could not clean up the disposable native proof database'); }
        }
      }
    }
  } finally {
    await control.end();
  }
  const audit = auditIndustryNativeProof(observed);
  const passed = !failed && completed.length === industryNativeProofGroups.length && audit.passed;
  writeFileSync(output, JSON.stringify({ schemaVersion: 2, groups: completed, ...audit, passed }, null, 2) + '\n');
  return passed ? 0 : 1;
}
