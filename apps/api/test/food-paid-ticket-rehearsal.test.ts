import test from 'node:test';
import assert from 'node:assert/strict';
import { quoteOrder } from '../src/lib/industry/food-register-money.js';
import { freezeRehearsalQuote,reconcileRehearsalTicket } from './support/food-paid-ticket-rehearsal.js';

const scope={tenant:'fixture-tenant',truck:'fixture-truck',station:'fixture-station',receipt:'fixture-receipt',
  order:'fixture-order',menu:'fixture-menu',orderVersion:4};
const raw=quoteOrder([{name:'Synthetic meal',unitCents:500,quantity:2,modifierGroups:[],selectedModifierIds:[]}],{taxBasisPoints:825,tipCents:170,discountCents:0});
const source={...raw,discountCents:0,taxableCents:raw.subtotalCents};
const quote=()=>freezeRehearsalQuote(scope,source);
const build=(kind:'attempted'|'declined'|'canceled'|'paid',seq:number,attempt='fixture-attempt-1')=>{
  const current=quote();
  return {...scope,quoteDigest:current.digest,attempt,eventId:'fixture-event-'+attempt+'-'+seq,seq,kind,currency:'USD',amountCents:current.totalCents};
};
test('frozen receipt math separates attempted, canceled, declined and exact paid events even when delivered out of order',()=>{
  const pending=build('attempted',1),declined=build('declined',2);
  const next=build('attempted',1,'fixture-attempt-2'),canceled=build('canceled',2,'fixture-attempt-2');
  const final=build('attempted',1,'fixture-attempt-3'),paid=build('paid',2,'fixture-attempt-3');
  assert.equal(reconcileRehearsalTicket(quote(),[paid]).receipt,null);
  const snapshot=reconcileRehearsalTicket(quote(),[paid,declined,next,canceled,pending,final,paid]);
  assert.deepEqual(snapshot.attempts.map(a=>a.state),['declined','canceled','paid']);
  assert.deepEqual(snapshot.receipt,{receipt:scope.receipt,order:scope.order,station:scope.station,truck:scope.truck,tenant:scope.tenant,
    attempt:final.attempt,itemsCents:1000,taxCents:83,tipCents:170,totalCents:1253,quoteDigest:quote().digest});
  assert.deepEqual(snapshot,reconcileRehearsalTicket(quote(),[pending,declined,canceled,paid,next,final]));
});
test('wrong ticket binding, cents or duplicated evidence cannot settle',()=>{
  const pending=build('attempted',1),paid=build('paid',2);
  for(const change of [{amountCents:1252},{amountCents:1253.5},{currency:'EUR'},{station:'fixture-wrong'},
    {truck:'fixture-wrong'},{tenant:'fixture-wrong'},{receipt:'fixture-wrong'},{order:'fixture-wrong'},
    {orderVersion:5},{menu:'fixture-wrong'},{quoteDigest:'a'.repeat(64)}]){
    assert.equal(reconcileRehearsalTicket(quote(),[pending,{...paid,...change}]).receipt,null);
  }
  assert.equal(reconcileRehearsalTicket(quote(),[pending,paid,{...paid,kind:'declined'}]).reason,'conflicting_evidence');
});
test('one attempt cannot undo final evidence and two successes require reconciliation instead of a second receipt',()=>{
  const pending=build('attempted',1),paid=build('paid',2),late=build('declined',3);
  assert.equal(reconcileRehearsalTicket(quote(),[pending,paid,late]).receipt,null);
  const second=build('attempted',1,'fixture-attempt-2'),secondPaid=build('paid',2,'fixture-attempt-2');
  const conflict=reconcileRehearsalTicket(quote(),[pending,paid,second,secondPaid]);
  assert.equal(conflict.receipt,null);assert.equal(conflict.reason,'multiple_paid_observations');
  assert.throws(()=>freezeRehearsalQuote(scope,{...source,taxCents:82}));
});

test('another unresolved attempt withholds an otherwise matching receipt; foreign rows do not mutate the exact ticket',()=>{
  const pending=build('attempted',1),paid=build('paid',2);
  const unrelated={...paid,tenant:'fixture-other-tenant',eventId:'fixture-other-event'};
  assert.deepEqual(reconcileRehearsalTicket(quote(),[unrelated,paid,pending]),reconcileRehearsalTicket(quote(),[pending,paid]));
  assert.equal(reconcileRehearsalTicket(quote(),[pending,paid,build('attempted',1,'fixture-attempt-2')]).receipt,null);
  assert.equal(reconcileRehearsalTicket(quote(),[pending,paid,{...paid,eventId:'fixture-extra-event'}]).receipt,null);
  assert.ok(Object.isFrozen(quote()));
});
