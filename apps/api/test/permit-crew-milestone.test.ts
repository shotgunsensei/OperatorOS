import assert from 'node:assert/strict';
import test from 'node:test';
import {constructionContract} from '../src/lib/industry/construction.js';
const milestone=constructionContract.crew_milestone;
const initial={projectId:'f3afb930-3390-45e4-84a3-cb57da25cc22',crew:'Example glazing team',workArea:'West doors',
  start:'2026-12-15',due:'2026-12-18',blocker:'',completed:'',completionNote:'',proofRef:''};
const state=(status:string,data=initial)=>({status,data:milestone.parse(data)});
test('crew milestone moves from schedule to blocked, resumed, and completed',()=>{
  const scheduled=state('scheduled');
  assert.doesNotThrow(()=>milestone.validateState(scheduled,undefined));
  assert.equal(milestone.managerWriteOnly,true);
  assert.deepEqual(milestone.parent,{kind:'project',field:'projectId'});
  const cause='Waiting for the shipment';
  const blocked=state('blocked',{...initial,blocker:cause});
  assert.doesNotThrow(()=>milestone.validateState(blocked,scheduled));
  assert.throws(()=>milestone.validateState(state('in_progress'),blocked),/last hold reason/);
  const started=state('in_progress',{...initial,blocker:cause});
  assert.doesNotThrow(()=>milestone.validateState(started,blocked));
  const done=state('complete',{...initial,blocker:cause,completed:'2026-12-18',completionNote:'Both doors installed',proofRef:'SYN-PROOF'});
  assert.doesNotThrow(()=>milestone.validateState(done,started));
  assert.throws(()=>milestone.validateState(done,done),/locked/);
});
test('dispatch rejects invalid date ranges and premature evidence and preserves plan after dispatch',()=>{
  assert.throws(()=>milestone.validateState(state('scheduled',{...initial,due:'2026-12-14'}),undefined),/before/);
  assert.throws(()=>milestone.validateState(state('scheduled',{...initial,completionNote:'Too soon'}),undefined),/only when completing/);
  assert.throws(()=>milestone.validateState(state('blocked'),state('scheduled')),/hold reason/);
  const started=state('in_progress');
  assert.throws(()=>milestone.validateState(state('in_progress',{...initial,crew:'Unexpected crew'}),started),/cannot be overwritten/);
  assert.throws(()=>milestone.validateState(state('complete',{...initial,completed:'2026-12-18',completionNote:'No proof'}),started),/proof reference/);
});
test('crew commitments expose only the selected job and retain completion proof in turnover',async()=>{
  const {projectSource,turnoverPacket}=await import('../../web/src/components/industry/field-service-reports.js');
  const base={tenantId:'first',status:'complete',version:1,updatedAt:'2026-12-20T00:00:00Z'};
  const project={...base,id:initial.projectId,kind:'project',title:'Synthetic job',data:{}};
  const record={...base,id:'milestone',kind:'crew_milestone',title:'West door installation',data:{
    ...initial,completed:'2026-12-18',completionNote:'Both doors installed',proofRef:'SYN-PROOF',
  }};
  const records=[record,{...record,id:'other',tenantId:'neighbor',title:'Neighbor hidden'},{...record,id:'another',data:{...record.data,projectId:'another'},title:'Different job hidden'}];
  assert.deepEqual(projectSource(project,records).milestones,[record]);
  const packet=turnoverPacket(project,records,'2026-12-21T00:00:00Z');
  assert.match(packet,/West door installation.*Finished: 2026-12-18.*Proof: SYN-PROOF/);
  assert.doesNotMatch(packet,/hidden/);
});
