import assert from 'node:assert/strict';
import {test} from 'node:test';
import {petContract} from '../src/lib/industry/pet.js';
import {hitsTrainingTarget} from '../src/lib/industry/pet-training-progress.js';

const id='77777777-7777-4777-8777-777777777777';
const visit={petId:id,date:'2027-11-02',startTime:'10:00',duration:30,staff:'Morgan',location:'North studio',instruction:'',followUp:'Keep staff notes private.'};
const measure={trainingGoalId:id,observedAttempts:5,observedSuccesses:4,shareProgress:false};
test('training measurements belong to completed visits, with explicit owner disclosure',()=>{
  const spec=petContract.service_booking;
  const privateProgress=spec.parse({...visit,...measure});
  assert.equal(privateProgress.shareProgress,false);
  assert.throws(()=>spec.validateState({status:'arrived',data:{...privateProgress,followUp:''}}),/completed visit/);
  assert.throws(()=>spec.parse({...visit,...measure,observedSuccesses:6}),/PET_PROGRESS_COUNT_INVALID/);
  assert.throws(()=>spec.parse({...visit,...measure,shareProgress:true}),/PET_PROGRESS_REPORT_REQUIRED/);
  const shared=spec.parse({...visit,...measure,shareProgress:true,careOutcome:'as_planned',ownerSummary:'Practiced at a quiet door.'});
  assert.equal(shared.shareProgress,true);
  assert.doesNotThrow(()=>spec.validateState({status:'completed',data:shared}));
});
test('targets require both an exact observed rate and a meaningful sample size',()=>{
  assert.equal(hitsTrainingTarget(4,5,80,5),true);
  assert.equal(hitsTrainingTarget(4,5,81,5),false);
  assert.equal(hitsTrainingTarget(1,1,80,5),false);
  assert.equal(hitsTrainingTarget(6,5,80,5),false);
  assert.equal(petContract.training_goal.managerWriteOnly,true);
});
