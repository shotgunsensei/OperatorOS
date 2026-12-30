import test from 'node:test';
import assert from 'node:assert/strict';
import {createPosMappingTemplate,readPosMappingTemplate,applyPosMappingTemplate,inspectMappedPos,normalizeMappedPos,buildMappedPosCommitment,type PosHeaderMap} from '../src/components/industry/pos-header-mapping.ts';
import {CONSIGNMENT_MAPPED_POS_MAPPING,decodeConsignmentPosEvidence} from '@operatoros/sdk/consignment-pos-evidence';
import {evidenceReceiptData,previewPos} from '../src/components/industry/pos-reconciliation.ts';
const raw=(data:string)=>new TextEncoder().encode(data);
const head='Transaction ID,SKU,UTC timestamp,Net Sales,Tax,Quantity,Event Type,Customer Name';
const sample=head+'\nTX-A,SKU-A,2026-11-30T19:00:00-05:00,$20.03,$1.25,1,Payment,Test Private Person';
const map:PosHeaderMap={profile:'item_detail',transaction:0,sku:1,date:2,amount:3,tax:4,quantity:5,event:6,line:null,
  dateFormat:'offset',moneyFormat:'usd_symbol',amountBasis:'net',saleEvent:'Payment'};
test('uses only selected columns and exact USD/date format; ignores customer fields',async()=>{
 const parsed=inspectMappedPos(raw(sample));
 const mapped=normalizeMappedPos(parsed,map);
 const review=previewPos(mapped.bytes,['SKU-A']);
 assert.equal(review.lines[0].line,2);
 assert.equal(review.saleBasisCents,2003);
 assert.match(new TextDecoder().decode(mapped.bytes),/2026-12-01/);
 assert.doesNotMatch(new TextDecoder().decode(mapped.bytes),/Private Person/);
 const proof=await buildMappedPosCommitment(parsed,map,mapped);
 assert.match(proof.mappingSha256,/^[a-f0-9]{64}$/);
 assert.match(proof.normalizedRowsSha256,/^[a-f0-9]{64}$/);
 assert.equal(proof.rowHashes.length,1);
 assert.throws(()=>normalizeMappedPos(parsed,{...map,transaction:7}));
});
test('never dedupes repeated inferred line identities or coerces locale, date, sign, quantity or opaque SKU',()=>{
 const twice=inspectMappedPos(raw(sample+'\n'+sample.split('\n')[1]));
 assert.equal(previewPos(normalizeMappedPos(twice,map).bytes,['SKU-A']).conflict,2);
 for(const input of [sample.replace('19:00:00-05:00','19:00:00'),sample.replace('$20.03','-$20.03'),
    sample.replace('$20.03','"$20,03"'),sample.replace(',1,Payment',',2,Payment'),sample.replace(',SKU-A',',sku-a')]){
  assert.equal(previewPos(normalizeMappedPos(inspectMappedPos(raw(input)),map).bytes,['SKU-A']).saleBasisCents,0);
 }
});

test('mapped refusals follow exact source lines and never promote excluded values',()=>{
 const l=sample.split('\n')[1];
 const rawRows=[l,l.replace('TX-A','TX-B').replace(',1,Payment',',2,Payment'),
   l.replace('TX-A','TX-C').replace('$20.03','-$20.03'),l.replace('TX-A','TX-D').replace('19:00:00-05:00','19:00:00')];
 const mapped=normalizeMappedPos(inspectMappedPos(raw(head+'\n'+rawRows.join('\n'))),map);
 assert.equal(mapped.rowRefusals[0],null);
 for(const [index,re] of [/Quantity is not exactly one/,/Item amount is not in/,/Date does not match/].entries())
   assert.match(mapped.rowRefusals[index+1]??'',re);
 assert.equal(previewPos(mapped.bytes,['SKU-A']).saleBasisCents,2003);
 assert.equal(previewPos(mapped.bytes,['SKU-A']).invalid,3);
 assert.doesNotMatch(JSON.stringify(mapped.rowRefusals),/TX-[BCD]|SKU-A|Private Person/);
});

test('native immutable evidence keeps the profile and commitments, not file content or raw identifiers',async()=>{
 const parsed=inspectMappedPos(raw(sample)),mapped=normalizeMappedPos(parsed,map),review=previewPos(mapped.bytes,['SKU-A']);
 const meta=await buildMappedPosCommitment(parsed,map,mapped);
 const command={...evidenceReceiptData(review,'a'.repeat(64)),mappingVersion:CONSIGNMENT_MAPPED_POS_MAPPING,
  sourceProfile:'item_detail',mappingSha256:meta.mappingSha256,normalizedRowsSha256:meta.normalizedRowsSha256};
 assert.equal(decodeConsignmentPosEvidence(command).summary.saleBasisCents,2003);
 assert.doesNotMatch(JSON.stringify(command),/TX-A|SKU-A|Private Person|Net Sales/);
 for(const problem of [{sourceProfile:'unknown'},{mappingSha256:''},{normalizedRowsSha256:'raw'}])
  assert.throws(()=>decodeConsignmentPosEvidence({...command,...problem}));
 const explicit={...map,profile:'item_lines' as const,line:8};
 const explicitHeader=head+',Line ID';
 const two=inspectMappedPos(raw(explicitHeader+'\n'+sample.split('\n')[1]+',LINE-A\n'+
  sample.split('\n')[1].replace('19:00:00-05:00','19:01:00-05:00')+',LINE-A'));
 assert.equal(previewPos(normalizeMappedPos(two,explicit).bytes,['SKU-A']).conflict,2);
});

test('reviewed register mapping is reusable on reordered exact headers without copying any original rows or allowing changed financial columns',async()=>{
 const original=inspectMappedPos(raw(sample)),template=createPosMappingTemplate(original,map),json=JSON.stringify(template);
 assert.doesNotMatch(json,/Test Private Person|Customer Name|TX-A|SKU-A|20\.03/);
 const reordered=inspectMappedPos(raw('SKU,Transaction ID,UTC timestamp,Tax,Net Sales,Quantity,Event Type,Customer Name\nSKU-B,TX-B,2026-12-01T19:00:00-05:00,$2.00,$30.00,1,Payment,Other Private Person'));
 const restored=applyPosMappingTemplate(reordered,readPosMappingTemplate(json)),normalized=normalizeMappedPos(reordered,restored);
 assert.equal(restored.sku,0);assert.equal(restored.amount,4);assert.equal(previewPos(normalized.bytes,['SKU-B']).saleBasisCents,3000);
 const proof=await buildMappedPosCommitment(reordered,restored,normalized),old=await buildMappedPosCommitment(original,map,normalizeMappedPos(original,map));assert.notEqual(proof.mappingSha256,old.mappingSha256);assert.notEqual(proof.normalizedRowsSha256,old.normalizedRowsSha256);
 assert.throws(()=>applyPosMappingTemplate(inspectMappedPos(raw(sample.replace('Net Sales','Order Total'))),template),/Exact selected header missing/);
 assert.throws(()=>readPosMappingTemplate(JSON.stringify({...template,columns:{...template.columns,amount:'Customer Name'}})),/unsupported/);
 assert.throws(()=>readPosMappingTemplate(JSON.stringify({...template,columns:{...template.columns,amount:template.columns.tax}})),/duplicate/);
 assert.throws(()=>readPosMappingTemplate(JSON.stringify({...template,rows:['private']})),/supported register mapping/);
 const changed=inspectMappedPos(raw(sample.replace(',1,Payment',',2,Payment')));assert.match(normalizeMappedPos(changed,applyPosMappingTemplate(changed,template)).rowRefusals[0]??'',/Quantity is not exactly one/);
});


test('tab and semicolon register exports normalize exact original rows, retain dialect commitment, withhold ambiguous or malformed records',async()=>{
 const original=inspectMappedPos(raw(sample)),old=await buildMappedPosCommitment(original,map,normalizeMappedPos(original,map)),template=createPosMappingTemplate(original,map);
 for(const separator of ['\t',';']){const alternative=sample.split('\n').map(row=>row.split(',').join(separator)).join('\r\n'),parsed=inspectMappedPos(raw('\uFEFF'+alternative));assert.equal(parsed.delimiter,separator);const restored=applyPosMappingTemplate(parsed,template),mapped=normalizeMappedPos(parsed,restored),proof=await buildMappedPosCommitment(parsed,restored,mapped);assert.equal(previewPos(mapped.bytes,['SKU-A']).saleBasisCents,2003);assert.equal(previewPos(mapped.bytes,['SKU-A']).lines[0].line,2);assert.notEqual(proof.mappingSha256,old.mappingSha256);assert.notEqual(proof.rowHashes[0],old.rowHashes[0]);assert.doesNotMatch(new TextDecoder().decode(mapped.bytes),/Private Person/);const malformed=inspectMappedPos(raw(alternative+separator+'unexpected field'));assert.match(normalizeMappedPos(malformed,restored).rowRefusals[0]??'',/Column count/);}
 const quoted=inspectMappedPos(raw(head.split(',').map(x=>'"'+x+'"').join(';')+'\nTX-A;SKU-A;2026-11-30T19:00:00-05:00;$20.03;$1.25;1;Payment;"Test, Private; Person"'));assert.equal(previewPos(normalizeMappedPos(quoted,map).bytes,['SKU-A']).saleBasisCents,2003);assert.throws(()=>inspectMappedPos(raw(head+';a;b;c;d;e;f\n'+sample.split('\n')[1])),/Ambiguous register export delimiter/);
 assert.equal(old.mappingSha256,Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw(JSON.stringify({headers:original.headers,map})))),b=>b.toString(16).padStart(2,'0')).join(''));
});


test('explicit integer-cent register columns preserve exact cents, never infer a unit or accept signed/decimal inputs',()=>{
 const input=sample.replace('$20.03','2003').replace('$1.25','125'),source=inspectMappedPos(raw(input)),centMap={...map,moneyFormat:'integer_cents' as const},template=createPosMappingTemplate(source,centMap);assert.equal(readPosMappingTemplate(JSON.stringify(template)).moneyFormat,'integer_cents');const normalized=normalizeMappedPos(source,applyPosMappingTemplate(source,template));assert.equal(previewPos(normalized.bytes,['SKU-A']).saleBasisCents,2003);assert.equal(previewPos(normalizeMappedPos(source,map).bytes,['SKU-A']).saleBasisCents,0);for(const invalid of ['-2003','20.03','$2003','1,003','100000001']){const data=inspectMappedPos(raw(input.replace('2003','"'+invalid+'"')));assert.equal(previewPos(normalizeMappedPos(data,centMap).bytes,['SKU-A']).saleBasisCents,0);}
});
