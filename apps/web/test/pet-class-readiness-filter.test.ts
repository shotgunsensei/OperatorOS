import assert from 'node:assert/strict';
import test from 'node:test';
import {filterPetReadiness,petReadinessReasonCounts,type ReadinessEntry} from '../src/components/industry/pet-class-readiness-filter';

const entries:ReadinessEntry[]=[
 {reservationId:'seat-1',reservationVersion:1,pet:'Móss',verdict:'blocked',reasons:['eligibility_not_clear','prior_class_unverified']},
 {reservationId:'seat-2',reservationVersion:1,pet:'Moss',verdict:'unknown',reasons:['prior_class_unverified']},
 {reservationId:'seat-3',reservationVersion:1,pet:'Pine',verdict:'checks_passed',reasons:[]},
];

test('readiness triage combines exact recorded reason, outcome and normalized pet-name search',()=>{
 assert.deepEqual(filterPetReadiness(entries,'all','prior_class_unverified',' MOSS ').map(x=>x.reservationId),['seat-1','seat-2']);
 assert.deepEqual(filterPetReadiness(entries,'unknown','prior_class_unverified','moss').map(x=>x.reservationId),['seat-2']);
 assert.deepEqual(filterPetReadiness(entries,'blocked','prior_class_unverified','pine'),[]);
 assert.deepEqual(filterPetReadiness(entries,'all','all','eligibility_not_clear'),[]);
 assert.deepEqual(filterPetReadiness(entries,'checks_passed','all',''),[entries[2]]);
 assert.deepEqual(filterPetReadiness(entries,'all','all',''),entries);
});

test('reason counts cover the proven roster without reclassifying seats or double-counting a reason',()=>{
 assert.deepEqual(petReadinessReasonCounts(entries),{
  eligibility_not_clear:1,prior_attendance_missing:0,prior_class_unverified:2,pet_record_unverified:0,
 });
});
