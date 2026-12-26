import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Routing is not release qualification. A deferred standalone draft must remain
// non-green under the existing required verify-release job; GitHub treats a
// skipped job as successful, so do not use a job-level draft condition.
export function classifyReleaseQualification(event, payload, ref = '') {
  if (event === 'workflow_dispatch') return { route: 'full', reason: 'Explicit full qualification' };
  if (event === 'push') {
    return ref === 'refs/heads/main' ? { route: 'full', reason: 'Main push' } : { route: 'invalid', reason: 'Unexpected push ref' };
  }
  if (event !== 'pull_request') return { route: 'invalid', reason: 'Unknown qualification trigger' };
  const pr = payload?.pull_request;
  const head = pr?.head?.ref;
  const base = pr?.base?.ref;
  if (typeof pr?.draft !== 'boolean' || typeof head !== 'string' || !head.trim() || typeof base !== 'string' || !base.trim()) {
    return { route: 'invalid', reason: 'Missing pull-request qualification metadata' };
  }
  if (!pr.draft || base === 'main' || head.startsWith('integration/') || head.startsWith('stage/')) {
    return { route: 'full', reason: 'Integrated, staged, main-targeting, or ready-for-review PR' };
  }
  return { route: 'deferred', reason: 'Independent draft topic; full evidence belongs to the integrated candidate' };
}

export function runReleaseQualificationRoute(environment = process.env, {
  readEvent = path => JSON.parse(readFileSync(path, 'utf8')),
  log = console.log,
} = {}) {
  let payload;
  try {
    if (!environment.GITHUB_EVENT_PATH) throw new Error('Missing GitHub event path');
    payload = readEvent(environment.GITHUB_EVENT_PATH);
  } catch {
    log('::error title=Release qualification metadata missing::Not qualified. Unable to read the GitHub event.');
    return 1;
  }
  const decision = classifyReleaseQualification(environment.GITHUB_EVENT_NAME, payload, environment.GITHUB_REF);
  if (decision.route === 'full') {
    log('Full gate required. Routing alone is not passing release evidence.');
    return 0;
  }
  if (decision.route === 'deferred') {
    log('::notice title=Release qualification intentionally deferred::Not qualified: standalone draft. Run the complete gate on the integrated or staged candidate, or when this PR is ready for review.');
  } else {
    log('::error title=Unknown release qualification route::Not qualified. Unexpected or incomplete event metadata.');
  }
  // Nonzero is intentional: this is NOT a release pass or a skipped success.
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runReleaseQualificationRoute();
}
