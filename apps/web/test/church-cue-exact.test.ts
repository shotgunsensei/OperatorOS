import assert from 'node:assert/strict';
import test from 'node:test';
import {currentChurchCue,confirmsChurchCue,confirmsNewChurchCue} from '../src/components/industry/church-cue-exact.ts';
const service={id:'service',tenantId:'tenant',version:3,status:'planned',kind:'service',title:'Sunday',data:{}};
const cue={id:'cue',tenantId:'tenant',version:1,status:'waiting',kind:'service_cue',title:'Welcome',data:{serviceId:'service',time:'10:00',owner:'Lead',instruction:'Cue welcome'}};
test('cue transition is scoped to exact active service, original cue revision and recorded lead/instructions',()=>{
 assert.equal(currentChurchCue(service,cue,cue,'tenant'),true);
 assert.equal(currentChurchCue({...service,status:'complete'},cue,cue,'tenant'),false);
 assert.equal(currentChurchCue(service,cue,{...cue,version:2},'tenant'),false);
 assert.equal(currentChurchCue(service,cue,{...cue,data:{...cue.data,owner:'Different'}},'tenant'),false);
 assert.equal(currentChurchCue(service,cue,{...cue,tenantId:'other'},'tenant'),false);
 const saved={...cue,version:2,status:'done'};
 assert.equal(confirmsChurchCue(service,cue,'done',saved),true);
 for(const wrong of [{...saved,id:'different'},{...saved,version:1},{...saved,status:'waiting'},{...saved,data:{...cue.data,serviceId:'other'}},
 {...saved,data:{...cue.data,instruction:'Different'}}]) assert.equal(confirmsChurchCue(service,cue,'done',wrong),false);
 assert.equal(confirmsChurchCue(service,saved,'waiting',{...saved,version:3,status:'waiting'}),true);
});
test('new cue receipt must be new exact waiting record on the selected service',()=>{
 assert.equal(confirmsNewChurchCue(service,cue.title,cue.data,[],cue),true);
 assert.equal(confirmsNewChurchCue(service,cue.title,cue.data,['cue'],cue),false);
 assert.equal(confirmsNewChurchCue(service,cue.title,cue.data,[],{...cue,tenantId:'other'}),false);
 assert.equal(confirmsNewChurchCue(service,cue.title,cue.data,[],{...cue,data:{...cue.data,time:'11:00'}}),false);
 assert.equal(confirmsNewChurchCue(service,cue.title,cue.data,[],{...cue,status:'done'}),false);
});
