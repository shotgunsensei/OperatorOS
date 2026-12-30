import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNPM, run } from './lib/process.mjs';

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD_ROOT = join(REPOSITORY_ROOT, 'build', 'parity');

const planOnly = process.argv.includes('--plan');
const testEnv = { ...process.env, APP_ENV: 'test', NODE_ENV: 'test' };
const productionEnv = {
  ...process.env,
  APP_ENV: 'production',
  NODE_ENV: 'production',
  INTERNAL_API_URL: 'http://localhost:5001',
};
const syntaxPreflight = { id: 'source-transform-preflight', command: process.execPath, args: ['scripts/parity/check-release-source-syntax.mjs'] };
const steps = [
  { id: 'faultlinelab-source-catalog', command: PNPM, args: ['verify:faultlinelab:catalog'], env: process.env },
  { id: 'phase39-production-hardening', command: PNPM, args: ['verify:hardening:phase39'], env: testEnv },
  { id: 'parity-report', command: process.execPath, args: ['scripts/parity/report-parity.mjs'], env: process.env },
  { id: 'parity', command: PNPM, args: ['verify:parity'], env: process.env },
  { id: 'typecheck', command: PNPM, args: ['typecheck'], env: process.env },
  { id: 'lint', command: PNPM, args: ['lint'], env: process.env },
  { id: 'unit', command: PNPM, args: ['test:unit'], env: testEnv },
  { id: 'api', command: PNPM, args: ['test:api'], env: testEnv },
  { id: 'integration-apply-reapply', command: PNPM, args: ['test:integration'], env: testEnv },
  { id: 'production-build', command: PNPM, args: ['build:production'], env: productionEnv },
  { id: 'route-control-static', command: PNPM, args: ['test:route-integrity'], env: testEnv },
  { id: 'visual-contract-static', command: process.execPath, args: ['scripts/parity/verify-visual-contracts.mjs'], env: testEnv },
  { id: 'exact-host-visual-accessibility', command: process.execPath, args: ['scripts/parity/run-browser-tests.mjs', '--suite', 'all'], env: productionEnv },
  { id: 'production-preflight', command: process.execPath, args: ['scripts/production-env-preflight.mjs', '--core'], env: productionEnv },
];

if (planOnly) {
  process.stdout.write(`${JSON.stringify({ schemaVersion: 1, preflight: syntaxPreflight, steps: steps.map(({ id, command, args }) => ({ id, command, args })) }, null, 2)}\n`);
  process.exit(0);
}

mkdirSync(BUILD_ROOT, { recursive: true });
// This is only an early parse/transform prerequisite. Preserve the existing
// fourteen required evidence gates and all runtime/type/browser assertions.
const syntaxStartedAt = new Date().toISOString();
const syntaxStarted = Date.now();
process.stdout.write(`\n[verify:release] START ${syntaxPreflight.id}\n`);
let syntaxStatus = 1;
try { syntaxStatus = run(syntaxPreflight.command, syntaxPreflight.args, { cwd: REPOSITORY_ROOT, env: testEnv }); }
catch (error) { process.stderr.write(`[verify:release] Syntax preflight could not start: ${error instanceof Error ? error.message : 'unknown error'}\n`); }
const preflight = { id: syntaxPreflight.id, status: syntaxStatus === 0 ? 'PASS' : 'FAIL', exitCode: syntaxStatus, startedAt: syntaxStartedAt, durationMs: Date.now() - syntaxStarted };
process.stdout.write(`[verify:release] ${preflight.status} ${preflight.id} (${preflight.durationMs}ms)\n`);
if (syntaxStatus !== 0) {
  writeFileSync(join(BUILD_ROOT, 'release-gate-results.json'), `${JSON.stringify({ schemaVersion: 1, complete: false, passed: 0, failed: 1, results: [], preflight, stoppedAfter: preflight.id, notRun: steps.map(({ id }) => id) }, null, 2)}\n`, 'utf8');
  process.stderr.write('[verify:release] No expensive qualification gate ran after failed source preflight.\n');
  process.exit(1);
}

const results = [];
let stoppedAfter = null;
// A failed prerequisite makes any release impossible. Preserve its report
// instead of commissioning the expensive browser/DB lanes for a known-red candidate.
const prerequisites = new Set([
  'faultlinelab-source-catalog', 'phase39-production-hardening', 'parity-report', 'parity',
  'typecheck', 'lint', 'unit', 'api', 'integration-apply-reapply', 'production-build',
  'route-control-static', 'visual-contract-static',
]);

for (const step of steps) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  process.stdout.write(`\n[verify:release] START ${step.id}\n`);
  const status = run(step.command, step.args, { cwd: REPOSITORY_ROOT, env: step.env });
  const result = {
    id: step.id,
    status: status === 0 ? 'PASS' : 'FAIL',
    exitCode: status,
    startedAt,
    durationMs: Date.now() - started,
  };
  results.push(result);
  if (status !== 0 && prerequisites.has(step.id)) stoppedAfter = step.id;
  const report = {
    schemaVersion: 1,
    complete: results.length === steps.length,
    passed: results.filter((entry) => entry.status === 'PASS').length,
    failed: results.filter((entry) => entry.status === 'FAIL').length,
    results,
    preflight,
    ...(stoppedAfter ? { stoppedAfter, notRun: steps.slice(results.length).map(({ id }) => id) } : {}),
  };
  writeFileSync(join(BUILD_ROOT, 'release-gate-results.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`[verify:release] ${result.status} ${step.id} (${result.durationMs}ms)\n`);
  if (stoppedAfter) {
    process.stdout.write(`[verify:release] Stopped after failed prerequisite ${stoppedAfter}; remaining checks not run.\n`);
    break;
  }
}
const failed = results.filter((result) => result.status === 'FAIL');
process.stdout.write(`${JSON.stringify({ steps: results.length, passed: results.length - failed.length, failed: failed.length, failedSteps: failed.map((result) => result.id), artifact: 'build/parity/release-gate-results.json' }, null, 2)}\n`);
if (failed.length > 0) process.exitCode = 1;
