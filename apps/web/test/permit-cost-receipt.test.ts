import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesConstructionCostClose,matchesConstructionForecast} from '../src/components/industry/construction-cost-receipt';

const common={projectId:'job',estimateId:'estimate',estimateVersion:5,sourceSha256:'a'.repeat(64),budgetCents:3000,actualCents:1000};
const asOf='2027-06-01',stamp='2027-06-01T12:00:00Z';
const intent={...common,asOf,previousReviewId:'old',note:'Reviewed current scope',uncommittedCents:200,
 lines:[{commitmentId:'one',expectedVersion:3,remainingCents:400,receiptsReviewed:true}]};
const review={...intent,id:'issued',reviewedAt:stamp,confirmedCompleteness:true,lines:[{id:'one',version:3,remainingCents:400,receiptsReviewed:true}],
 forecast:{budgetCents:3000,actualCents:1000,uncommittedCents:200,remainingTradeCents:400,costToCompleteCents:600,projectedFinalCents:1600,varianceCents:1400}};
test('forecast requires exact sources and calculated cents',()=>{
 assert.equal(matchesConstructionForecast(review,intent),true);
 for(const change of [{projectId:'other'},{estimateId:'other'},{sourceSha256:'different'},{previousReviewId:'other'},{id:'old'},
  {lines:[{...review.lines[0],version:4}]},{lines:[{...review.lines[0],remainingCents:401}]},
  {forecast:{...review.forecast,varianceCents:1399}},{confirmedCompleteness:false}])
   assert.equal(matchesConstructionForecast({...review,...change},intent),false);
});
test('close requires the exact reviewed worksheet, cents, reason and internal-only flags',()=>{
 const input={...common,worksheetId:'issued',previousCloseId:null,reason:'Final recorded cost',varianceCents:2000};
 const exact={...input,id:'close-1',closedAt:stamp,paymentRecorded:false,invoiceVerified:false};
 assert.equal(matchesConstructionCostClose(exact,input),true);
 for(const change of [{worksheetId:'other'},{actualCents:1001},{varianceCents:1999},{reason:'Another reason'},
   {closedAt:'invalid'},{paymentRecorded:true},{invoiceVerified:true}])
   assert.equal(matchesConstructionCostClose({...exact,...change},input),false);
});
