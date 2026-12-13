import {mkdirSync, writeFileSync} from 'node:fs';
import {basename, dirname, resolve} from 'node:path';
import type {FullConfig, FullResult, Reporter, Suite} from '@playwright/test/reporter';
import {auditIndustryNativeProof} from '../../../scripts/parity/lib/industry-native-proof.mjs';

export default class IndustryNativeProofReporter implements Reporter {
  private suite: Suite | undefined;

  onBegin(_config: FullConfig, suite: Suite) {
    this.suite = suite;
  }

  async onEnd(result: FullResult): Promise<{status: FullResult['status']} | void> {
    const observed = (this.suite?.allTests() ?? []).map((test) => ({
      file: basename(test.location.file),
      title: test.title,
      expectedStatus: test.expectedStatus,
      outcome: test.outcome(),
      statuses: test.results.map(({status}) => status),
    }));
    const audit = auditIndustryNativeProof(observed);
    const output = resolve(process.cwd(), '../../build/parity/industry-native-proof-audit.json');
    mkdirSync(dirname(output), {recursive: true});
    writeFileSync(output, JSON.stringify({schemaVersion: 1, ...audit}, null, 2) + '\n');
    if (result.status === 'passed' && !audit.passed) return {status: 'failed'};
  }
}
