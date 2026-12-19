import assert from 'node:assert/strict';
import test from 'node:test';
import {olderPetHomeworkEditions} from '../src/components/industry/pet-homework-edition-history.ts';
const edition=(revision:number,id:string,tenantId='t',topic='mat-work')=>({id,tenantId,kind:'homework_edition',status:'approved',data:{revision,topic}});
test('only older editions with the exact tenant and topic are shown, newest first',()=>{
  const current=edition(5,'current');
  assert.deepEqual(olderPetHomeworkEditions(current,[current,edition(1,'one'),edition(4,'four'),edition(3,'other','x'),
    edition(3,'different-topic','t','mat-work-plus'),edition(6,'future'),edition(0,'invalid')]).map(row=>row.id),['four','one']);
});
test('revisions with conflicting records or non-edition statuses are omitted',()=>{
  const current=edition(5,'current');
  const rows=[edition(3,'three-a'),edition(3,'three-b'),{...edition(2,'draft'),status:'draft'}, {...edition(1,'retired'),status:'retired'}];
  assert.deepEqual(olderPetHomeworkEditions(current,rows).map(row=>row.id),['retired']);
});
