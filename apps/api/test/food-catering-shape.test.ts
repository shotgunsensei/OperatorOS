import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { cateringApproval,cateringInquiry,cateringSubtotal } from '../src/lib/industry/food-catering-shape.js';

test('private inquiry requires valid explicit UTC and does not accept contact fields',()=>{
  const inquiry={reference:'Syn-42',serviceAt:'2090-02-28T14:00:00.000Z',headcount:14};
  assert.equal(cateringInquiry.parse(inquiry).reference,'SYN-42');
  for(const invalid of [{...inquiry,serviceAt:'2090-02-29T14:00:00.000Z'},{...inquiry,serviceAt:'2090-02-28T14:00:00-05:00'},
    {...inquiry,email:'no-contact@example.invalid'},{...inquiry,headcount:5001}])assert.equal(cateringInquiry.safeParse(invalid).success,false);
});
test('approval requires exact cents, operational lanes and internal attestation',()=>{
  const first={item:'Trays',lane:'hot' as const,quantity:3,unitCents:1234};
  const second={item:'Tea',lane:'cold' as const,quantity:2,unitCents:417};
  const command={requestId:randomUUID(),prepDueAt:'2090-02-28T11:00:00.000Z',managerApproved:true,lines:[first,second]};
  assert.equal(cateringSubtotal(cateringApproval.parse(command).lines),4536);
  assert.equal(cateringSubtotal([{...first,quantity:5000,unitCents:999999}]),null);
  assert.equal(cateringSubtotal([{...first,unitCents:0}]),null);
  for(const x of [{...command,managerApproved:false},{...command,lines:[{...first,unitCents:12.34}]},
    {...command,lines:[{...first,lane:'cook-at-home'}]},{...command,lines:[{...first,item:'not@allowed'}]}])assert.equal(cateringApproval.safeParse(x).success,false);
});
