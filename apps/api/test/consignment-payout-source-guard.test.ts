import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../src/lib/industry/consignment-payout.ts',import.meta.url),'utf8');
const guard=source.slice(source.indexOf('async function latestWorksheetStatement'),source.indexOf('async function currentOpenLines'));
test('worksheet, independent approval and recording use the same closed-only archive and reject tied latest statements',()=>{
  assert.match(guard,/eq\(items.status,'closed'\)/);
  assert.match(guard,/where\(and\(\.\.\.statementLane,who,eq\(items.id/);
  assert.match(guard,/where\(and\(\.\.\.statementLane,who\)\)/);
  assert.match(guard,/\.limit\(2\)/);
  assert.match(guard,/latest\.through===next\.through/);
  assert.match(guard,/sourceDigest/);
  const prepare=source.slice(source.indexOf('export async function createConsignmentPayoutWorksheet'),source.indexOf('async function exactApprovalWorksheet'));
  const review=source.slice(source.indexOf('async function exactApprovalWorksheet'),source.indexOf('export async function recordPayoutApprovalRequest'));
  const request=source.slice(source.indexOf('export async function recordPayoutApprovalRequest'),source.indexOf('export async function recordPayoutApprovalDecision'));
  const decision=source.slice(source.indexOf('export async function recordPayoutApprovalDecision'),source.indexOf('export async function recordConsignmentBatchPayout'));
  const record=source.slice(source.indexOf('export async function recordConsignmentBatchPayout'));
  for(const use of [prepare,review,record]){
    assert.match(use,/await latestWorksheetStatement\(/);
    assert.ok(use.indexOf('await latestWorksheetStatement')<use.indexOf('await currentOpenLines'));
  }
  for(const use of [request,decision]){
    assert.match(use,/await exactApprovalWorksheet\(/);
    assert.ok(use.indexOf('await exactApprovalWorksheet')<use.indexOf('await tx.insert'));
  }
  assert.equal((source.match(/await latestWorksheetStatement\(/g)||[]).length,3);
});
test('existing exact receipt replay precedes the current statement guard',()=>{
  const record=source.slice(source.indexOf('export async function recordConsignmentBatchPayout'));
  assert.ok(record.indexOf('return {record:prior,replay:true}')<record.indexOf('await latestWorksheetStatement'));
});
