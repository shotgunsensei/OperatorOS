import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {isOriginalUnknownPosEvidence as original,parseConsignmentPosUnknownResolution as parse,unknownStillMatchesActiveTag as active} from '../src/lib/industry/consignment-pos-unknown-resolution.js';
const sourceId='10000000-0000-4000-8000-000000000001',stockId='10000000-0000-4000-8000-000000000002';
const body={sourceId,sourceSha256:'a'.repeat(64),rowNumber:2,stockId,expectedVersion:4,observedSku:' exact-tag ',
  reference:' resolution-001 ',reason:'Checked original fingerprint and barcode.',reviewed:true};
const data=parse(body);
test('only the original unknown zero-basis row may receive appended identity evidence',()=>{
  const evidence={...encodeConsignmentPosEvidence([{line:2,reason:'missing_sku',basis:0},{line:3,reason:'ambiguous_sku',basis:0},
    {line:4,reason:'matched',basis:2001}]),sourceSha256:body.sourceSha256};
  assert(original(evidence,data));
  assert(!original(evidence,{...data,rowNumber:3}));
  assert(!original(evidence,{...data,rowNumber:4}));
  assert(!original(evidence,{...data,sourceSha256:'b'.repeat(64)}));
  assert.equal(data.reference,'RESOLUTION-001');
});
test('requires an unchanged received or on-floor SKU and excludes alternate aliases and prior transaction stages',()=>{
  const stock={status:'received',version:4,data:{sku:'EXACT-TAG'}};
  assert(active(stock,data));
  assert(active({...stock,status:'on_floor'},data));
  for(const status of ['held','returned','sold','settled','withdrawn','donated'])assert(!active({...stock,status},data));
  assert(!active({...stock,version:5},data));
  assert(!active({...stock,data:{sku:'EXACT-TAG-OTHER'}},data));
});
test('strict attestation rejects unsupported cash, inferred proceeds, malformed barcode or unchecked provenance',()=>{
  for(const edit of [{reviewed:false},{cashCents:10},{saleAmount:2001},{observedSku:'BAD\nSKU'},{expectedVersion:0},
    {rowNumber:1},{reference:'x'},{reason:'short'}])assert.throws(()=>parse({...body,...edit}),/CONSIGNMENT_POS_UNKNOWN_RESOLUTION_INVALID/);
});
