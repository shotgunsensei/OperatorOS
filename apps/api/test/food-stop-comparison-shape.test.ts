import assert from 'node:assert/strict';
import test from 'node:test';
import {compareSum,stopComparisonInput,withheldOverlaps} from '../src/lib/industry/food-stop-comparison-shape.js';
const id='97d20b5d-76e8-4b7b-94a2-f4b4f4c09d4a';
test('business-day selection is inclusive, bounded and distinct',()=>{
  const filter={stationId:id,from:'2026-12-01',through:'2026-12-31'};
  assert.equal(stopComparisonInput.safeParse(filter).success,true);
  assert.equal(stopComparisonInput.safeParse({...filter,through:'2027-01-01'}).success,false);
  assert.equal(stopComparisonInput.safeParse({...filter,from:'2026-02-29'}).success,false);
  assert.equal(stopComparisonInput.safeParse({...filter,stops:id+','+id}).success,false);
  assert.equal(compareSum([9_007_199_254_740_991,1]),'9007199254740992');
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
