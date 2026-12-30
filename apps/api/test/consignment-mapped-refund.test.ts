import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectMappedPos,normalizeMappedPos,suggestPosHeaderMap} from '../../web/src/components/industry/pos-header-mapping.js';
import {previewPos} from '../../web/src/components/industry/pos-reconciliation.js';
test('explicit retailer item-line mapping retains a return only with exact original transaction and line',()=>{
 const csv='Transaction ID,Line ID,SKU,Date,Net Sales,Tax,Qty,Event Type,Original Transaction,Original Line\nTX1,L1,TAG,2026-12-10,20.01,0,1,sale,,\nTX2,L2,TAG,2026-12-11,20.01,0,1,refund,TX1,L1\nTX3,L3,TAG,2026-12-11,20.01,0,1,refund,,L1';
 const source=inspectMappedPos(new TextEncoder().encode(csv)),map={...suggestPosHeaderMap(source,'item_lines'),refundEvent:'refund',originalTransaction:8,originalLine:9};
 const normalized=normalizeMappedPos(source,map),review=previewPos(normalized.bytes,['TAG']);assert.equal(review.saleBasisCents,2001);assert.equal(review.refundBasisCents,2001);assert.equal(review.lines[1].basis,-2001);assert.equal(review.lines[2].flag,'invalid');assert.match(normalized.rowRefusals[2]??'',/original transaction/);
});
