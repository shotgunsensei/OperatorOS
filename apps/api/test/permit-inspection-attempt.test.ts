import assert from 'node:assert/strict';
import test from 'node:test';
import { constructionContract } from '../src/lib/industry/construction.js';

const fixture={
  inspectionId:'f3afb930-3390-45e4-84a3-cb57da25cc22',
  occurred:'2026-12-10', inspector:'Example county inspector', outcome:'corrections_required',
  findings:'Install a door closer.', correctionDue:'2026-12-18', reference:'SYNTHETIC-001',
};
const attempt=constructionContract.inspection_attempt;
const state=(input:unknown)=>({status:'recorded',data:attempt.parse(input)});
test('inspection failure and later passing reinspection are separate immutable records',()=>{
  const first=state(fixture);
  const second=state({...fixture,occurred:'2026-12-19',outcome:'passed',findings:'Door closer passed.',correctionDue:''});
  assert.doesNotThrow(()=>attempt.validateState(first,undefined));
  assert.doesNotThrow(()=>attempt.validateState(second,undefined));
  assert.throws(()=>attempt.validateState(second,first),/cannot be edited/);
  assert.equal(first.data.findings,'Install a door closer.');
  assert.deepEqual(attempt.parent,{kind:'inspection',field:'inspectionId'});
});
test('corrections need a valid non-earlier deadline and passing records cannot retain one',()=>{
  assert.throws(()=>attempt.validateState(state({...fixture,correctionDue:''}),undefined),/deadline/);
  assert.throws(()=>attempt.validateState(state({...fixture,correctionDue:'2026-12-09'}),undefined),/deadline/);
  assert.throws(()=>attempt.validateState(state({...fixture,outcome:'passed'}),undefined),/Clear/);
  assert.throws(()=>state({...fixture,occurred:'2026-02-30'}),/FIELDS_INVALID/);
});
test('inspection attempts reject unsafe or incomplete imports',()=>{
  assert.throws(()=>state({...fixture,inspectionId:'foreign-site-label'}),/FIELDS_INVALID/);
  assert.throws(()=>state({...fixture,findings:'   '}),/FIELDS_INVALID/);
  assert.throws(()=>state({...fixture,status:'issued'}),/FIELDS_INVALID/);
});

test('turnover includes only the selected project and tenant’s attempt timeline',async()=>{
  const { projectSource, turnoverPacket }=await import('../../web/src/components/industry/field-service-reports.js');
  const row=(id:string,kind:string,data:Record<string,string>,tenantId='tenant1')=>({
    id,kind,data,tenantId,title:id,version:1,updatedAt:'2026-12-19T12:00:00Z',status:'recorded',
  });
  const project=row('one','project',{}),permit=row('permit','permit',{projectId:'one'});
  const inspection=row('inspection','inspection',{permitId:'permit'});
  const failed=row('first attempt','inspection_attempt',{...fixture,inspectionId:'inspection'});
  const passed=row('second attempt','inspection_attempt',{...fixture,inspectionId:'inspection',occurred:'2026-12-19',outcome:'passed',correctionDue:'',findings:'Completed correction.'});
  const foreign=row('sentinel foreign tenant','inspection_attempt',{...fixture,inspectionId:'inspection'},'tenant2');
  const other=row('sentinel other inspection','inspection_attempt',{...fixture,inspectionId:'other'});
  const records=[passed,foreign,other,inspection,project,failed,permit];
  assert.deepEqual(projectSource(project,records).attempts.map(a=>a.id),[failed.id,passed.id]);
  const packet=turnoverPacket(project,records,'2026-12-19T12:00:00Z');
  assert.match(packet,/corrections required.*Corrections due: 2026-12-18/);
  assert.match(packet,/second attempt.*passed/);
  assert.doesNotMatch(packet,/sentinel/);
});

test('correction queue uses latest immutable visit and tenant-qualified inspection identity',async()=>{
  const {outstandingInspectionCorrections}=await import('../../web/src/components/industry/field-service-reports.js');
  const row=(id:string,tenantId:string,occurred:string,outcome:string,correctionDue:string,updatedAt='2026-12-20T12:00:00Z')=>({
    id,tenantId,kind:'inspection_attempt',title:id,status:'recorded',version:1,updatedAt,data:{inspectionId:'same-id',occurred,outcome,correctionDue},
  });
  const earlier=row('a','first','2026-12-10','corrections_required','2026-12-18','2026-12-20T14:00:00Z');
  const passed=row('b','first','2026-12-20','passed','','2026-12-20T13:00:00Z');
  const laterSameDay=row('c','first','2026-12-20','corrections_required','2026-12-22','2026-12-20T15:00:00Z');
  const neighbor=row('d','second','2026-12-12','corrections_required','2026-12-19');
  assert.deepEqual(outstandingInspectionCorrections([passed,neighbor,earlier]).map(r=>r.id),['d']);
  assert.deepEqual(outstandingInspectionCorrections([passed,neighbor,earlier,laterSameDay]).map(r=>r.id),['d','c']);
});
