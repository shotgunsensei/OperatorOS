import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../src/lib/industry/consignment-payout.ts',import.meta.url),'utf8');
const guard=source.slice(source.indexOf('async function latestWorksheetStatement'),source.indexOf('async function currentOpenLines'));
test('worksheet and recording use the same closed-only archive and reject tied latest statements',()=>{
  assert.match(guard,/eq\(items.status,'closed'\)/);
  assert.match(guard,/where\(and\(\.\.\.statementLane,who,eq\(items.id/);
  assert.match(guard,/where\(and\(\.\.\.statementLane,who\)\)/);
  assert.match(guard,/\.limit\(2\)/);
  assert.match(guard,/latest\.through===next\.through/);
  assert.match(guard,/sourceDigest/);
  assert.equal((source.match(/await latestWorksheetStatement\(/g)||[]).length,2);
});
test('existing exact receipt replay precedes the current statement guard',()=>{
  const record=source.slice(source.indexOf('export async function recordConsignmentBatchPayout'));
  assert.ok(record.indexOf('return {record:prior,replay:true}')<record.indexOf('await latestWorksheetStatement'));
});
