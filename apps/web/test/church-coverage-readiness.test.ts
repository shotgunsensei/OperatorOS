import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rosterReview,qualificationReview,coverageWorklistMatches} from '../src/components/industry/church-coverage-readiness.ts';
const row=(id:string,kind:string,status:string,data:Record<string,unknown>={},tenantId='t')=>({id,kind,status,data,tenantId});
const assigned=row('role','coverage','confirmed',{volunteerId:'person',qualificationCode:'AUDIO'});
const active=row('person','volunteer','active');
const window={from:'2027-01-01',through:'2027-01-02'};
test('a recorded confirmation cannot establish roster readiness for missing, duplicate, archived or foreign volunteers',()=>{
 assert.equal(rosterReview(assigned,[active],'t'),null);
 assert.match(rosterReview(assigned,[],'t')!,/roster/);
 assert.match(rosterReview(assigned,[active,active],'t')!,/roster/);
 assert.match(rosterReview(assigned,[{...active,status:'inactive'}],'t')!,/roster/);
 assert.match(rosterReview(assigned,[{...active,tenantId:'other'}],'t')!,/roster/);
 assert.match(rosterReview({...assigned,data:{volunteerId:''}},[active],'t')!,/roster/);
});
test('qualification evidence must cover the whole known window and current tenant; inaccessible or unknown scope is not readiness',()=>{
 const good=row('proof','volunteer_qualification','verified',{volunteerId:'person',code:'AUDIO',from:'2027-01-01',through:'2027-01-02'});
 assert.equal(qualificationReview('person','AUDIO',[good],'t',window,true),null);
 assert.match(qualificationReview('person','AUDIO',[good],'t',null,true)!,/window/);
 assert.match(qualificationReview('person','AUDIO',[good],'t',window,false)!,/Manager/);
 assert.match(qualificationReview('person','AUDIO',[{...good,tenantId:'other'}],'t',window,true)!,/qualification/);
 assert.match(qualificationReview('person','AUDIO',[{...good,data:{...good.data,through:'2027-01-01'}}],'t',window,true)!,/qualification/);
 assert.equal(qualificationReview('person','',[good],'t',null,false),null);
});
test('attention filter includes unconfirmed roles and previously confirmed roles requiring review',()=>{
 assert.equal(coverageWorklistMatches('confirmed',true,'attention'),true);
 assert.equal(coverageWorklistMatches('confirmed',false,'attention'),false);
 assert.equal(coverageWorklistMatches('assigned',false,'attention'),true);
 assert.equal(coverageWorklistMatches('open',false,'attention'),true);
 assert.equal(coverageWorklistMatches('confirmed',true,'confirmed'),true);
 assert.equal(coverageWorklistMatches('open',false,'confirmed'),false);
});

import {churchReadiness} from '../src/components/industry/field-service-reports.ts';
test('readiness download separates recorded confirmation from current review and does not claim clearance',()=>{
  const service={...row('svc','service','planned',{date:'2027-01-01',time:'10:00',location:'East'}),title:'Service',version:1,updatedAt:'2027-01-01T00:00:00Z'};
  const slot={...assigned,data:{...assigned.data,serviceId:'svc'},title:'Audio',version:1,updatedAt:service.updatedAt};
  const report=churchReadiness(service as never,[slot as never],service.updatedAt,new Map([['role',['Current active roster assignment could not be verified.']]]));
  assert.match(report,/Recorded role confirmations: 1\/1 confirmed/);
  assert.match(report,/1 assignment\(s\) need roster/);
  assert.match(report,/Review required: Current active roster assignment/);
  assert.match(churchReadiness(service as never,[slot as never],service.updatedAt),/Not evaluated in this copy/);
});
