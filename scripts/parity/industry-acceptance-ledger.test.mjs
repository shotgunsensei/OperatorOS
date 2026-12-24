import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditIndustryAcceptanceLedger, compareIndustryAcceptanceLedgers } from './lib/industry-acceptance-ledger.mjs';

const source = readFileSync(new URL('../../docs/INDUSTRY_COMPETITOR_ACCEPTANCE.md', import.meta.url), 'utf8');
test('the ledger retains every approved workflow and reconciles all six status summaries', () => {
  const report = auditIndustryAcceptanceLedger(source);
  assert.deepEqual(report.errors, []);
  assert.equal(report.approvedWorkflows, 108);
  assert.equal(report.totals.total, 108);
  assert.equal(report.releaseReadiness, 'not-evaluated-by-scope-audit');
  assert.deepEqual(Object.values(report.modules).map(({ total }) => total), [17, 18, 18, 18, 19, 18]);
});
test('a duplicate or unapproved substitution cannot camouflage missing workflow IDs', () => {
  const result = auditIndustryAcceptanceLedger(source.replace('| PW-10 |', '| PW-09 |').replace('| CH-16 |', '| CH-90 |'));
  assert.ok(result.errors.includes('Duplicate workflow ID: PW-09'));
  assert.ok(result.errors.includes('Missing approved workflow: PW-10'));
  assert.ok(result.errors.includes('Missing approved workflow: CH-16'));
  assert.ok(result.errors.includes('Unapproved workflow ID: CH-90'));
});
test('the module label and totals must match the rows even when the overall count stays 108', () => {
  const result = auditIndustryAcceptanceLedger(source.replace('## Food Truck Ops', '## Church Ops'));
  assert.equal(result.totals.total, 108);
  assert.ok(result.errors.includes('FT-01 is outside its approved module section'));
  assert.ok(result.errors.includes('Duplicate section: Church Ops'));
  const alteredCounts = source.replace(/^\| Consignment \| \d+ \|/mu, '| Consignment | 99 |');
  assert.ok(auditIndustryAcceptanceLedger(alteredCounts).errors.includes('Summary does not match the evidence rows: Consignment'));
});
test('marketing completion or a status without evidence is not a draft status', () => {
  const article = source.replace(/^(\| PET-05 \| [^|]+\|).*$/mu, '$1 **Shipped**. |');
  const result = auditIndustryAcceptanceLedger(article);
  assert.ok(result.errors.includes('PET-05 needs one approved status and a nonempty evidence statement'));
  assert.ok(result.errors.includes('Summary does not match the evidence rows: Pet Service Business Manager'));
});

test('reordering approved IDs cannot bypass the established review sequence', () => {
  const before = source.split('\n');
  const first = before.findIndex(line => line.startsWith('| FT-01 |'));
  const second = before.findIndex(line => line.startsWith('| FT-02 |'));
  assert.ok(first >= 0 && second > first);
  [before[first], before[second]] = [before[second], before[first]];
  const result = auditIndustryAcceptanceLedger(before.join('\n'));
  assert.equal(result.totals.total, 108);
  assert.ok(result.errors.includes('Approved workflow rows are out of order: Food Truck Ops'));
});

test('summarizes missing and gated workflow IDs without upgrading status', () => {
  const report=auditIndustryAcceptanceLedger(source);
  const missingRows = source.split('\n')
    .map(line => /^\| ((?:FT|CS|CH|PW|HOA|PET)-\d{2}) \| [^|]+\| \*\*Not evidenced\*\*/u.exec(line))
    .filter(Boolean).map(match => match[1]);
  assert.deepEqual(report.workflowIdsByStatus.notEvidenced, missingRows);
  assert.equal(report.workflowIdsByStatus.notEvidenced.length, report.totals.notEvidenced);
  assert.equal(report.workflowIdsByStatus.providerPilotGate.length,report.totals.providerPilotGate);
  assert.equal(report.workflowIdsByStatus.partial.length,report.totals.partial);
  assert.equal(report.releaseReadiness,'not-evaluated-by-scope-audit');
});

test('distinguishes new evidence from an unchanged acceptance classification', () => {
  const row=/^(\| CH-16 \|.+?) \|$/mu;
  assert.match(source,row,'The approved CH-16 evidence row must be present');
  const syntheticEvidence=source.replace(row,'$1 Test-only observation does not change the workflow classification. |');
  assert.notEqual(syntheticEvidence,source);
  const result=compareIndustryAcceptanceLedgers(source,syntheticEvidence);
  assert.deepEqual(result,{errors:[],statusChanges:[],evidenceChanges:['CH-16']});
});

test('refuses to compare against an incomplete or structurally invalid snapshot', () => {
  const corrupt=source.replace(/^\| FT-01 \|.*\n/mu,'');
  const r=compareIndustryAcceptanceLedgers(corrupt,source);
  assert.ok(r.errors.includes('Baseline: Missing approved workflow: FT-01'));
  assert.deepEqual(r.statusChanges,[]);
  assert.deepEqual(r.evidenceChanges,[]);
});

test('an asserted status change appears separately even when ledger totals are reconciled', () => {
  const stateLabels = ['Verified draft', 'Partial', 'Not evidenced', 'Provider/pilot gate'];
  const stateKeys = ['verifiedDraft', 'partial', 'notEvidenced', 'providerPilotGate'];
  const original = source.split('\n').find(line => line.startsWith('| CH-16 |'));
  assert.ok(original, 'The approved fixture row must exist');
  const oldState = stateLabels.findIndex(label => original.includes('**' + label + '**'));
  assert.ok(oldState >= 0);
  const newState = oldState === 1 ? 2 : 1;
  const lines = source.split('\n').map(line => {
    if (line === original) return line.replace('**' + stateLabels[oldState] + '**', '**' + stateLabels[newState] + '**');
    if (!line.startsWith('| Church Ops |') && !line.startsWith('| **Total** |')) return line;
    const cells = line.split('|');
    cells[oldState + 2] = ' ' + (Number(cells[oldState + 2]) - 1) + ' ';
    cells[newState + 2] = ' ' + (Number(cells[newState + 2]) + 1) + ' ';
    return cells.join('|');
  });
  assert.deepEqual(compareIndustryAcceptanceLedgers(source, lines.join('\n')),
    { errors: [], statusChanges: [{ id: 'CH-16', from: stateKeys[oldState], to: stateKeys[newState] }], evidenceChanges: [] });
});
