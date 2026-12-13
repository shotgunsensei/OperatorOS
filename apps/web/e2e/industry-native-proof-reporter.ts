import {mkdirSync, writeFileSync} from 'node:fs';
import {basename, dirname, resolve} from 'node:path';
import type {FullConfig, FullResult, Reporter, Suite} from '@playwright/test/reporter';
import {auditIndustryNativeProof, nativeProofGroup} from '../../../scripts/parity/lib/industry-native-proof.mjs';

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
    const run = process.env.OPERATOROS_NATIVE_PROOF_RUN ?? '';
    const group = nativeProofGroup(process.env.OPERATOROS_NATIVE_PROOF_GROUP);
    if (!/^[a-f0-9]{32}$/.test(run)) throw new Error('Native proof reporter requires its disposable run ID');
    const audit = auditIndustryNativeProof(observed, group.cases);
    const output = resolve(process.cwd(), '../../build/parity/industry-native-proof-' + run + '-' + group.id + '.json');
    mkdirSync(dirname(output), {recursive: true});
    writeFileSync(output, JSON.stringify({schemaVersion: 2, run, group: group.id, observed, ...audit}, null, 2) + '\n');
    if (result.status === 'passed' && !audit.passed) return {status: 'failed'};
  }
}
