import assert from 'node:assert/strict';
import test from 'node:test';
import {assertUniqueConsignmentStockPage} from '../src/components/industry/consignment-stock-page.ts';
const stock={id:'item-1',kind:'stock_item',data:{sku:'MUG-1'}};
const conflict={...stock,data:{sku:'MUG-2'}};
test('neither a conflicting later page nor an in-page duplicate can choose a stock version',()=>{
  assert.throws(()=>assertUniqueConsignmentStockPage(new Map([[stock.id,stock]]),[conflict]),/Stock records changed/);
  assert.throws(()=>assertUniqueConsignmentStockPage(new Map(),[stock,conflict]),/Stock records changed/);
});
test('separate stock IDs and non-stock overlap retain existing behavior',()=>{
  const previous=new Map([[stock.id,stock]]);
  assert.doesNotThrow(()=>assertUniqueConsignmentStockPage(previous,[{...stock,id:'item-2'}]));
  const profile={id:'profile-1',kind:'consignor'};
  assert.doesNotThrow(()=>assertUniqueConsignmentStockPage(new Map([[profile.id,profile]]),[profile]));
  assert.throws(()=>assertUniqueConsignmentStockPage(previous,[{id:stock.id,kind:'consignor'}]),/Stock records changed/);
});
