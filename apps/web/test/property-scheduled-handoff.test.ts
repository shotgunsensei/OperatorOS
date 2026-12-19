import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {IndustryRecord} from '../src/lib/auth';
import {buildPropertyScheduledHandoff,formatPropertyScheduledHandoff} from '../src/components/industry/property-scheduled-handoff.ts';

const tenant='fictional-hoa',date='2026-12-06';
const fixture=(id:string,kind:string,status:string,data:IndustryRecord['data']):IndustryRecord=>
  ({id,kind,status,data,tenantId:tenant,title:'Private record',version:1,updatedAt:date+'T15:00:00Z'} as IndustryRecord);
const unit=(id:string,unitCode:string)=>fixture(id,'unit','active',{unitCode,propertyName:'Example Court'});
const visit=(id:string,unitId:string,dueDate:string,priority:string)=>fixture(id,'maintenance','scheduled',
  {unitId,dueDate,priority,category:'plumbing',scheduledDate:date,description:'Private access code',assignee:'Private worker'});

test('orders the redacted handoff by urgency then due day and prints the same plan',()=>{
  const rows=[unit('internal-a','A-1'),unit('internal-b','B-2'),unit('internal-z','Z-9'),
    visit('work-a','internal-a','2026-12-05','standard'),visit('work-z','internal-z','2026-12-08','urgent'),
    visit('work-b','internal-b','2026-12-07','urgent'),visit('work-p','internal-a','2026-12-01','planned')];
  const plan=buildPropertyScheduledHandoff(rows,tenant,date);
  assert.deepEqual(plan.lines,[
    'Example Court / B-2 | Plumbing | Urgent | Due 2026-12-07',
    'Example Court / Z-9 | Plumbing | Urgent | Due 2026-12-08',
    'Example Court / A-1 | Plumbing | Standard | Due 2026-12-05',
    'Example Court / A-1 | Plumbing | Planned | Due 2026-12-01',
  ]);
  assert.deepEqual(plan.priorities,{urgent:2,standard:1,planned:1});
  const output=formatPropertyScheduledHandoff(plan);
  assert.ok(output.includes('Urgent: 2 | Standard: 1 | Planned: 1'));
  assert.ok(output.includes(plan.lines.join('\n')));
  assert.doesNotMatch(output,/Private|internal-|work-|fictional-hoa/);
  assert.equal(buildPropertyScheduledHandoff([...rows].reverse(),tenant,date).pin,plan.pin);
  const change=rows.map(r=>r.id==='work-a'?{...r,data:{...r.data,priority:'urgent'}}:r);
  assert.notEqual(buildPropertyScheduledHandoff(change,tenant,date).pin,plan.pin);
});

test('does not prepare a partial handoff when the unit or the date cannot be verified',()=>{
  assert.throws(()=>buildPropertyScheduledHandoff([visit('item','absent','2026-12-05','standard')],tenant,date),/No partial handoff/);
  assert.throws(()=>buildPropertyScheduledHandoff([],tenant,'2026-02-30'),/valid work date/);
});
