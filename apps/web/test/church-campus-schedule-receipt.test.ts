import assert from 'node:assert/strict';
import {test} from 'node:test';
import {matchesCampusReview,matchesCampusService} from '../src/components/industry/church-campus-schedule-receipt.ts';

const selection={campusId:'east',campus:'East Campus',timeZone:'America/New_York',seriesId:'series-a',date:'2027-12-05'};
const review={...selection,versionId:'v1',versionEffectiveFrom:'2027-11-01',time:'09:30',location:'Hall',title:'Morning service',
  durationMinutes:'60',exceptionId:null,digest:'b'.repeat(64)};
test('campus preview must match the selected campus, local clock, series and date',()=>{
  assert.equal(matchesCampusReview(review,selection),true);
  for(const changed of [{campusId:'other'},{seriesId:'other'},{date:'2027-12-12'},{campus:'Other Campus'},
    {timeZone:'America/Chicago'},{versionEffectiveFrom:'2027-12-06'},{versionId:''},{time:'24:00'},{digest:'wrong'}]){
    assert.equal(matchesCampusReview({...review,...changed},selection),false);
  }
});
test('service confirmation requires the date and local start just reviewed',()=>{
  const receipt={serviceId:'service-a',date:review.date,time:review.time};
  assert.equal(matchesCampusService(receipt,review),true);
  assert.equal(matchesCampusService({...receipt,time:'09:00'},review),false);
  assert.equal(matchesCampusService({serviceId:'service-a'},review),false);
  assert.equal(matchesCampusService({...receipt,serviceId:' '},review),false);
});
