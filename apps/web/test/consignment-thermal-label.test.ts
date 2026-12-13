import assert from 'node:assert/strict';
import test from 'node:test';
import {consignmentLabelBatchDocument,consignmentLabelDocument,canPrintThermalStockTag,stockTagBarcode} from '../src/components/industry/consignment-label.ts';

test('thermal format keeps full Code 39 geometry and sizes the actual print sheet',()=>{
  const raw='LOCAL-ABC-001';
  const barcode=stockTagBarcode(raw)!;
  const doc=consignmentLabelDocument('Rack item',raw,'$25.00','thermal');
  assert.ok(doc);
  assert.match(doc,/@page\{size:101\.6mm 50\.8mm;margin:0\}/);
  assert.match(doc,new RegExp('width="'+barcode.width/4+'mm"'));
  assert.ok(doc.includes('SKU '+raw));
  assert.ok(doc.includes('$25.00'));
  assert.doesNotMatch(doc,/<script|<iframe|<img|<form/i);
});

test('thermal refuses tags it cannot print intact and preserves standard fallback',()=>{
  assert.equal(canPrintThermalStockTag('A'.repeat(20)),true);
  assert.equal(canPrintThermalStockTag('A'.repeat(21)),false);
  assert.equal(canPrintThermalStockTag('not_a_valid_code'),false);
  assert.equal(consignmentLabelDocument('Item','A'.repeat(21),'$1.00','thermal'),null);
  assert.match(consignmentLabelDocument('Item','A'.repeat(21),'$1.00'),/Code 39 barcode/);
});

test('thermal labels escape untrusted text and contain no staff or account records',()=>{
  const doc=consignmentLabelDocument('<script>must be text</script>','TAG-200','<iframe>','thermal')!;
  assert.match(doc,/&lt;script&gt;must be text&lt;\/script&gt;/);
  assert.match(doc,/&lt;iframe&gt;/);
  assert.match(doc,/default-src 'none'/);
  assert.doesNotMatch(doc,/<script|<iframe/i);
});

test('two reviewed 4×2 labels render as one ordered offline document and a bad tag voids the entire batch',()=>{
  const first={title:'First <Lamp>',sku:'LAMP-01',price:'$19.03'};
  const second={title:'Second stool',sku:'STOOL-02',price:'$23.01'};
  const doc=consignmentLabelBatchDocument([second,first])!;
  assert.equal((doc.match(/aria-label="Code 39 barcode"/g)||[]).length,2);
  assert.match(doc,/article:not\(:last-child\)\{break-after:page\}/);
  assert.ok(doc.indexOf('SKU STOOL-02')<doc.indexOf('SKU LAMP-01'));
  assert.match(doc,/First &lt;Lamp&gt;/);
  assert.doesNotMatch(doc,/<script|<iframe|<img|<form/i);
  assert.equal(consignmentLabelBatchDocument([first,{...second,sku:'A'.repeat(21)}]),null);
  assert.equal(consignmentLabelBatchDocument([first,{...second,sku:'lamp-01'}]),null);
});
