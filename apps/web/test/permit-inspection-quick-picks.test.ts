import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectionDateShortcuts, inspectionReasonShortcut } from '../src/components/industry/permit-inspection-quick-picks.ts';
test('calendar shortcuts use valid recorded date and skip weekend without claiming holiday availability',()=>{
 assert.deepEqual(inspectionDateShortcuts('2026-12-25'),{nextWeekday:'2026-12-28',oneWeek:'2027-01-01'});
 assert.deepEqual(inspectionDateShortcuts('2027-01-05'),{nextWeekday:'2027-01-06',oneWeek:'2027-01-12'});
 assert.equal(inspectionDateShortcuts('2026-02-30'),null);
});
test('reason shortcuts fill only blank draft and never overwrite operator notes',()=>{
 assert.equal(inspectionReasonShortcut('','Weather or site conditions'),'Weather or site conditions');
 assert.equal(inspectionReasonShortcut('  ','Crew availability'),'Crew availability');
 assert.equal(inspectionReasonShortcut('Keep my own evidence','Scheduling conflict'),'Keep my own evidence');
});
