import assert from 'node:assert/strict'; import test from 'node:test';
import {decodeConsignmentPosEvidence,encodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {HEADER,previewPos,estimatePosAllocation,receiptData,evidenceReceiptData} from '../src/components/industry/pos-reconciliation';
test('durable evidence reconstructs row order, unknowns, duplicates and conflicts without storing raw fields',()=>{
  const p=go([sale,sale,refund,sale.replace('SYN-100','UNKNOWN').replace('VASE-01','NOT-FOUND'),
    sale.replace('SYN-100','CONFLICT').replace('VASE-01','OTHER-VASE'),
    sale.replace('SYN-100','CONFLICT').replace('108.01','100.01').replace('VASE-01','OTHER-VASE')]);
  const saved=evidenceReceiptData(p,'a'.repeat(64));
  assert.doesNotMatch(JSON.stringify(saved),/SYN-100|VASE-01|NOT-FOUND|CONFLICT/);
  const proof=decodeConsignmentPosEvidence(saved);
  assert.deepEqual(proof.lines.map(row=>[row.line,row.reason,row.basis]),[
    [2,'matched',10001],[3,'repeated',0],[4,'matched',-2000],[5,'missing_sku',0],[6,'changed',0],[7,'changed',0],
  ]);
  const original=receiptData(p,'a'.repeat(64));
  assert.deepEqual(Object.fromEntries(Object.keys(proof.summary).map(key=>[key,original[key as keyof typeof original]])),proof.summary);
  const big=encodeConsignmentPosEvidence(Array.from({length:1000},(_,i)=>({line:i+2,reason:'matched' as const,basis:100_000_000})));
  assert.equal(big.evidenceD.length,2000);
  assert.equal(decodeConsignmentPosEvidence(big).summary.saleBasisCents,100_000_000_000);
  assert.throws(()=>decodeConsignmentPosEvidence({...saved,evidenceA:'',evidenceB:saved.evidenceA}),/EVIDENCE_INVALID/);
  assert.throws(()=>decodeConsignmentPosEvidence({...saved,evidenceA:'M-000000'+saved.evidenceA.slice(8)}),/EVIDENCE_INVALID/);
});

const sale='SYN-100,1,sale,2026-11-01,VASE-01,108.01,8.00,USD,,', refund='SYN-200,1,refund,2026-11-02,VASE-01,21.60,1.60,USD,SYN-100,1';
const raw=(s:string)=>new TextEncoder().encode(s),go=(rows:string[],skus=['VASE-01'])=>previewPos(raw('\uFEFF'+[HEADER,...rows].join('\r\n')+'\r\n'),skus);
test('original v1 example: exact sale/refund basis, independently of row ordering and quoting',()=>{for(const lines of [[sale,refund],[refund,sale.replace('108.01','"108.01"')]]){const p=go(lines);assert.equal(p.reviewed,2);assert.equal(p.saleBasisCents,10001);assert.equal(p.refundBasisCents,2000);assert.equal(p.saleBasisCents-p.refundBasisCents,8001);assert.equal(receiptData(p,'abc').totalRows,2)}});
test('canonical repeat counts once; conflict quarantines every version and related refund',()=>{const p=go([sale,sale.replace('8.00','8'),refund]);assert.equal(p.duplicate,1);assert.equal(p.reviewed,2);const bad=go([sale,sale.replace('108.01','107'),refund]);assert.deepEqual([bad.conflict,bad.unresolved,bad.saleBasisCents,bad.refundBasisCents],[2,1,0,0]);});
test('bad rows are not paid, inferred, or understated in the breakdown',()=>{for(const line of [sale.replace('108.01','-108.01'),sale.replace('8.00','120'),sale.replace('108.01','1e3'),sale.replace('USD','EUR'),sale.replace('11-01','02-30'),sale.replace('sale','refund'),sale+'foo',sale.replace('108.01','1000000.01'),sale.replace('VASE-01','=cmd')]){const p=go([line]);assert.equal(p.invalid,1);assert.equal(p.saleBasisCents,0)}assert.equal(go([sale.replace('108.01','1000000.00')]).reviewed,1)});
test('unmapped, multiply mapped, duplicate lifecycle sale, missing original and excessive refunds are exceptions',()=>{assert.equal(go([sale],[]).unresolved,1);assert.equal(go([sale],['VASE-01','VASE-01']).unresolved,1);assert.equal(go([sale,sale.replace('SYN-100','OTHER')]).unresolved,2);assert.equal(go([refund]).unresolved,1);assert.equal(go([sale,refund.replace('21.60','108.00')]).unresolved,1);const p=go([sale,refund.replace('21.60','90.00'),refund.replace('200','201')]);assert.equal(p.unresolved,2);assert.equal(p.refundBasisCents,0)});
test('file, encoding, header, quoted fields and 1000-row limits are enforced',()=>{for(const bytes of [new Uint8Array(1_000_001),new Uint8Array([255]),raw('bad,header\n'+sale),raw(HEADER),raw(HEADER+'\n"open'),raw(HEADER+'\n"x"abc'),raw(HEADER+'\n"a\nb"')])assert.throws(()=>previewPos(bytes,[]));assert.throws(()=>go(Array(1001).fill(sale)));assert.equal(go(Array(1000).fill(sale)).duplicate,999)});

test('register allocation rounds each net item once, excludes duplicate rows, and never treats a missing share as zero',()=>{
  const p=go([refund,sale,sale]);
  assert.deepEqual(estimatePosAllocation(p,[{sku:'VASE-01',shareBps:6000}]),
    {allocatedBasisCents:8001,consignorCents:4801,shopCents:3200,allocatedItems:1,unallocatedItems:0});
  const missing={allocatedBasisCents:0,consignorCents:0,shopCents:0,allocatedItems:0,unallocatedItems:1};
  assert.deepEqual(estimatePosAllocation(p,[]),missing);
  assert.deepEqual(estimatePosAllocation(p,[{sku:'VASE-01',shareBps:null}]),missing);
  assert.deepEqual(estimatePosAllocation(p,[{sku:'VASE-01',shareBps:6000},{sku:'VASE-01',shareBps:2000}]),missing);
  assert.equal(estimatePosAllocation(p,[{sku:'VASE-01',shareBps:0}]).shopCents,8001);
});