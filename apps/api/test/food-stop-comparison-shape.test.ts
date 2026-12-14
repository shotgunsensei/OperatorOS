import assert from 'node:assert/strict';
import test from 'node:test';
import {compareSum,stopComparisonInput,withheldOverlaps,stationPairInput,pairIdentityFailure} from '../src/lib/industry/food-stop-comparison-shape.js';
const id='97d20b5d-76e8-4b7b-94a2-f4b4f4c09d4a';
test('business-day selection is inclusive, bounded and distinct',()=>{
  const filter={stationId:id,from:'2026-12-01',through:'2026-12-31'};
  assert.equal(stopComparisonInput.safeParse(filter).success,true);
  assert.equal(stopComparisonInput.safeParse({...filter,through:'2027-01-01'}).success,false);
  assert.equal(stopComparisonInput.safeParse({...filter,from:'2026-02-29'}).success,false);
  assert.equal(stopComparisonInput.safeParse({...filter,stops:id+','+id}).success,false);
  assert.equal(compareSum([9_007_199_254_740_991,1]),'9007199254740992');
});
test('paired filters and identity proof reject mixed, duplicated or oversized sources',()=>{
  const other='dcfd2db9-995a-4b11-9dfb-f8a4c9b82bf6';
  const q={left:id,right:other,from:'2026-12-01',through:'2026-12-31'};
  assert.ok(stationPairInput.safeParse(q).success);
  assert.ok(stationPairInput.safeParse({...q,leftStops:id,rightStops:other}).success);
  for(const bad of [{...q,right:id},{...q,leftStops:id},{...q,leftStops:id,rightStops:id},
    {...q,leftStops:[id,id].join(','),rightStops:other},{...q,through:'2027-01-01'}])assert.equal(stationPairInput.safeParse(bad).success,false);
  const a={side:'left',drawerId:'one',receiptId:'receipt-one'}, b={side:'right',drawerId:'two',receiptId:'receipt-two'};
  assert.equal(pairIdentityFailure([a,b]),null);
  assert.equal(pairIdentityFailure([a,{...b,drawerId:a.drawerId}]),'identity_conflict');
  assert.equal(pairIdentityFailure([a,{...b,receiptId:a.receiptId}]),'identity_conflict');
  assert.equal(pairIdentityFailure([a]),'identity_conflict');
  assert.equal(pairIdentityFailure(Array.from({length:401},()=>a)),'receipt_limit');
});
test('identical drawer IDs and real time intersections withhold, while touching boundaries are allowed',()=>{
  const win=(drawerId:string,stopId:string,openedAt:string,closedAt:string)=>({drawerId,stopId,openedAt,closedAt});
  const a=win('a','stop-a','2026-12-12T12:00:00Z','2026-12-12T13:00:00Z');
  const adjacent=win('b','stop-b','2026-12-12T13:00:00Z','2026-12-12T14:00:00Z');
  assert.equal(withheldOverlaps([a,adjacent]).size,0);
  assert.deepEqual([...withheldOverlaps([a,{...adjacent,openedAt:'2026-12-12T12:59:59Z'}])].sort(),['stop-a','stop-b']);
  assert.deepEqual([...withheldOverlaps([a,{...adjacent,drawerId:'a'}])].sort(),['stop-a','stop-b']);
  assert.ok(withheldOverlaps([{...a,closedAt:a.openedAt}]).has('stop-a'));
});
