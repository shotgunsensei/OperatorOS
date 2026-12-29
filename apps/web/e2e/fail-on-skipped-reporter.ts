import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FullConfig, FullResult, Reporter, Suite } from '@playwright/test/reporter';

export default class FailOnSkippedReporter implements Reporter {
  private suite: Suite | undefined;

  onBegin(_config: FullConfig, suite: Suite): void {
    this.suite = suite;
  }

  async onEnd(result: FullResult): Promise<{ status: FullResult['status'] } | void> {
    const tests = this.suite?.allTests() ?? [];
    const skipped = tests
      .filter((test) => test.outcome() === 'skipped' || test.results.some((entry) => entry.status === 'skipped'))
      .map((test) => ({
        title: test.titlePath().join(' > '),
        file: test.location.file,
        line: test.location.line,
      }));
    const primary = process.env.OPERATOROS_FULL_BROWSER_GATE === '1';
    const firstPass = tests.filter(test => test.expectedStatus === 'passed' && test.outcome() === 'expected'
      && test.results.length === 1 && test.results[0].status === 'passed' && test.results[0].retry === 0).length;
    // Focused/deployed runs also use this reporter. Never let a later lane
    // replace the required primary inventory in the packaged evidence.
    const outcallTestLane = process.env.OPERATOROS_BROWSER_AUDIT_LANE === 'outcall-test-adapter';
    const auditName = outcallTestLane ? 'playwright-outcall-test-adapter-audit.json' : primary ? 'playwright-skip-audit.json' : 'playwright-secondary-skip-audit.json';
    const outputPath = resolve(process.cwd(), '../../build/parity', auditName);
    mkdirSync(resolve(outputPath, '..'), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify({
      schemaVersion: 1,
      policy: 'Every Playwright test selected by the Phase 21 release gate is required; a skipped result fails the run.',
      skipped,
      ...(primary ? { primary: { selected: tests.length, firstPass } } : {}),
    }, null, 2)}\n`);
    if (skipped.length > 0 || (primary && (tests.length === 0 || firstPass !== tests.length))) return { status: 'failed' };
    if (result.status === 'passed') return;
    return { status: result.status };
  }
}
