import test from 'node:test';
import assert from 'node:assert/strict';
import {parseIntakeCsv} from '../src/components/industry/consignment-intake-csv.ts';
const head='sku,title,asking_usd,condition,category\r\n';
test('physical consignment CSV preserves exact rows and rejects ambiguous/existing tags and wrong ownership columns',()=>{
 assert.deepEqual(parseIntakeCsv('\uFEFF'+head+'a-1,"Coat, blue",12.05,good,Clothing\r\nB-2,"Lamp ""brass""",9,fair,Home\r\n','consigned',[]),[
  {sku:'A-1',title:'Coat, blue',price:'12.05',condition:'good',category:'Clothing'},{sku:'B-2',title:'Lamp "brass"',price:'9',condition:'fair',category:'Home'}]);
 for(const input of [head+'a-1,Coat,0,good,Clothing',head+'a-1,Coat,$12,good,Clothing',head+'a-1,Coat,12,unknown,Clothing',head+'a-1,Coat,12,good,Clothing\na-1,Lamp,12,good,Home',head+'a-1,"Coat\nblue",12,good,Clothing',head+'a-1,"Coat"extra,12,good,Clothing'])assert.throws(()=>parseIntakeCsv(input,'consigned',[]));
 assert.throws(()=>parseIntakeCsv(head+'A-1,Coat,12,good,Clothing','consigned',['a-1']));
 assert.throws(()=>parseIntakeCsv(head+'A-1,Coat,12,good,Clothing','owned',[]));
 assert.deepEqual(parseIntakeCsv('sku,title,asking_usd,condition,bin,acquisition_cost_usd\nOWN-1,Chair,15,needs_review,RECEIVING/A,0','owned',[]),[{sku:'OWN-1',title:'Chair',asking:'15',condition:'needs_review',binCode:'RECEIVING/A',cost:'0'}]);
 assert.throws(()=>parseIntakeCsv('sku,title,asking_usd,condition,bin,acquisition_cost_usd\nOWN-1,Chair,15,good,RECEIVING/A,','owned',[]));
});
