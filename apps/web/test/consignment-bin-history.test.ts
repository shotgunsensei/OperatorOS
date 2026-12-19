import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesConsignmentMovementHistory} from '../src/components/industry/consignment-bin-history.ts';

const transfer={sku:'LAMP-01',reference:'MOVE-123',expectedFrom:'SHOP/A1',destination:'SHOP/Z9'};
test('exact bin direction distinguishes transfers in and out, including corrections',()=>{
  assert.equal(matchesConsignmentMovementHistory(transfer,'',' shop/a1 ','out'),true);
  assert.equal(matchesConsignmentMovementHistory(transfer,'','SHOP/A1','in'),false);
  assert.equal(matchesConsignmentMovementHistory(transfer,'','SHOP/Z9','in'),true);
  assert.equal(matchesConsignmentMovementHistory({...transfer,correctsId:'original'},'','SHOP/Z9','either'),true);
  assert.equal(matchesConsignmentMovementHistory(transfer,'','SHOP/Z','either'),false);
});
test('bin filters intersect the exact tag or reference and never treat unassigned as a bin',()=>{
  assert.equal(matchesConsignmentMovementHistory(transfer,' move-123 ','SHOP/A1','out'),true);
  assert.equal(matchesConsignmentMovementHistory(transfer,'LAMP-010','SHOP/A1','out'),false);
  assert.equal(matchesConsignmentMovementHistory({...transfer,expectedFrom:null},'','UNASSIGNED','out'),false);
  assert.equal(matchesConsignmentMovementHistory({...transfer,expectedFrom:null},'','SHOP/Z9','in'),true);
  assert.equal(matchesConsignmentMovementHistory(transfer,'LAMP-01','','in'),true);
  assert.equal(matchesConsignmentMovementHistory(transfer,'','SHOP / A1','either'),false);
});
