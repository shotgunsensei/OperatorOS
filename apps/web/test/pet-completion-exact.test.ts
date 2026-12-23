import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmsPetCompletion} from '../src/components/industry/pet-completion-exact.ts';
const visit={id:'visit',tenantId:'tenant',kind:'service_booking',title:'Walk',version:2,status:'arrived',
 data:{petId:'pet',date:'2027-06-06',startTime:'10:00',duration:30,staff:'Staff',location:'Site',packageId:'pack'}};
const entered={followUp:'None needed',ownerHomework:'Practice',careOutcome:'as_planned',ownerSummary:'Good walk',shareCareChecklist:false};
const saved={...visit,version:3,status:'completed',data:{...visit.data,...entered}};
test('completion accepts only the exact arrived visit and submitted care/report values',()=>{
 assert.equal(confirmsPetCompletion(visit,entered,saved),true);
 for(const bad of [{...saved,id:'other'},{...saved,tenantId:'other'},{...saved,version:2},{...saved,status:'arrived'},
 {...saved,data:{...saved.data,petId:'other'}},{...saved,data:{...saved.data,packageId:null}},
 {...saved,data:{...saved.data,ownerSummary:'Wrong'}},{...saved,data:{...saved.data,shareCareChecklist:true}}])
 assert.equal(confirmsPetCompletion(visit,entered,bad),false);
});
test('unrequested owner sharing or material may not appear in a completion receipt',()=>{
 const privateOnly={followUp:'None needed',ownerHomework:''};
 const exact={...visit,version:3,status:'completed',data:{...visit.data,...privateOnly}};
 assert.equal(confirmsPetCompletion(visit,privateOnly,exact),true);
 assert.equal(confirmsPetCompletion(visit,privateOnly,{...exact,data:{...exact.data,ownerSummary:'Unapproved share'}}),false);
 assert.equal(confirmsPetCompletion(visit,privateOnly,{...exact,data:{...exact.data,homeworkEditionId:'other'}}),false);
 assert.equal(confirmsPetCompletion(visit,privateOnly,{...exact,data:{...exact.data,shareCareChecklist:true}}),false);
});
