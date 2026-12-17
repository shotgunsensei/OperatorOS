import assert from 'node:assert/strict';
import test from 'node:test';
import {constructionContract} from '../src/lib/industry/construction.js';

const visit=constructionContract.warranty_visit;
const base={claimId:'f3afb930-3390-45e4-84a3-cb57da25cc22',appointment:'2026-12-14',
  assignee:'Example field team',arrival:'',completed:'',summary:'',evidence:''};
const state=(status:string, data=base)=>({status,data:visit.parse(data)});
const verify=(status:string,data=base)=>visit.validateState(state(status,data),undefined);

test('claim to dispatch, arrival and repair evidence remains immutable after completion',()=>{
  const assigned=state('assigned'),arrived=state('arrived',{...base,arrival:'2026-12-14'});
  assert.doesNotThrow(()=>visit.validateState(assigned,undefined));
  assert.doesNotThrow(()=>visit.validateState(arrived,assigned));
  const complete=state('completed',{...base,arrival:'2026-12-14',completed:'2026-12-15',
    summary:'Replaced failed latch',evidence:'Anonymized repair report SYN-004'});
  assert.doesNotThrow(()=>visit.validateState(complete,arrived));
  assert.throws(()=>visit.validateState(state('completed',{...base,arrival:'2026-12-14',completed:'2026-12-15',
    summary:'Rewritten notes',evidence:'SYN-005'}),complete),/immutable/);
  assert.throws(()=>visit.validateState(state('arrived',{...base,arrival:'2026-12-14',assignee:'Another person'}),arrived),/cannot be changed/);
  assert.deepEqual(visit.parent,{kind:'warranty',field:'claimId'});
  assert.deepEqual(visit.transitions.assigned,['arrived']);
});
test('dispatch rejects premature or unsupported visit records',()=>{
  assert.throws(()=>verify('assigned',{...base,arrival:'2026-12-14'}),/after dispatch/);
  assert.throws(()=>verify('arrived',{...base,arrival:'2026-12-13'}),/on or after/);
  assert.throws(()=>verify('arrived',{...base,arrival:'2026-12-14',summary:'Too early'}),/when completing/);
  assert.throws(()=>verify('completed',{...base,arrival:'2026-12-14',completed:'2026-12-13',summary:'Done',evidence:'SYN-001'}),/completion date/);
  assert.throws(()=>verify('completed',{...base,arrival:'2026-12-14',completed:'2026-12-15',summary:'No verification'}),/evidence reference/);
});
test('the export retains repair evidence and excludes cross-job and cross-tenant visits',async()=>{
  const {projectSource,turnoverPacket}=await import('../../web/src/components/industry/field-service-reports.js');
  const row=(id:string,kind:string,data:Record<string,string>,tenantId='first')=>({
    id,kind,data,tenantId,title:id,status:'recorded',version:1,updatedAt:'2026-12-15T16:00:00Z',
  });
  const job=row('test job','project',{}),claim=row('test claim','warranty',{projectId:job.id});
  const completed={...row('Repaired','warranty_visit',{...base,claimId:claim.id,arrival:'2026-12-14',
    completed:'2026-12-15',summary:'Door latch repaired',evidence:'SYN-009'}),status:'completed'};
  const crossTenant=row('Hidden neighbor','warranty_visit',{...base,claimId:claim.id},'second');
  const crossJob=row('Hidden unrelated','warranty_visit',{...base,claimId:'other'});
  const records=[job,claim,completed,crossTenant,crossJob];
  assert.deepEqual(projectSource(job,records).visits,[completed]);
  const report=turnoverPacket(job,records,'2026-12-15T16:00:00Z');
  assert.match(report,/Appointment: 2026-12-14.*Completion: 2026-12-15.*Evidence: SYN-009/);
  assert.doesNotMatch(report,/Hidden/);
});
