import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

function runGate(t, failure=''){
  const root=mkdtempSync(join(tmpdir(),'operatoros-release-runner-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const runner=join(root,'scripts','parity');
  mkdirSync(join(runner,'lib'),{recursive:true});
  copyFileSync(new URL('./run-release-gate.mjs',import.meta.url),join(runner,'run-release-gate.mjs'));
  writeFileSync(join(runner,'lib','process.mjs'),`
    export const PNPM='fake-pnpm';
    export const run=(_command,args)=>args[0]===process.env.PARITY_TEST_FAILURE ? 7 : 0;
  `);
  const launch=(...args)=>spawnSync(process.execPath,[join(runner,'run-release-gate.mjs'),...args],
    {env:{PARITY_TEST_FAILURE:failure},encoding:'utf8'});
  const plan=JSON.parse(launch('--plan').stdout);
  const outcome=launch();
  assert.ifError(outcome.error);
  const report=JSON.parse(readFileSync(join(root,'build','parity','release-gate-results.json'),'utf8'));
  return {outcome,report,planned:plan.steps.map(step=>step.id)};
}

test('failed API prerequisite records the failure and never starts browser or other downstream gates',t=>{
  const {outcome,report,planned}=runGate(t,'test:api');
  assert.equal(outcome.status,1);
  const index=planned.indexOf('api');
  assert.ok(index>=0);
  assert.equal(report.stoppedAfter,'api');
  assert.equal(report.complete,false);
  assert.equal(report.failed,1);
  assert.deepEqual(report.results.map(result=>result.id),planned.slice(0,index+1));
  assert.equal(report.results.at(-1).exitCode,7);
  assert.deepEqual(report.notRun,planned.slice(index+1));
  assert.ok(report.notRun.includes('exact-host-visual-accessibility'));
  assert.doesNotMatch(outcome.stdout,/START exact-host-visual-accessibility/);
});

test('green release still runs all required checks in the same order',t=>{
  const {outcome,report,planned}=runGate(t);
  assert.equal(outcome.status,0);
  assert.equal(report.complete,true);
  assert.equal(report.passed,14);
  assert.equal(report.preflight.status,'PASS');
  assert.deepEqual(report.results.map(result=>result.id),planned);
  assert.equal('notRun' in report,false);
});

for (const [failure, gate] of [
  ['test:unit', 'unit'],
  ['typecheck', 'typecheck'],
  ['scripts/parity/verify-visual-contracts.mjs', 'visual-contract-static'],
  ['build:production', 'production-build'],
]) {
  test(`failed ${gate} prerequisite does not waste downstream release checks`,t=>{
    const {outcome,report,planned}=runGate(t,failure);
    const index=planned.indexOf(gate);
    assert.ok(index>=0);
    assert.equal(outcome.status,1);
    assert.equal(report.stoppedAfter,gate);
    assert.equal(report.complete,false);
    assert.equal(report.failed,1);
    assert.deepEqual(report.results.map(result=>result.id),planned.slice(0,index+1));
    assert.deepEqual(report.notRun,planned.slice(index+1));
    assert.ok(report.notRun.includes('exact-host-visual-accessibility'));
    assert.doesNotMatch(outcome.stdout,/START exact-host-visual-accessibility/);
  });
}

test('failed source transform prerequisite stops before all fourteen required qualification gates',t=>{
  const {outcome,report,planned}=runGate(t,'scripts/parity/check-release-source-syntax.mjs');
  assert.equal(outcome.status,1);
  assert.equal(report.stoppedAfter,'source-transform-preflight');
  assert.equal(report.complete,false);
  assert.equal(report.failed,1);
  assert.equal(report.preflight.exitCode,7);
  assert.deepEqual(report.results,[]);
  assert.deepEqual(report.notRun,planned);
  assert.doesNotMatch(outcome.stdout,/START faultlinelab-source-catalog|START api|START exact-host-visual-accessibility/);
});
