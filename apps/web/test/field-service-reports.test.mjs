import test from 'node:test';
import assert from 'node:assert/strict';
import { churchReadiness, churchAfterActionHandoff, projectSource, turnoverPacket, receiptPerson, termIncludes } from '../src/components/industry/field-service-reports.ts';
const row = (kind,id,title,data,status='recorded',tenantId='parish') => ({kind,id,title,data,status,tenantId,version:1,updatedAt:'2027-01-01T12:00:00.000Z'});

test('service export identifies unfilled roles and shows who replaced whom, not just final names', () => {
  const service = row('service','s','Early service',{date:'2027-02-21',time:'08:00',location:'Chapel',handoff:'Side entrance'});
  const role = row('coverage','r','Usher',{serviceId:'s',assignment:'Lee',handoff:'Door 2'},'assigned');
  const history = row('coverage_receipt','h','Usher',{serviceId:'s',coverageId:'r',previous:'Pat',replacement:'Lee',fromStatus:'confirmed',toStatus:'assigned',version:4});
  const other = row('coverage','hidden','Do not leak',{serviceId:'s'},'open','other');
  const report = churchReadiness(service,[service,role,history,other],'2027-02-20T17:00Z');
  assert.match(report,/0\/1 confirmed/); assert.match(report,/Pat\) -> assigned \(Lee/);
  assert.match(report,/2027-02-21 at 08:00/); assert.doesNotMatch(report,/Do not leak/);
  assert.match(churchReadiness(service,[], 'now'),/coverage unknown/);
  const homonyms = row('coverage_receipt','r2','Usher',{previous:'Lee',replacement:'Lee',previousVolunteerId:'alpha-11335577',replacementVolunteerId:'beta-22446688'});
  assert.notEqual(receiptPerson(homonyms,'previous'),receiptPerson(homonyms,'replacement'));
  const cue = row('service_cue','c','Open side door',{serviceId:'s',time:'07:50',owner:'Jo',instruction:'Welcome families.'},'done');
  assert.match(churchReadiness(service,[cue],'now'),/07:50 \| Open side door \| done \| Jo/);
});

test('warranty provenance and a printable turnover packet use only matching project and tenant across several relations', () => {
  const p = row('project','p','Mill',{site:'West Wing',owner:'Lead',targetDate:'2027-02-01'},'active');
  const permit = row('permit','permit','Mechanical',{projectId:'p',number:'B-20',authority:'Town'},'issued');
  const i = row('inspection','inspection','Fire test',{permitId:'permit',date:'2027-01-10',inspector:'AHJ',result:'Passed on follow-up'},'passed');
  const e = row('inspection_evidence','e','Door closer',{inspectionId:'inspection',observed:'2027-01-03',category:'photo_reference',reference:'IMG-119',observation:'Closer failed to latch initially'});
  const c = row('closeout','hand','Keys',{projectId:'p',signedBy:'Pat Owner',due:'2027-02-01'},'signed');
  const w = row('warranty','w','Callback',{projectId:'p',reported:'2027-06-01',contact:'Office'},'reported');
  const hidden = [row('permit','not-p','Other',{projectId:'other'}),row('inspection','no-i','Other inspection',{permitId:'not-p'}),row('inspection_evidence','other-e','Hidden evidence',{inspectionId:'no-i'}),row('inspection_evidence','foreign','Off tenant',{inspectionId:'inspection'},'recorded','different')];
  const term=row('warranty_term','term','Closer coverage',{projectId:'p',starts:'2027-02-01',expires:'2028-02-01',provider:'Doors',reference:'BINDER-3',terms:'See exclusions.'});
  assert.equal(termIncludes(term,'2028-02-01'),true); assert.equal(termIncludes(term,'2028-02-02'),false);
  const records = [p,permit,i,e,c,w,term,...hidden];
  const packet = turnoverPacket(p,records,'2027-07-01T12:00Z');
  assert.deepEqual(projectSource(p,records).evidence.map(item => item.id),['e']);
  for (const term of ['B-20','IMG-119','Closer failed to latch initially','Passed on follow-up','Pat Owner','Callback','2027-07-01T12:00Z']) assert.ok(packet.includes(term));
  assert.doesNotMatch(packet,/Hidden evidence|Off tenant|Other inspection/);
  assert.match(packet,/BINDER-3/);
});

test('after-action handoff pins exact held-service blockers without exposing staff details or claiming readiness', () => {
  const service=row('service','service-a','Service A',{},'completed');
  const packet=row('service_after_action','note-a','After action',{serviceId:service.id,summary:'Normal operation',followUp:'Review next week'});
  const blocker=(id,status,serviceId=service.id,tenantId=service.tenantId)=>({...row('service_blocker',id,'PRIVATE TITLE',{
    serviceId,due:'2027-01-05',owner:'PRIVATE OWNER',detail:'PRIVATE DETAIL',decision:'PRIVATE DECISION'
  },status,tenantId),version:7});
  const open=blocker('open-a','open'),exception=blocker('exception-a','exception'),resolved=blocker('resolved-a','resolved');
  const hidden=[blocker('other-service','open','service-b'),blocker('other-tenant','open',service.id,'two')];
  const report=churchAfterActionHandoff(service,packet,[...hidden,open,exception,resolved]);
  assert.match(report,/Service reference: service-a v1/);
  assert.match(report,/open-a v7 \| Due: 2027-01-05 \| Open \(review needed; not clearance\)/);
  assert.match(report,/exception-a v7 .*Manager exception \(not resolved\)/);
  assert.match(report,/resolved-a v7 .*Resolved/);
  assert.doesNotMatch(report,/PRIVATE|other-service|other-tenant/);
  assert.match(churchAfterActionHandoff(service,packet,[...hidden,open,open]),/Exact readiness references unavailable/);
  assert.doesNotMatch(churchAfterActionHandoff(service,packet,[open,open]),/open-a v7/);
  assert.match(churchAfterActionHandoff(service,packet,[{...open,data:{...open.data,due:'2027-02-30'}}]),/Exact readiness references unavailable/);
  assert.match(churchAfterActionHandoff(service,packet,hidden),/does not establish readiness/);
  assert.equal(churchAfterActionHandoff({...service,status:'planned'},packet,[open]),null);
  assert.equal(churchAfterActionHandoff(service,{...packet,tenantId:'two'},[open]),null);
});
