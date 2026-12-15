import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesIntakeConditionSnapshot as matches} from '../src/lib/industry/consignment-intake-condition.js';
test('original receipt freezes both exact cents and agreement during condition inspection',()=>{
 const data={consignorId:'synthetic-seller',consignorShareBps:6050,agreementId:'synthetic-agreement',
   agreementEffectiveOn:'2026-11-01',custodyTermsId:'synthetic-custody',custodyTermsSnapshot:'frozen'};
 const line={id:'original',sku:'TAG-A',condition:'needs_review',category:'Home',askingCents:2001};
 const batch={id:'batch',status:'recorded',version:1,data:{...data,itemCount:1,receiptRows:JSON.stringify([line])}};
 const handoff={batchId:batch.id,batchVersion:batch.version};
 const stock={id:line.id,data:{...data,batchIntakeId:batch.id,batchCondition:'needs_review',batchCategory:'Home',sku:'TAG-A',askingPriceCents:2001}};
 assert.equal(matches(batch,handoff,stock),true);
 for(const override of [{askingPriceCents:2002},{consignorShareBps:6051},{agreementId:'other'},{custodyTermsSnapshot:'changed'},{sku:'OTHER'}])
   assert.equal(matches(batch,handoff,{...stock,data:{...stock.data,...override}}),false);
 assert.equal(matches(batch,{...handoff,batchVersion:2},stock),false);
 assert.equal(matches({...batch,data:{...batch.data,itemCount:2,receiptRows:JSON.stringify([line,{...line,id:'duplicate'}])}},handoff,stock),false);
});
