import test from 'node:test';
import assert from 'node:assert/strict';
import {shortlistAssignmentReceiptId} from '../src/components/industry/church-shortlist-assignment-receipt';

const basis={serviceId:'service',serviceVersion:5,coverageId:'role',coverageVersion:3,candidateId:'adult',
  candidateVersion:7,digest:'b'.repeat(64)};
const receipt={...basis,assignedCoverageVersion:4,reviewDigest:basis.digest,
  state:'recorded-awaiting-volunteer-confirmation',receiptId:'exact-id'};

test('reports only the reviewed assignment and does not imply volunteer confirmation',()=>{
  assert.equal(shortlistAssignmentReceiptId(receipt,basis),'exact-id');
  for(const change of [{receiptId:' '},{serviceId:'other'},{serviceVersion:6},{coverageId:'other'},
    {assignedCoverageVersion:5},{candidateId:'other'},{candidateVersion:6},{reviewDigest:'a'.repeat(64)},{state:'confirmed'}])
    assert.equal(shortlistAssignmentReceiptId({...receipt,...change},basis),undefined);
  assert.equal(shortlistAssignmentReceiptId({receiptId:'old',state:receipt.state},basis),undefined);
});
