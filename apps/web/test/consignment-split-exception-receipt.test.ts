import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesSplitExceptionReceipt} from '../src/components/industry/consignment-split-exception-receipt';

const intent={consignorId:'a',agreementId:'b',agreementVersion:3,baseShareBps:6000,exceptionShareBps:5500,
 askingCents:2501,sku:'tag-a',itemTitle:'Stool',reference:'approval-a',reason:'Manager exception reviewed'};
const date='2027-06-01';
const receipt={kind:'intake_split_exception',id:'receipt-a',status:'recorded',data:{...intent,sku:'TAG-A',reference:'APPROVAL-A',
 stockId:'stock-a',receivedOn:'2027-06-10',agreementEffectiveOn:date}};
test('only the exact frozen agreement, values and new stock link can clear the intake form',()=>{
 assert.equal(matchesSplitExceptionReceipt(receipt,intent,date),true);
 for(const change of [{stockId:receipt.id},{stockId:null},{agreementId:'other'},{agreementVersion:2},{baseShareBps:6100},
  {exceptionShareBps:5600},{askingCents:2500},{sku:'TAG-B'},{reference:'APPROVAL-B'},{reason:'different'},
  {receivedOn:'2027-02-30'},{receivedOn:'2027-05-31'},{agreementEffectiveOn:'2027-06-02'}])
  assert.equal(matchesSplitExceptionReceipt({...receipt,data:{...receipt.data,...change}},intent,date),false);
});
