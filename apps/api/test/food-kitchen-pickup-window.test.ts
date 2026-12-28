import assert from 'node:assert/strict';
import test from 'node:test';
import {projectKitchenPickupWindow as project} from '../src/lib/industry/food-kitchen-pickup-window.js';

const evidence={action:'allocate',evidence:true,current:true,start:'2089-12-12T22:15:00.000Z',end:'2089-12-12T22:30:00.000Z',
  localStart:'17:15',date:'2089-12-12',timezone:'America/New_York',planRevision:1,stopVersion:1,paused:false,
  slots:[{start:'17:15',end:'17:30',limit:1}]};

test('prep pickup facts preserve the recorded local window and fail closed when source evidence differs',()=>{
  const exact={state:'recorded',start:evidence.start,end:evidence.end,date:evidence.date,timezone:evidence.timezone,localStart:'17:15',localEnd:'17:30'};
  assert.deepEqual(project(evidence),exact);
  assert.deepEqual(project({...evidence,current:false}),{...exact,state:'historical'});
  assert.deepEqual(project({...evidence,action:'release'}),{state:'unassigned'});
  assert.equal(project(null),undefined);
  for(const mismatch of [{evidence:false},{start:'2089-12-12T21:15:00.000Z'},{end:'2089-12-12T22:30:01.000Z'},
    {timezone:'not/a/zone'},{date:'2089-12-13'},{paused:true},{localStart:'16:45'},{planRevision:0},
    {slots:[{start:'17:15',end:'17:40',limit:1}]}]){
    assert.deepEqual(project({...evidence,...mismatch}),{state:'review_required'});
  }
});
