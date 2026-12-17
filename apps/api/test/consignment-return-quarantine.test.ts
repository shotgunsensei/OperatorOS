import test from 'node:test';
import assert from 'node:assert/strict';
import {quarantineReturnStillMatches as match,maySealQuarantineHandoff as allow} from '../src/lib/industry/consignment-return-quarantine.js';
test('quarantine completion reconfirms original sale and money amounts but never mutates them',()=>{
 const checkoutId='00000000-0000-4000-8000-000000000001',consignorId='00000000-0000-4000-8000-000000000002';
 const source={id:'return',data:{stockId:'tag',checkoutId,sku:'TAG',expectedVersion:1,returnDate:'2026-12-10',
  originalReference:'SOLD',refundReference:'RETURN',disposition:'quarantine',refundedItemCents:2001,consignorShareReversalCents:1200,shopShareReversalCents:801}};
 const stock={id:'tag',status:'sale_returned',version:2,data:{consignorId,checkoutReceiptId:checkoutId,returnReceiptId:'return',sku:'TAG',
   returnDate:'2026-12-10',checkoutTenderRef:'SOLD',saleReceiptReference:'SOLD',refundReceiptReference:'RETURN',returnDisposition:'quarantine',
   refundedItemCents:2001,saleCents:2001,returnConsignorCents:1200,returnShopCents:801}};
 assert.equal(match(source,stock),true);
 assert.equal(match(source,{...stock,version:3}),false);
 for(const patch of [{returnReceiptId:'different'},{returnConsignorCents:1201},{returnDisposition:'returned_to_consignor'},{checkoutReceiptId:consignorId}])
  assert.equal(match(source,{...stock,data:{...stock.data,...patch}}),false);
 assert.equal(allow('author','different','2026-12-10','2026-12-11','2026-12-11'),true);
 assert.equal(allow('author','author','2026-12-10','2026-12-11','2026-12-11'),false);
 for(const handoffOn of ['2026-12-09','2026-12-12','2026-02-31'])
   assert.equal(allow('author','different','2026-12-10',handoffOn,'2026-12-11'),false);
});
