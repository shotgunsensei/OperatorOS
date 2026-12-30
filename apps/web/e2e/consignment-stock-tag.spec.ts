import {test,expect,type Page} from '@playwright/test';
import {createRequire} from 'node:module';import {createHash} from 'node:crypto';import {dirname,resolve} from 'node:path';
const web=resolve(import.meta.dirname,'..'), req=createRequire(resolve(web,'package.json'));
let js='',css='';
test.beforeAll(async()=>{
 const r=await(req('esbuild') as typeof import('esbuild')).build({
  stdin:{resolveDir:web,loader:'tsx',contents:[
  "import React from 'react';import {createRoot} from 'react-dom/client';import C from './src/components/industry/ConsignmentOperations';",
  "localStorage.setItem('activeTenantId','tenant-fixture');const App=C;createRoot(document.getElementById('root')).render(<App tenantId='tenant-fixture' canWrite={true}/>);"].join('\n')},
  write:false,bundle:true,outfile:'daily.js',platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},
  nodePaths:[resolve(web,'node_modules'),resolve(web,'../../node_modules')],alias:{'@':resolve(web,'src'),react:dirname(req.resolve('react')),'react-dom':dirname(req.resolve('react-dom'))}
 });js=r.outputFiles.find(f=>f.path.endsWith('.js'))!.text;css=r.outputFiles.find(f=>f.path.endsWith('.css'))!.text;
});
type Row={id:string;kind:string;title:string;status:string;data:Record<string,unknown>;tenantId:string;updatedAt:string;version:number};
const row=(id:string,kind:string,title:string,status:string,data:Record<string,unknown>):Row=>({id,kind,title,status,data,tenantId:'tenant-fixture',version:1,updatedAt:'2026-12-06T08:00:00Z'});
const posSourceId='b1111111-1111-4111-8111-111111111111',posReturnId='b2222222-2222-4222-8222-222222222222',posRefundLinkId='b3333333-3333-4333-8333-333333333333',posSnapshotId='b4444444-4444-4444-8444-444444444444';
function posReconciliationFixture(rows:Row[]){
 const source=rows.find(r=>r.id===posSourceId)!;
 const link=rows.find(r=>r.id===posRefundLinkId&&r.kind==='pos_refund_association'&&r.data.sourceId===source.id);
 const linked=!!link,sourceSha256=String(source.data.sourceSha256);
 const records=[{row:2,basis:2001,state:'unmatched',linkId:null},{row:3,basis:-2001,state:linked?'linked':'unmatched',linkId:link?.id??null}];
 const totals={sourceRows:2,linkedCount:linked?1:0,linkedSalesCents:0,linkedRefundCents:linked?2001:0,unmatchedCount:linked?1:2,excludedCount:0,sourceSalesCents:2001,sourceRefundCents:2001};
 const digest=createHash('sha256').update(JSON.stringify({tenant:source.tenantId,sourceId:source.id,sourceVersion:source.version,sourceSha256,records,totals})).digest('hex');
 return {state:'ready',tenantId:source.tenantId,sourceId:source.id,sourceVersion:source.version,sourceSha256,writeEnabled:true,digest,totals,records};
}

const closeTotals=(month:string)=>{const end=new Date(month+'-01T00:00:00Z');end.setUTCMonth(end.getUTCMonth()+1);end.setUTCDate(0);
  return {periodStart:month+'-01',periodThrough:end.toISOString().slice(0,10),openingCents:600,salePayableCents:3000,
    recordedPaidCents:600,recordedReturnCents:1800,closingCents:1200,saleCount:2,paidCount:1,refundCount:1,adjustmentCents:0,adjustmentCount:0};};
async function start(page:Page,path:string,rows:Row[],manager=true){
 let reviewedClosePosts=0,reviewedCloseReads=0;
 let witnessReads=0;
 let agingReads=0,pickupWindowReads=0,documentReads=0;
 let drawerFixture:{id:string;shiftOn:string;openingCents:number}|null=null;
 let drawerCloseFixture:Record<string,unknown>|null=null;
 await page.route('**/*',async r=>{
  const u=new URL(r.request().url());if(u.hostname!=='desk.invalid')return r.abort();
  if(u.pathname==='/'+path)return r.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:12px;font:16px system-ui;background:#172026;color:white"><div id="root"></div></body></html>'});
  if(path==='pos-reconciliation-phone'&&u.pathname.endsWith('/pos-reconciliation/'+posSourceId)){
    expect(r.request().method()).toBe('GET');expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    return r.fulfill({json:posReconciliationFixture(rows)});
  }
  if(path==='location-phone'&&u.pathname.endsWith('/location-count-preview')){
    expect(Object.fromEntries(u.searchParams)).toEqual({bin:'RECV/A1',stage:'received'});
    return r.fulfill({json:{state:'ready',tenantId:'tenant-fixture',bin:'RECV/A1',stage:'received',digest:'a'.repeat(64),rows:rows.filter(r=>r.kind==='stock_item').map(r=>({id:r.id,version:r.version,sku:r.data.sku,title:r.title,status:r.status,binCode:r.data.binCode}))}});
  }
  if(path==='reviewed-close'&&u.pathname.includes('/industry-operations/period-close-preview/')){
    expect(r.request().method()).toBe('GET');expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    reviewedCloseReads++;const month=u.searchParams.get('month')!;
    return r.fulfill({json:{state:'ready',tenantId:'tenant-fixture',consignorId:'statement-owner',month,prior:null,totals:closeTotals(month),
      sourceDigest:'c'.repeat(64),reviewDigest:(reviewedCloseReads===1?'d':'e').repeat(64),consignorTitle:'Pinned shop owner',consignorReference:'PIN-007'}});
  }
  if(path==='payout-wrong-readback'&&u.pathname.endsWith('/industry-operations/payout-readback/reviewed-payout-sheet')){
    expect(r.request().method()).toBe('GET');expect(u.search).toBe('');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const matches=rows.filter(row=>row.kind==='recorded_batch_payout'&&row.data.worksheetId==='reviewed-payout-sheet');
    expect(matches).toHaveLength(1);return r.fulfill({json:matches[0]});
  }
  if(path==='pos-associate'&&u.pathname.endsWith('/industry-operations/pos-native-line/pos-linked-once')){
    expect(r.request().method()).toBe('GET');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    expect(Object.fromEntries(u.searchParams)).toEqual({sourceId:'saved-pos-fingerprint',sourceVersion:'1',
      sourceSha256:'e'.repeat(64),associationVersion:'1',row:'2'});
    return r.fulfill({json:{sourceLine:2,recordedOn:'2026-12-10',originalItemCents:2001,
      originalReceiptId:'native-receipt-01',sku:'POS-TAG-01',stage:'sold'}});
  }
  if(u.pathname.endsWith('/industry-operations/tag-print-batch')){
    expect(r.request().method()).toBe('POST');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const body=r.request().postDataJSON();
    expect(body.reviewed).toBe(true);
    expect(body.selection.map((line:{sku:string})=>line.sku)).toEqual(['LAMP-01','STOOL-02']);
    const candidate=body.selection.map((line:{id:string;version:number;sku:string})=>rows.find(r=>
      r.id===line.id&&r.version===line.version&&r.data.sku===line.sku&&r.status==='on_floor'));
    if(candidate.some((line:Row|undefined)=>!line))return r.fulfill({status:409,json:{error:'Nothing was printed. Refresh the floor tags.'}});
    return r.fulfill({json:{lines:candidate.map((line:Row)=>({id:line.id,version:line.version,sku:line.data.sku,title:line.title,askingCents:line.data.askingPriceCents}))}});
  }
  if(u.pathname.endsWith('/industry-operations/tag-reprint')){
    expect(r.request().method()).toBe('POST');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const d=r.request().postDataJSON();
    const matches=rows.filter(item=>item.kind==='stock_item'&&String(item.data.sku).trim().toUpperCase()===String(d.sku).trim().toUpperCase());
    const [item]=matches;
    if(matches.length!==1||!item||item.id!==d.id||item.version!==d.version||item.data.sku!==d.sku||!['on_floor','received'].includes(item.status))
      return r.fulfill({status:409,json:{error:'No unique current printable tag. Refresh inventory and verify the item and barcode.'}});
    if(d.markdownApplicationId){
      const applied=rows.find(record=>record.kind==='markdown_application'&&record.id===d.markdownApplicationId);
      if(!applied||item.status!=='on_floor'||applied.data.stockId!==item.id||applied.data.newVersion!==item.version||
        applied.data.newCents!==item.data.askingPriceCents)
        return r.fulfill({status:409,json:{error:'The markdown no longer matches current stock.'}});
    }
    return r.fulfill({json:{id:item.id,version:item.version,sku:item.data.sku,title:item.title,askingCents:item.data.askingPriceCents}});
  }
  if(r.request().method()==='PATCH'&&/\/industry-operations\/stock-cart-[ab]$/.test(u.pathname)){
    const id=u.pathname.split('/').at(-1), current=rows.find(row=>row.id===id)!;
    const d=r.request().postDataJSON();
    expect(d.expectedVersion).toBe(current.version);
    if(path.startsWith('checkout-release-')&&d.status==='on_floor'){
      expect(current.status).toBe('held');
      const {heldByMe,holdUntil,...data}=current.data;
      expect(heldByMe).toBe(true);
      expect(typeof holdUntil).toBe('string');
      const saved={...current,status:'on_floor',version:current.version+1,data};
      rows[rows.indexOf(current)]=saved;
      return r.fulfill({json:path==='checkout-release-wrong-receipt'?{...saved,id:'other-release-item'}:saved});
    }
    expect(d.status).toBe('held');
    if(path==='checkout-inline-conflict')return r.fulfill({status:409,json:{error:'Tag review is no longer current.',code:'INDUSTRY_VERSION_CONFLICT'}});
    const saved={...current,status:'held',version:current.version+1,data:{...current.data,heldByMe:true,holdUntil:new Date(Date.now()+900_000).toISOString()}};
    rows[rows.indexOf(current)]=saved;
    return r.fulfill({json:saved});
  }
  if(r.request().method()==='PATCH'&&u.pathname.endsWith('/industry-operations/stock-hold')){
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const current=rows.find(record=>record.id==='stock-hold')!;
    const d=r.request().postDataJSON();
    expect(d.expectedVersion).toBe(current.version);
    const data={...current.data};
    if(d.status==='held'){data.heldByMe=true;data.holdUntil=new Date(Date.now()+900_000).toISOString();}
    else {delete data.heldByMe;delete data.holdUntil;}
    const saved={...current,status:d.status,data,version:current.version+1};
    rows[rows.indexOf(current)]=saved;
    return r.fulfill({json:saved});
  }
  if(r.request().method()==='PATCH'&&u.pathname.endsWith('/industry-operations/stock-return')){
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const current=rows.find(record=>record.id==='stock-return')!;
    const d=r.request().postDataJSON();
    expect(d.expectedVersion).toBe(current.version);
    expect(d.status).toBe('sale_returned');
    expect(d.data.refundedItemCents).toBe(9501);
    expect(d.data.returnConsignorCents).toBeUndefined();
    const saved={...current,status:d.status,data:{...current.data,...d.data,returnConsignorCents:5724,returnShopCents:3777},version:current.version+1};
    rows[rows.indexOf(current)]=saved;
    return r.fulfill({json:saved});
  }
  if(u.pathname.endsWith('/industry-operations/consignor-document-preview/doc-preview-source')){
    expect(r.request().method()).toBe('GET');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    expect(u.searchParams.get('version')).toBe('1');
    expect(u.searchParams.has('consignorId')).toBe(false);
    return r.fulfill({json:{scope:{statementId:documentReads++===0?'other-close':'doc-preview-source',version:1,offset:0},
      statement:{month:'2026-11',periodStart:'2026-11-01',periodThrough:'2026-11-30',name:'Preview consignor',
      openingCents:1000,salePayableCents:801,recordedPaidCents:200,recordedReturnCents:100,adjustmentCents:-1,closingCents:1500},
      inventory:{asOf:'2026-12-13',knownActive:1,omitted:0,nextOffset:null,snapshot:'1'.repeat(64),
        lines:[{label:'Display-safe lamp',sku:'PREVIEW-01',stage:'On floor',askingCents:2521}]}}});
  }
  if(u.pathname.endsWith('/industry-operations/settlement-witnesses/witness-archive')){
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    expect(u.searchParams.get('version')).toBe('1');
    const invalid=path==='witness-wrong-source'?witnessReads++:-1;
    return r.fulfill({json:{statementId:invalid===0?'other-archive':'witness-archive',version:1,offset:invalid===3?25:0,
      sourceDigest:(invalid===1?'b':'a').repeat(64),periodThrough:'2026-11-30',
      consignorId:invalid===2?'other-party':'witness-party',nextOffset:null,lines:[
      {itemId:'delayed-1',title:'Manual stool',sku:'STOOL-1',saleOn:'2026-11-02',status:'manual_only',
        expectedShareCents:1205,on:'2026-12-01',reference:'SYNTH-MANUAL-REF',source:null},
      {itemId:'reported-1',title:'Original lamp',sku:'LAMP-1',saleOn:'2026-11-03',status:'batch_matched',
        expectedShareCents:603,on:'2026-12-02',reference:'SYNTH-BATCH-REF',
        source:{receiptId:'witness-receipt',worksheetId:'witness-worksheet',shareCents:603}},
    ]}});
  }
  if(u.pathname.endsWith('/industry-operations/payout-subset-preview')){
    expect(r.request().method()).toBe('POST');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const body=r.request().postDataJSON();
    expect(body.statementId).toBe('bookkeeper-subset');
    expect(body.version).toBe(1);
    if(body.selection.length)expect(body.selection).toEqual([{id:'subset-lamp',version:3}]);
    const mismatch=body.selection.length&&path==='payable-subset-version-drift';
    const selectedCents=body.selection.length?(path==='payable-subset-cent-drift'?604:603):0;
    return r.fulfill({json:{statementId:body.statementId,version:1,periodThrough:'2026-11-30',
      selectedIds:body.selection.map((line:{id:string})=>line.id),
      lines:[{id:'subset-lamp',version:mismatch?4:3,title:'Reading lamp',sku:'LAMP-01',shareCents:603},
        {id:'subset-table',version:6,title:'Coffee table',sku:'TABLE-01',shareCents:1205}],
      totals:{closingCents:1958,openCents:1808,selectedCents,leftCents:1808-selectedCents,
        recordedAfterCents:100,reversedAfterCents:25,unreconciledCents:25,unresolvedCount:1}}});
  }
  if(u.pathname.includes('/industry-operations/payable-proof/')){
    expect(r.request().method()).toBe('GET');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    expect(u.searchParams.get('offset')).toBe('0');
    if(u.pathname.endsWith('/bookkeeper-good'))return r.fulfill({json:{"archive":{"id":"bookkeeper-good","month":"2026-11","consignorTitle":"Example shop","openingCents":1200,"salePayableCents":0,"recordedPaidCents":0,"recordedReturnCents":0,"adjustmentCents":-245,"closingCents":955,"sourceDigest":"3333333333333333333333333333333333333333333333333333333333333333"},"proof":{"verified":true,"reason":null,"basis":{"kind":"prior_statement","id":"prior-archive-123"},"totalSources":2,"nextOffset":null,"lines":[{"id":"synthetic-stock","kind":"sale","sourceType":"stock_item","on":"2026-10-15","scope":"opening","signedCents":1200},{"id":"synthetic-correction","kind":"adjustment","sourceType":"period_adjustment","on":"2026-11-01","scope":"movement","signedCents":-245}]}}});
    if(u.pathname.endsWith('/bookkeeper-bad'))return r.fulfill({json:{"archive":{"id":"bookkeeper-bad","month":"2026-10","consignorTitle":"Example shop","openingCents":1200,"salePayableCents":0,"recordedPaidCents":0,"recordedReturnCents":0,"adjustmentCents":-245,"closingCents":1200,"sourceDigest":"3333333333333333333333333333333333333333333333333333333333333333"},"proof":{"verified":false,"reason":"Retained source records do not match the archived statement. The original archive was not changed.","basis":null,"totalSources":0,"nextOffset":null,"lines":[]}}});
    return r.abort();
  }
  if(u.pathname.includes('/industry-operations/drawer-source-review')){
    const previous={id:'balanced-native-close',version:1,archive:{shiftOn:'2026-12-12',closedOn:'2026-12-12',
      openingCents:1000,recordedCashCents:3246,expectedCents:4246,countedCents:4246,varianceCents:0,receiptCount:21}};
    const missing={...previous,id:'missing-native-close',archive:{...previous.archive,recordedCashCents:3226,
      expectedCents:4226,countedCents:4220,varianceCents:-6,receiptCount:1}};
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    if(u.pathname.endsWith('drawer-source-review'))return r.fulfill({json:{records:[previous,missing],nextOffset:null}});
    expect(u.searchParams.get('version')).toBe('1');
    expect(u.searchParams.get('offset')).toBe('0');
    return r.fulfill({json:{archive:{...missing,archive:{...missing.archive,receiptDigest:'d'.repeat(64)}},
      proof:{status:'sources_missing',receiptCount:1,foundCount:0,missingCount:1,lines:[],nextOffset:null}}});
  }
  if(u.pathname.endsWith('/industry-operations/drawer-discrepancies')){
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const source={id:'blind-fixture',version:1,cashierId:'cashier-fixture',shiftOn:'2026-12-12',closedOn:'2026-12-12',
      expectedCents:4226,countedCents:4220,varianceCents:-6,receiptCount:1,receiptDigest:'a'.repeat(64),note:'Counted twice.'};
    if(r.request().method()==='GET'){
      const prior=rows.find(row=>row.kind==='cash_drawer_discrepancy_review');
      return r.fulfill({json:{records:[
        {id:source.id,closed:source,review:prior?{...prior.data,id:prior.id}:null,canReview:!prior},
        {id:'own-fixture',closed:{...source,id:'own-fixture',expectedCents:1000,countedCents:995,varianceCents:-5},
          review:null,canReview:false},
      ],nextOffset:null}});
    }
    const data=r.request().postDataJSON();
    expect(data).toMatchObject({closeId:'blind-fixture',expectedVersion:1,expectedCents:4226,countedCents:4220,varianceCents:-6,
      receiptDigest:'a'.repeat(64),outcome:'unexplained',reference:'DRAWER-PHONE-REV',reviewed:true});
    const saved=row('phone-review-sealed','cash_drawer_discrepancy_review','Manager-reviewed drawer variance','reviewed',{
      ...data,reviewedOn:'2026-12-12',cashierId:'cashier-fixture',reviewerId:'other-manager-fixture',
    });
    rows.push(saved);return r.fulfill({status:201,json:{id:saved.id,...saved.data}});
  }
  if(u.pathname.includes('/industry-operations/cash-shift')){
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const method=r.request().method();
    if(method==='GET')return r.fulfill({json:{active:drawerFixture,lastClose:drawerCloseFixture}});
    if(u.pathname.endsWith('/open')){
      const data=r.request().postDataJSON();
      expect(data).toMatchObject({openingCents:1000,verified:true});
      drawerFixture={id:data.shiftId,shiftOn:new Date().toISOString().slice(0,10),openingCents:1000};
      return r.fulfill({status:201,json:drawerFixture});
    }
    if(u.pathname.endsWith('/close')){
      const data=r.request().postDataJSON();
      expect(data).toEqual({countedCents:4220,note:'Direct blind count after close.',verified:true});
      expect(u.pathname).toContain(drawerFixture!.id);
      const linked=rows.filter(record=>record.kind==='recorded_cart'&&record.data.drawerShiftId===drawerFixture!.id);
      expect(linked).toHaveLength(1);
      drawerCloseFixture={id:'4f13f048-a76c-4673-9865-596c5db33ad9',shiftId:drawerFixture!.id,shiftOn:drawerFixture!.shiftOn,
        closedOn:drawerFixture!.shiftOn,receiptDigest:'c'.repeat(64),
        openingCents:1000,receiptCount:1,recordedCashCents:3226,expectedCents:4226,countedCents:4220,varianceCents:-6,note:data.note};
      drawerFixture=null;return r.fulfill({status:201,json:drawerCloseFixture});
    }
    return r.abort();
  }
  if(u.pathname.endsWith('/industry-operations/pickup-worklist')){
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    const d=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
    const windows={start:d(1),through:d(7)};
    const items=[{id:'worklist-frozen-stock',title:'Fixture chair',sku:'WINDOW-CHAIR',version:3,stage:'withdrawn',
      noticeOn:d(-8),pickupDueOn:d(5),terms:{id:'worklist-frozen-terms',intakeOn:d(-60),expiresOn:d(-30),minimumNoticeDays:7},
      latest:{id:'worklist-individual-review',outcome:'verify_documents',nextCheckOn:d(2)},caseState:'awaiting_handoff'},
     {id:'worklist-unknown-stock',title:'Fixture lamp',sku:'WINDOW-LAMP',version:2,stage:'withdrawn',
      noticeOn:d(-6),pickupDueOn:d(6),terms:null,latest:null,caseState:'frozen_terms_unavailable'}];
    if(r.request().method()==='GET'){
      expect(u.searchParams.get('through')).toBe(windows.through);
      const fault=path==='pickup-worklist-invalid-load'?++pickupWindowReads:0;
      return r.fulfill({json:{window:fault===1?{...windows,through:d(8)}:windows,
        cases:fault===2?[{...items[0],pickupDueOn:d(8)},items[1]]:items,
        recentReceipts:[...rows.filter(row=>row.kind==='pickup_window_receipt').map(row=>({id:row.id,...row.data,
          ...(path.endsWith('-wrong-read')?{reason:'Different sealed issue, not the submitted evidence.'}:{})})),
          ...(path.endsWith('-wrong-reviewed-day')?[{id:'malformed-history',...windows,reference:'OLDER-PICKUP',
            reason:'Synthetic unreadable historical evidence',reviewedOn:d(0),caseCount:1,snapshot:'[null]'}]:[])]}});
    }
    const data=r.request().postDataJSON();
    expect(data).toMatchObject({...windows,reference:'WINDOW-PHONE-01',reviewed:true,
      cases:[['worklist-frozen-stock',3,'worklist-individual-review'],['worklist-unknown-stock',2,null]]});
    const receipt=row('sealed-pickup-worklist','pickup_window_receipt','Reviewed work-list snapshot','recorded',{
      start:data.start,through:data.through,reference:data.reference.trim().toUpperCase(),reason:data.reason.trim(),
      sourceCases:JSON.stringify(data.cases.map(([id,version,previousReviewId]:[string,number,string|null])=>({id,version,previousReviewId}))),
      reviewedOn:d(0),caseCount:2,snapshot:JSON.stringify([...items].reverse()),
    });
    rows.push(receipt);
    const result={id:receipt.id,...receipt.data};
    if(path.endsWith('-wrong-case')){
      return r.fulfill({status:201,json:{...result,snapshot:JSON.stringify([{...items[0],latest:{...items[0].latest,id:'different-review'}},items[1]])}});
    }
    if(path.endsWith('-wrong-reviewed-day'))return r.fulfill({status:201,json:{...result,reviewedOn:d(-1)}});
    if(path.endsWith('-wrong-window')||path.endsWith('-wrong-read'))return r.fulfill({status:201,json:{...result,through:d(8)}});
    if(path.endsWith('-wrong-source'))return r.fulfill({status:201,json:{...result,sourceCases:JSON.stringify([
      {id:items[0].id,version:items[0].version,previousReviewId:items[0].latest?.id},
      {id:items[0].id,version:items[0].version,previousReviewId:items[0].latest?.id},
    ])}});
    return r.fulfill({status:201,json:result});
  }
  if(u.pathname.endsWith('/industry-operations/stock-export')){
    expect(r.request().method()).toBe('GET');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    expect(u.searchParams.get('consignorId')).toBe('csv-phone-consignor');
    expect(u.searchParams.get('mode')).toBe('sold');
    expect(u.searchParams.get('from')).toBe('2026-11-15');
    expect(u.searchParams.get('through')).toBe('2026-11-30');
    return r.fulfill({contentType:'text/csv; charset=utf-8',
      body:'"stock_id","recorded_sale_cents","return_state"\r\n"fixture-source",2001,"full_return_recorded"\r\n'});
  }
  if(path==='stock-proof-phone'&&u.pathname.endsWith('/industry-operations/stock-report.csv')){
    const from=u.searchParams.get('from'),through=u.searchParams.get('through'),digest=u.searchParams.get('digest');expect(digest).toBe('a'.repeat(64));return r.fulfill({contentType:'text/csv',headers:{'x-consignment-stock-report-digest':digest!},body:'\"report_sha256\",\"cohort_from_utc\",\"cohort_through_utc\",\"stock_id\"\r\n'+[digest,from,through,'proved-stock'].map(v=>'\"'+v+'\"').join(',')+'\r\n'});
  }
  if(path==='stock-proof-phone'&&u.pathname.endsWith('/industry-operations/stock-report')){
    const from=u.searchParams.get('from')!,through=u.searchParams.get('through')!,asOf=new Date().toISOString(),day=asOf.slice(0,10);return r.fulfill({json:{asOf,range:{start:from,end:through},agingCounts:{'0 to 29 days':0,'30 to 59 days':0,'60 to 89 days':0,'90+ days':0,'Unknown intake date':0},counts:{cohortIntake:1,verifiedSold:1,reversed:0,unsoldActive:0,unsoldExited:0,unresolved:0,unknownCohort:0},sellThrough:{sold:1,intake:1},proofDigest:'a'.repeat(64),proofTotals:{nativeSales:1,nativeReturns:0,manualSalesOrReturns:0,unresolvedNative:0},lines:[{id:'proved-stock',title:'Proved lamp',sku:'PROOF-A',version:4,stage:'sold',bin:'SHOP/A1',intake:day,ageDays:null,ageBucket:null,inCohort:true,outcome:'Verified sold',evidence:'Exact retained native checkout line and recorded sale cents verified.',saleOn:day,saleCents:1500,checkoutReceiptId:'proved-receipt',tenderReference:null,refundReference:null}]}});
  }
  if(u.pathname.endsWith('/industry-operations/stock-report')){
    expect(r.request().method()).toBe('GET');
    expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
    expect(u.searchParams.get('from')).toBe('2026-11-15');
    expect(u.searchParams.get('through')).toBe('2026-11-30');
    if(path==='aged-markdown'){
      agingReads++;
      const item=(id:string,sku:string,title:string,ageDays:number,stage:string,version:number)=>({
        id,sku,title,ageDays,stage,version,bin:'FIXTURE/RACK',intake:new Date(Date.parse('2026-12-12')-ageDays*86_400_000).toISOString().slice(0,10),
        ageBucket:ageDays>=90?'90+ days':'60 to 89 days',inCohort:false,outcome:'Outside cohort',evidence:null,saleOn:null,saleCents:null,checkoutReceiptId:null,tenderReference:null,refundReference:null,
      });
      return r.fulfill({json:{asOf:'2026-12-12T13:00:00.000Z',range:{start:'2026-11-15',end:'2026-11-30'},
        agingCounts:{'90+ days':2,'60 to 89 days':1},counts:{cohortIntake:0,verifiedSold:0,reversed:0,unsoldActive:0,unsoldExited:0,unresolved:0,unknownCohort:0},sellThrough:null,
        lines:[item('aged-newer','FLOOR-62','Newer on floor',62,'on_floor',1),item('aged-held','HOLD-99','Older held',99,'held',1),
          item('aged-floor','FLOOR-95','Oldest available',95,'on_floor',agingReads>=2?2:1)]}});
    }
    return r.fulfill({json:{"asOf":"2026-12-12T13:00:00.000Z","range":{"start":"2026-11-15","end":"2026-11-30"},"agingCounts":{"0 to 29 days":1,"30 to 59 days":0,"60 to 89 days":0,"90+ days":0,"Unknown intake date":0},"counts":{"cohortIntake":3,"verifiedSold":1,"reversed":0,"unsoldActive":1,"unsoldExited":0,"unresolved":1,"unknownCohort":0},"sellThrough":null,"lines":[{"bin":"SHOP/A1","intake":"2026-11-20","ageDays":22,"ageBucket":"0 to 29 days","inCohort":true,"saleOn":null,"saleCents":null,"checkoutReceiptId":null,"tenderReference":null,"refundReference":null,"id":"stock-source-01","sku":"REPORT-LAMP","title":"Desk Lamp","version":2,"stage":"on_floor","outcome":"Unsold active","evidence":null},{"bin":null,"intake":"2026-11-20","ageDays":null,"ageBucket":null,"inCohort":true,"saleOn":"2026-11-22","saleCents":2001,"checkoutReceiptId":"receipt-synthetic","tenderReference":"TENDER-REPORT-1","refundReference":null,"id":"stock-source-02","sku":"REPORT-DESK","title":"Desk","version":4,"stage":"sold","outcome":"Verified sold","evidence":"Native checkout-linked sale fact. No provider was contacted."},{"bin":null,"intake":"2026-11-20","ageDays":null,"ageBucket":null,"inCohort":true,"saleOn":null,"saleCents":null,"checkoutReceiptId":null,"tenderReference":null,"refundReference":null,"id":"stock-source-03","sku":"REPORT-VASE","title":"Vase","version":3,"stage":"sold","outcome":"Unresolved","evidence":"Missing or inconsistent recorded stage, sale date, proceeds, checkout linkage or reversal evidence."}]}});
  }
  if(!u.pathname.endsWith('/industry-operations'))return r.abort();
  expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');
  if(r.request().method()==='GET')return r.fulfill({json:{records:rows,capabilities:{manager,...(path==='manager-pricing-phone'?{consignmentPricingReview:true}:{}),...(path==='owned-intake-phone'?{consignmentOwnedIntake:true}:{}),...(path==='location-phone'?{consignmentLocationCount:true}:{}),...(path==='pos-reconciliation-phone'?{consignmentPosReconciliation:true}:{}),...(path==='payout-approval-phone'?{consignmentPayoutApproval:true}:{})},nextCursor:null}});
  if(r.request().method()==='POST'){
    const d=r.request().postDataJSON();
    if(d.kind==='owned_intake'){
      expect(d.data).toMatchObject({reference:'SHOP-ACQ-01',ownershipBasis:'purchased',verified:true});
      const lines=JSON.parse(d.data.rows);expect(lines).toEqual([{title:'Shop lamp',sku:'OWN-LAMP',condition:'good',binCode:'RECV/A1',askingCents:2500,acquisitionCostCents:900}]);
      const receipt=row('11111111-1111-4111-8111-111111111111','owned_intake','Reviewed shop-owned intake','recorded',{reference:d.data.reference,acquiredOn:d.data.acquiredOn,ownershipBasis:d.data.ownershipBasis,ownership:'shop_owned',receivedOn:d.data.acquiredOn,requestedRows:d.data.rows,itemCount:1,receiptRows:JSON.stringify(lines.map((l:object)=>({id:'22222222-2222-4222-8222-222222222222',...l})))});
      rows.push(receipt,row('22222222-2222-4222-8222-222222222222','owned_stock_item','Shop lamp','received',{ownership:'shop_owned',ownedIntakeId:receipt.id,sku:'OWN-LAMP',condition:'good',binCode:'RECV/A1',askingPriceCents:2500,acquisitionCostCents:900}));
      return r.fulfill({status:201,json:receipt});
    }
    if(d.kind==='pos_refund_association'){
      expect(d.data).toMatchObject({sourceId:posSourceId,rowNumber:3,returnId:posReturnId,sourceSku:'POS-RET',refundReference:'POS-REFUND',originalReference:'POS-SALE',reviewed:true});const link=row(posRefundLinkId,'pos_refund_association','Native refund association','recorded',{...d.data,basisCents:-2001});rows.push(link);return r.fulfill({status:201,json:link});
    }
    if(d.kind==='pos_reconciliation_receipt'){
      const proof=posReconciliationFixture(rows);expect(d.data).toMatchObject({sourceId:posSourceId,sourceSha256:proof.sourceSha256,sourceVersion:proof.sourceVersion,reference:'POS-RECON-01',digest:proof.digest,reviewed:true});
      expect(proof.totals).toMatchObject({linkedCount:1,unmatchedCount:1,excludedCount:0,linkedSalesCents:0,linkedRefundCents:2001});
      const receipt=row(posSnapshotId,'pos_reconciliation_receipt','Native reconciliation snapshot','recorded',{...d.data,...proof.totals,linkedRowPins:JSON.stringify(proof.records.filter(r=>r.state==='linked').map(r=>[r.row,r.basis,r.linkId])),recordedOn:'2026-12-28'});rows.push(receipt);return r.fulfill({status:201,json:receipt});
    }
    if(d.kind==='location_cycle_count'){
      expect(d.data).toMatchObject({reference:'LOC-PHONE-01',cohortDigest:'a'.repeat(64),bin:'RECV/A1',stage:'received',verified:true});
      const observations=JSON.parse(d.data.observations);expect(observations).toEqual([['11111111-1111-4111-8111-111111111111',1,'LOC-A','seen','RECV/A1'],['22222222-2222-4222-8222-222222222222',1,'LOC-B','misplaced','RECV/B2']]);
      const lines=observations.map(([id,version,sku,outcome,observedBin]:[string,number,string,string,string])=>({id,version,sku,outcome,observedBin,binCode:'RECV/A1',status:'received',title:rows.find(r=>r.id===id)!.title}));
      const receipt=row('location-receipt','location_cycle_count','Reviewed full location cohort count','recorded',{...d.data,lines:JSON.stringify(lines),expectedCount:2,seenCount:1,missingCount:0,misplacedCount:1,recordedByMe:true});rows.push(receipt);return r.fulfill({status:201,json:receipt});
    }
    if(d.kind==='owned_stock_movement'){
      const s=rows.find(r=>r.id===d.data.stockId)!;expect(d.data).toMatchObject({action:'move',expectedVersion:1,expectedStatus:'received',expectedBin:'RECV/A1',expectedCondition:'good',destination:'SHOP/B2',condition:'good',verified:true});
      rows[rows.indexOf(s)]={...s,version:2,data:{...s.data,binCode:'SHOP/B2',intakeBinCode:'RECV/A1',intakeCondition:'good'}};
      const receipt=row('owned-action','owned_stock_movement','Reviewed shop-owned stock action','recorded',{...d.data,sku:'OWN-LAMP',newStatus:'received',newVersion:2,recordedOn:'2026-12-28'});rows.push(receipt);return r.fulfill({status:201,json:receipt});
    }
    if(d.kind==='bin_transfer'){
      expect(d.data).toMatchObject({stockId:'fixture-bin-lamp',sku:'STORE-LAMP-01',reviewed:true});
      const stock=rows.find(item=>item.id===d.data.stockId)!;
      expect(d.data.expectedVersion).toBe(stock.version);
      expect(d.data.expectedFrom).toBe(stock.data.binCode??null);
      const id='bin-event-'+d.data.reference;
      const destination=String(d.data.destination).toUpperCase();
      rows[rows.indexOf(stock)]={...stock,data:{...stock.data,binCode:destination,binTransferId:id},version:stock.version+1};
      if(d.data.correctsId)expect(d.data).toMatchObject({correctsId:'bin-event-BIN-BROWSER-2',
        expectedFrom:'SHOP/DISPLAY/Z9',destination:'SHOP/FLOOR/A2',reference:'BIN-BROWSER-CORRECT'});
      const audited=row(id,'bin_transfer','Stock bin movement','recorded',{...d.data,stockTitle:stock.title,destination,
        stageAtMove:stock.status,newVersion:stock.version+1});
      rows.push(audited);
      if(path==='binary-bin-move-conflicting'){
        rows[rows.indexOf(audited)]={...audited,data:{...audited.data,destination:'SHOP/FLOOR/Z7'}};
        return r.fulfill({status:201,json:{...audited,data:{...audited.data,expectedVersion:9}}});
      }
      if(path==='bin-correction-wrong-response'&&d.data.correctsId)
        return r.fulfill({status:201,json:{...audited,data:{...audited.data,correctsId:'another-bin-move'}}});
      if(path==='binary-bin-move-lost')return r.abort('failed');
      return r.fulfill({status:201,json:audited});
    }
    if(d.kind==='markdown_withdrawal'){
      expect(d.data).toMatchObject({planId:'fixture-unapplied-plan',stockId:'fixture-unapplied-stock',expectedVersion:1,
        oldCents:9500,newCents:7100,reference:'STOP-PHONE-071',reviewed:true});
      const saved=row('confirmed-stop-071','markdown_withdrawal','Withdrawn markdown plan','withdrawn',{
        ...d.data,sku:'WITHDRAW-PLATE',withdrawnOn:new Date().toISOString().slice(0,10),
      });
      rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='markdown_plan'){
      expect(d.data).toMatchObject({stockId:'fixture-markdown-1',expectedVersion:1,oldCents:9500,newCents:8201,
        reference:'MD-NEW-071',reviewed:true});
      const saved=row('fixture-plan-new','markdown_plan','New proposed markdown','scheduled',
        {...d.data,sku:'MD-PLATE',stockTitle:'Plate'});
      rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='markdown_application'){
      expect(d.data).toEqual({planId:'fixture-plan-due',reviewed:true});
      const stock=rows.find(item=>item.id==='fixture-markdown-due-stock')!;
      rows[rows.indexOf(stock)]={...stock,version:stock.version+1,data:{...stock.data,askingPriceCents:7901}};
      const saved=row('fixture-apply-1','markdown_application','Applied markdown','applied',
        {planId:'fixture-plan-due',stockId:stock.id,reference:'MD-DUE-071',oldCents:9500,newCents:7901,priorVersion:stock.version,newVersion:stock.version+1,appliedOn:new Date().toISOString().slice(0,10)});
      rows.push(saved);
      if(path==='markdown-wrong-application')return r.fulfill({status:201,json:{...saved,id:'unverified-audit',data:{...saved.data,newCents:7902}}});
      return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='return_medium_review'){
      expect(d.data).toMatchObject({returnId:'phone-recorded-return',returnVersion:1,cents:2001,
        refundReference:'PHONE-OUTSIDE-REFUND-01',medium:'external_card',priorReviewId:null,reviewed:true});
      const saved=row('phone-medium-evidence','return_medium_review','Reviewed original refund medium','recorded',{
        ...d.data,fundsMoved:false,creditIssued:false,recordedOn:new Date().toISOString().slice(0,10),
      });
      rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='checkout_line_return'){
      expect(d.data).toMatchObject({checkoutId:'untaxed-phone-receipt',stockId:'phone-refund-item-a',expectedVersion:1,
        originalReference:'UNTAXED-PHONE-01',refundReference:'PHONE-OUTSIDE-REFUND-01',
        refundedItemCents:2001,disposition:'quarantine',reviewed:true});
      const stock=rows.find(record=>record.id===d.data.stockId)!;
      rows[rows.indexOf(stock)]={...stock,status:'sale_returned',version:stock.version+1,data:{
        ...stock.data,returnReceiptId:'phone-recorded-return',refundedItemCents:2001,returnConsignorCents:1201,
      }};
      const saved=row('phone-recorded-return','checkout_line_return','Recorded original checkout line return','recorded',{
        ...d.data,sku:'RETURN-A',basketSize:2,consignorShareReversalCents:1201,shopShareReversalCents:800,
      });
      rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='intake_split_exception'){
      expect(d.data).toMatchObject({agreementId:'exception-agreement',agreementVersion:1,baseShareBps:6025,exceptionShareBps:5750,verified:true});
      const receipt=row('exception-receipt','intake_split_exception','Reviewed one-item split exception','recorded',{...d.data,
        receivedOn:new Date().toISOString().slice(0,10),agreementEffectiveOn:new Date().toISOString().slice(0,10),stockId:'exception-stock'});
      rows.push(receipt,row('exception-stock','stock_item',d.data.itemTitle,'received',{sku:d.data.sku,
        consignorShareBps:5750,askingPriceCents:d.data.askingCents,intakeSplitExceptionId:'exception-receipt'}));
      return r.fulfill({status:201,json:path==='phone-split-exception'?{...receipt,data:{...receipt.data,agreementVersion:2}}:receipt});
    }
    if(d.kind==='batch_intake'){
      expect(d.data).toMatchObject({consignorId:'batch-owner',reference:'BATCH-PHONE-007',consignorShareBps:6025,verified:true});
      const requested=JSON.parse(d.data.rowsA);
      expect(requested.map((line:{sku:string})=>line.sku)).toEqual(['BATCH-PHONE-A','BATCH-PHONE-B']);
      expect(requested.map((line:{askingCents:number})=>line.askingCents)).toEqual([2001,4500]);
      expect(JSON.parse(d.data.rowsB)).toEqual([]);
      const recorded=requested.map((line:{title:string;sku:string;askingCents:number;condition:string;category:string},i:number)=>{
        const id='fixture-batch-'+i;
        rows.push(row(id,'stock_item',line.title,'received',{sku:line.sku,askingPriceCents:line.askingCents,
          consignorShareBps:6025,batchIntakeId:'fixture-batch-receipt',batchCondition:line.condition,batchCategory:line.category}));
        return {...line,id};
      });
      const receipt=row('fixture-batch-receipt','batch_intake','Reviewed batch intake','recorded',{
        ...d.data,itemCount:recorded.length,receiptRows:JSON.stringify(recorded),receivedOn:new Date().toISOString().slice(0,10),
      });
      rows.push(receipt);
      const wrong=path==='batch-intake-uncertain';
      return r.fulfill({status:201,json:wrong?{...receipt,data:{...receipt.data,reference:'DIFFERENT-BATCH'}}:receipt});
    }
    if(d.kind==='intake_floor_resolution'){
      expect(d.data).toMatchObject({expectedFinding:'damaged',handoffVersion:1,verified:true});
      const previous=rows.find(record=>record.id===d.data.stockId)!;
      expect(previous.data.sku).toBe('BATCH-PHONE-B');
      expect(d.data.stockVersion).toBe(previous.version);
      const source=rows.find(record=>record.id===d.data.handoffId)!;
      const observation=(JSON.parse(String(source.data.recordedRows)) as Array<{id:string;version:number}>).find(item=>item.id===previous.id)!;
      const provenance={batchId:String(source.data.batchId),originalObservedVersion:observation.version};
      if(d.data.decision==='retain_received'){
        expect(d.data).toMatchObject({retainedReason:'condition_unresolved',reference:'SYNTH-KEEP-PHONE'});
        const retained=row('fixture-kept-receiving','intake_floor_resolution','Inspected and left in receiving','recorded',{
          ...d.data,...provenance,originalBatchVersion:Number(source.data.batchVersion),sku:String(previous.data.sku),recordedOn:new Date().toISOString().slice(0,10),
        });
        rows.push(retained);return r.fulfill({status:201,json:retained});
      }
      rows[rows.indexOf(previous)]={...previous,status:'on_floor',version:previous.version+1};
      const resolution=row('fixture-floor-release','intake_floor_resolution','Reviewed floor release','recorded',{
        ...d.data,...provenance,sku:String(previous.data.sku),recordedOn:new Date().toISOString().slice(0,10),resultingVersion:previous.version+1});
      rows.push(resolution);return r.fulfill({status:201,json:resolution});
    }
    if(d.kind==='intake_review'){
      const batch=rows.find(record=>record.id===d.data.batchId)!;
      expect(d.data.batchVersion).toBe(batch.version);
      const observed=JSON.parse(String(d.data.observationsA));
      expect(observed.map((line:{result:string})=>line.result)).toEqual(['present','damaged']);
      const original=JSON.parse(String(batch.data.receiptRows));
      const receipt=row('fixture-handoff-review','intake_review','Reviewed intake handoff','recorded',
        {...d.data,discrepancies:1,recordedRows:JSON.stringify(observed.map((line:{id:string;result:string})=>({
          ...line,sku:original.find((item:{id:string})=>item.id===line.id).sku,
        })))});
      rows.push(receipt);return r.fulfill({status:201,json:receipt});
    }
    if(d.kind==='pos_unknown_resolution'){
      expect(d.data).toMatchObject({sourceId:'unknown-fingerprint-phone',sourceSha256:'9'.repeat(64),rowNumber:3,
        stockId:'unknown-tag-resolved',expectedVersion:1,observedSku:'NEW-EXACT-TAG',reference:'UNKNOWN-PHONE-007',reviewed:true});
      const saved=row('unknown-resolution-phone','pos_unknown_resolution','Reviewed originally unknown POS SKU','resolved',{
        ...d.data,stockTitle:'New inventory lamp',stageAtReview:'on_floor',originalDisposition:'missing_sku',reviewerId:'manager-phone-fixture',
      });
      rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='pos_sale_association'){
      expect(d.data).toMatchObject({sourceId:'saved-pos-fingerprint',sourceSha256:'e'.repeat(64),rowNumber:2,
        stockId:'pos-already-sold',expectedVersion:1,sourceSku:'POS-TAG-01',sourceSaleOn:'2026-12-10',
        externalReference:'POS-NATIVE-REF-01',reviewed:true});
      const association=row('pos-linked-once','pos_sale_association','Manager-attested POS sale association','recorded',{
        ...d.data,checkoutId:'native-receipt-01',basisCents:2001,managerId:'synthetic-manager-01',
      });
      rows.push(association);return r.fulfill({status:201,json:association});
    }
    if(d.kind==='custody_terms'){
      expect(d.data).toMatchObject({consignorId:'terms-shop-fixture',saleWindowDays:45,minimumNoticeDays:10,donationAllowed:false,
        sourceReference:'TERMS-PHONE-01',reviewed:true});
      const saved=row('terms-phone-01','custody_terms','Consignor custody terms','recorded',d.data);
      rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='pickup_queue_review'){
      expect(d.data).toMatchObject({stockId:'desk-queue-open',expectedVersion:1,lastReviewId:null,
        outcome:'escalate_review',reference:'QUEUE-PHONE-01',reviewed:true});
      const saved=row('saved-queue-review','pickup_queue_review','Internal pickup follow-up','recorded',{
        ...d.data,reviewNumber:1,reviewedOn:new Date().toISOString().slice(0,10),reviewerId:'manager-fixture',
      });
      rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='cycle_discrepancy_review'){
      if(d.data.outcome==='located_after_recount'){
        expect(d.data).toMatchObject({countId:'sealed-by-other',stockId:'recount-fixture-item',expectedVersion:1,
          originalReviewId:'saved-recount',originalReviewVersion:1,reference:'RECOUNT-RECOVERY-PHONE',reviewed:true});
        const recovered=row('saved-recovery','cycle_discrepancy_review','Confirmed physical recovery','reviewed',{
          sku:'RECOUNT-DISH',countReference:'COUNT-OTHER',...d.data,reviewerId:'second-manager-fixture',
        });
        rows.push(recovered);return r.fulfill({status:201,json:recovered});
      }
      expect(d.data).toEqual({countId:'sealed-by-other',stockId:'recount-fixture-item',expectedVersion:1,
        outcome:'still_missing',reference:'RECOUNT-PHONE-001',reason:'Checked both floor bins and the fitting-room shelf.',reviewed:true});
      const reviewed=row('saved-recount','cycle_discrepancy_review','Independent count discrepancy review','reviewed',
        {sku:'RECOUNT-DISH',countReference:'COUNT-OTHER',...d.data,reviewerId:'other-manager-fixture',reviewedByMe:true});
      if(path==='bad-recount-result')return r.fulfill({status:201,json:{...reviewed,data:{...reviewed.data,sku:'WRONG-DISH'}}});
      rows.push(reviewed);return r.fulfill({status:201,json:reviewed});
    }
    if(d.kind==='cycle_count'){
      expect(d.data.reviewed).toBe(true);
      expect(d.data.reference).toBe('COUNT-ISSUE-071');
      expect(JSON.parse(d.data.selection)).toEqual(rows.map((item,i)=>[item.id,item.version,i?'missing':'seen']));
      const record=row('fixture-cycle-071','cycle_count','Inventory cycle count','recorded',{
        reference:d.data.reference,discrepancy:d.data.discrepancy,expectedCount:2,seenCount:1,missingCount:1,sealedByMe:true,
        lines:JSON.stringify(rows.map((item,i)=>({id:item.id,sku:item.data.sku,title:item.title,version:item.version,observation:i?'missing':'seen'}))),
      });
      rows.push(record);return r.fulfill({status:201,json:record});
    }
    if(d.kind==='recorded_cart'){
      const priced=path==='manager-pricing-phone';
      if(path==='drawer-phone'){
        expect(d.data.tenderReference).toBe('OUTSIDE-DRAWER-071');
        expect(d.data.drawerShiftId).toBe(drawerFixture?.id);
      }else expect(d.data.tenderReference).toBe(priced?'REVIEWED-PRICE':'OUTSIDE-070');
      expect(d.data.externalTaxCents).toBe(priced?203:125);
      expect(d.data.recordedTenderCents).toBe(priced?3004:3226);
      if(priced)expect(JSON.parse(d.data.pricingReview)).toEqual({taxRateBps:725,reason:'approved_promotion',discounts:[{id:'stock-cart-a',cents:100},{id:'stock-cart-b',cents:200}]});
      const requested=JSON.parse(d.data.itemRefs) as Array<{id:string;version:number;askingCents:number}>;
      expect(requested.length).toBe(2);
      const lines=requested.map(line=>{
        const item=rows.find(record=>record.id===line.id)!;
        expect(item.status).toBe('held');
        expect(item.version).toBe(line.version);
        const discountCents=priced?(item.id==='stock-cart-a'?100:200):0;
        const proceedsCents=line.askingCents-discountCents;
        const saved={...item,status:'sold',version:item.version+1,data:{...item.data,saleCents:proceedsCents}};
        rows[rows.indexOf(item)]=saved;
        return {id:item.id,title:item.title,sku:item.data.sku,proceedsCents,...(priced?{askingCents:line.askingCents,discountCents,consignorShareBps:item.data.consignorShareBps}:{})};
      });
      const lost=path==='checkout-recovery-phone';
      const receipt=row('11111111-1111-4111-8111-111111111111','recorded_cart','Recorded checkout','recorded',{
        ...d.data,itemCount:2,proceedsCents:priced?2801:3101,receiptLines:JSON.stringify(lines),
      });
      rows.push(receipt);
      if(lost)return r.abort();
      if(path==='checkout-wrong-basket-receipt')return r.fulfill({status:201,json:{...receipt,
        id:'22222222-2222-4222-8222-222222222222',data:{...receipt.data,
          receiptLines:JSON.stringify([{...lines[0],id:'wrong-stock'},lines[1]])}}});
      return r.fulfill({status:201,json:receipt});
    }
    if(d.kind==='payout_approval_request'){
      expect(d.data).toMatchObject({worksheetId:'reviewed-payout-sheet',fingerprint:'a'.repeat(64),expectedCents:1808,minimumCents:1000,policyReference:'SHOP-MIN-10',reference:'APPROVAL-REQUEST',reviewed:true});const saved=row('approval-request','payout_approval_request','Reviewed payout approval request','recorded',{...d.data,statementId:'payout-close',consignorId:'payout-party',eligible:true,recordedByMe:true});rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='payout_approval_decision'){
      expect(d.data).toMatchObject({requestId:'approval-request',worksheetId:'reviewed-payout-sheet',decision:'approved',reference:'APPROVAL-DECISION',reviewed:true});const saved=row('approval-decision','payout_approval_decision','Independent payout worksheet decision','recorded',{...d.data,requestedBy:'requesting-manager',reviewedBy:'independent-bookkeeper',reviewedOn:new Date().toISOString().slice(0,10),recordedByMe:true});rows.push(saved);return r.fulfill({status:201,json:saved});
    }
    if(d.kind==='payout_worksheet'){
      expect(d.data.statementId).toBe('payout-close');
      const worksheet=row('reviewed-payout-sheet',d.kind,d.title,d.status,{...d.data,fingerprint:'a'.repeat(64),totalCents:1808,month:'2020-01',periodThrough:'2020-01-31',itemCount:2,
        consignorTitle:'Snapshot party',consignorReference:'REF-SNAPSHOT',worksheetLines:JSON.stringify([
          {id:'payout-a',sku:'A-01',title:'Lamp',version:1,consignorCents:603},
          {id:'payout-b',sku:'B-01',title:'Table',version:1,consignorCents:1205},
        ])});
      rows.push(worksheet);
      return r.fulfill({status:201,json:worksheet});
    }
    if(d.kind==='recorded_batch_payout'){
      expect(d.data.worksheetId).toBe('reviewed-payout-sheet');
      expect(d.data.recordedPayoutCents).toBe(1808);
      expect(d.data.externalPayoutRef).toBe('SYNTH-CHECK-004');
      const sheet=rows.find(r=>r.id===d.data.worksheetId)!;
      const record=row('recorded-outside-payout',d.kind,d.title,d.status,{...d.data,consignorId:'payout-party',statementId:sheet.data.statementId,
        itemCount:sheet.data.itemCount,worksheetLines:sheet.data.worksheetLines});
      rows.push(record);
      return r.fulfill({status:201,json:path==='payout-wrong-readback'?{...record,data:{...record.data,externalPayoutRef:'MISMATCHED-REF'}}:record});
    }
    const closed=d.kind==='period_statement';
    if(closed&&path==='reviewed-close'){
      reviewedClosePosts++;expect(d.data.reviewDigest).toBe((reviewedClosePosts===1?'d':'e').repeat(64));
      expect(Object.keys(d.data).sort()).toEqual(['consignorId','month','reviewDigest']);
      if(reviewedClosePosts===1)return r.fulfill({status:409,json:{error:'Reviewed source changed.',code:'INDUSTRY_STATE_CONFLICT'}});
      if(reviewedClosePosts===3){const original=rows.find(row=>row.kind==='period_statement');return r.fulfill({status:200,json:original});}
    }
    const data=closed?{consignorId:d.data.consignorId,month:d.data.month,consignorTitle:'Pinned shop owner',consignorReference:'PIN-007',
      ...closeTotals(d.data.month),sourceDigest:'c'.repeat(64)}:
      d.kind==='period_adjustment'?{...d.data,originalShareCents:1200,effectiveOn:'2020-02-01'}:d.data;
    if(d.kind==='period_adjustment'){
      expect(d.data.adjustmentCents).toBe(-245);
      expect(d.data.effectiveOn).toBeUndefined();
      expect(d.data.statementId).toBe('correction-close');
      expect(d.data.saleId).toBe('correction-sale');
    }
    if(closed&&path!=='reviewed-close')expect(Object.keys(d.data).sort()).toEqual(['consignorId','month']);
    const saved=row('new-'+rows.length,d.kind,d.title,d.status,data);rows.push(saved);
    if(closed&&path==='reviewed-close'&&reviewedClosePosts===2)return r.abort();
    return r.fulfill({status:201,json:saved});
  }
  return r.abort();
 });
 await page.goto('https://desk.invalid/'+path);await page.addStyleTag({content:css});await page.addScriptTag({content:js});
}

for(const width of [390,1440]){
 test('empty consignor setup shows only actionable entry and unlocks terms after saving at '+width+'px',async({page})=>{
  await page.setViewportSize({width,height:900});
  const rows:Row[]=[];
  await start(page,'first-consignor-'+width,rows);
  await page.getByRole('button',{name:'Add your first consignor',exact:true}).click();
  const name=page.getByLabel('Name or business');
  await expect(name).toBeFocused();
  await expect(page.getByText('Add a consignor first. Their split agreement and custody terms become available after saving.')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Record a consignor agreement'})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Consignor custody terms'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({path:test.info().outputPath('first-consignor-'+width+'.png')});
  await name.fill('First shop consignor');
  await page.getByLabel('Shop reference').fill('FIRST-SHOP-001');
  await page.getByRole('button',{name:'Save consignor',exact:true}).click();
  await expect(page.getByRole('region',{name:'Consignor directory'}).getByText('First shop consignor',{exact:true})).toBeVisible();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({kind:'consignor',title:'First shop consignor',data:{reference:'FIRST-SHOP-001'}});
  await expect(page.getByLabel('Agreement consignor').locator('option',{hasText:'First shop consignor'})).toHaveCount(1);
  await expect(page.getByLabel('Custody consignor').locator('option',{hasText:'First shop consignor'})).toHaveCount(1);
  await expect(page.getByRole('region',{name:'Consignment agreement history'})).toBeVisible();
 });
}

test('consignor setup retains old agreement and custody history without an eligible consignor',async({page})=>{
 await start(page,'historical-consignor-only',[
  row('old-agreement','consignor_agreement','Old agreement','recorded',{consignorId:'unavailable-owner',effectiveOn:'2026-01-01',consignorShareBps:6000}),
  row('old-terms','custody_terms','Old custody terms','recorded',{consignorId:'unavailable-owner',effectiveOn:'2026-01-01',saleWindowDays:30,minimumNoticeDays:10,donationAllowed:false,sourceReference:'TERMS-OLD'}),
 ]);
 await page.getByRole('button',{name:'Consignors',exact:true}).click();
 await expect(page.getByRole('region',{name:'Consignment agreement history'}).getByText(/60.00%/)).toBeVisible();
 await expect(page.getByRole('region',{name:'Consignor custody terms'}).getByRole('heading',{name:'Custody terms history'})).toBeVisible();
 await expect(page.getByRole('form',{name:'Record approved custody terms'})).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'Record a consignor agreement'})).toHaveCount(0);
});

test('manager previews one internal consignor statement with active stock and no private references on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const sources=[row('doc-preview-source','period_statement','Private archive title','closed',{
   month:'2026-11',consignorTitle:'Preview consignor',tenderReference:'PRIVATE-REFERENCE',consignorReference:'PRIVATE-PARTY',
 })];
 await start(page,'consignor-doc-phone',sources);
 await page.getByRole('button',{name:'Payable proof',exact:true}).click();
 await page.getByText('Preview a consignor-facing statement',{exact:true}).click();
 const form=page.getByRole('form',{name:'Choose consignor document'});
 await form.getByLabel('Closed statement for document').selectOption('doc-preview-source');
 await form.getByRole('button',{name:'Preview statement and stock'}).click();
 const doc=page.getByRole('article',{name:'Consignor statement document preview'});
 await expect(page.getByRole('alert').filter({hasText:'did not match the selected statement and stock page'})).toBeVisible();
 await expect(doc).toHaveCount(0);
 await form.getByRole('button',{name:'Preview statement and stock'}).click();
 await expect(doc.getByRole('heading',{name:'Preview consignor'})).toBeVisible();
 await expect(doc.getByText('Balance at period close: $15.00')).toBeVisible();
 await expect(doc.getByText('Display-safe lamp · PREVIEW-01 · On floor · $25.21 asking')).toBeVisible();
 await expect(doc.getByText(/PRIVATE-REFERENCE|PRIVATE-PARTY|doc-preview-source/)).toHaveCount(0);
 await expect(doc.getByRole('button',{name:/send|share|publish|release|print/i})).toHaveCount(0);
 expect(sources).toHaveLength(1);
});
test('manager traces a settled line to its original worksheet and separates manual evidence on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const party='witness-party',archive='witness-archive',worksheet='witness-worksheet';
 const rows=[row(party,'consignor','Witness consignor','active',{reference:'SYNTH-PARTY'}),
  row(archive,'period_statement','Closed native archive','closed',{month:'2026-11',periodThrough:'2026-11-30',sourceDigest:'a'.repeat(64),consignorId:party,consignorTitle:'Witness consignor',closingCents:603}),
  row(worksheet,'payout_worksheet','Original worksheet','draft',{consignorId:party,consignorTitle:'Witness consignor',
    month:'2026-11',statementId:archive,periodThrough:'2026-11-30',totalCents:603,itemCount:1,worksheetLines:JSON.stringify([{id:'reported-1',sku:'LAMP-1',title:'Original lamp',version:1,consignorCents:603}])}),
  row('witness-receipt','recorded_batch_payout','Recorded outside payout','recorded',{consignorId:party,worksheetId:worksheet,statementId:archive,itemCount:1,
    worksheetLines:JSON.stringify([{id:'reported-1',sku:'LAMP-1',title:'Original lamp',version:1,consignorCents:603}]),
    externalPayoutRef:'SYNTH-BATCH-REF',externalPaidOn:'2026-12-02',recordedPayoutCents:603,externalMethod:'external_check'})];
 await start(page,'witness-review-phone',rows);
 await page.getByRole('button',{name:'Payable proof',exact:true}).click();
 await page.getByText('Trace settlement witnesses by item',{exact:true}).click();
 const form=page.getByRole('form',{name:'Choose settlement witness period'});
 await form.getByLabel('Closed statement for witness review').selectOption(archive);
 await form.getByRole('button',{name:'Find original settlement witnesses'}).click();
 const proof=page.getByRole('region',{name:'Original settlement witnesses'});
 await expect(proof.getByText('Manual settlement, amount not independently retained')).toBeVisible();
 await expect(proof.getByText('Exact original witness line: $6.03',{exact:true})).toBeVisible();
 await proof.getByRole('button',{name:'Open original payout worksheet'}).click();
 const existing=page.getByRole('region',{name:'External payout worksheets'});
 await expect(existing.getByText(/external reference SYNTH-BATCH-REF/)).toBeVisible();
 expect(rows).toHaveLength(4);
});
test('390px rejects settlement witnesses for the wrong statement, digest, consignor, or page',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('witness-archive','period_statement','Closed native archive','closed',{
   month:'2026-11',periodThrough:'2026-11-30',sourceDigest:'a'.repeat(64),consignorId:'witness-party',consignorTitle:'Witness consignor',closingCents:603})];
 const methods:string[]=[];
 page.on('request',req=>{if(new URL(req.url()).pathname.includes('/settlement-witnesses/'))methods.push(req.method());});
 await start(page,'witness-wrong-source',rows);
 await page.getByRole('button',{name:'Payable proof',exact:true}).click();
 await page.getByText('Trace settlement witnesses by item',{exact:true}).click();
 const form=page.getByRole('form',{name:'Choose settlement witness period'});
 await form.getByLabel('Closed statement for witness review').selectOption('witness-archive');
 const load=form.getByRole('button',{name:'Find original settlement witnesses'});
 const proof=page.getByRole('region',{name:'Original settlement witnesses'});
 for(let i=0;i<4;i++){
   await load.click();
   await expect(page.getByRole('alert')).toContainText('Witness evidence did not match');
   await expect(proof).toHaveCount(0);
   await expect(page.getByRole('button',{name:'Open original payout worksheet'})).toHaveCount(0);
 }
 await load.click();
 await expect(proof.getByText('Exact original witness line: $6.03',{exact:true})).toBeVisible();
 expect(methods).toEqual(['GET','GET','GET','GET','GET']);
 expect(rows).toHaveLength(1);
});
test('manager compares selected and remaining unpaid shares without recording a payout on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const archives=[row('bookkeeper-subset','period_statement','Closed native statement','closed',{month:'2026-11',periodThrough:'2026-11-30',consignorId:'subset-seller',consignorTitle:'Subset shop',closingCents:1958})];
 await start(page,'payable-subset-phone',archives);
 await page.getByRole('button',{name:'Payable proof',exact:true}).click();
 await page.getByText('Review a subset of unpaid items',{exact:true}).click();
 const form=page.getByRole('form',{name:'Load payout subset'});
 await form.getByLabel('Statement for subset review').selectOption('bookkeeper-subset');
 await form.getByRole('button',{name:'Load current unpaid lines'}).click();
 const panel=page.getByRole('region',{name:'Payout subset review'});
 await panel.getByRole('checkbox',{name:/LAMP-01/}).check();
 await expect(panel.getByText('Verify the current selection before relying on selected and remaining totals.')).toBeVisible();
 await panel.getByRole('button',{name:'Verify selected unpaid shares (1/24)',exact:true}).click();
 for(const text of ['Selected unpaid: $6.03','Identified unpaid left after selection: $12.05','Settlement recorded after period: $1.00',
  'Reversals recorded after period: $0.25','Unreconciled difference: $0.25','Unresolved source records: 1']){
  await expect(panel.getByText(text,{exact:true})).toBeVisible();
 }
 await expect(panel.getByText(/do not use this as payout authorization/)).toBeVisible();
 expect(archives[0].data.closingCents).toBe(1958);
 expect(archives).toHaveLength(1);
});
for(const source of ['version','cent'] as const)test('phone payout subset hides mismatched '+source+' evidence about a selected share',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const archive=row('bookkeeper-subset','period_statement','Closed native statement','closed',
   {month:'2026-11',periodThrough:'2026-11-30',consignorId:'subset-seller',consignorTitle:'Subset shop',closingCents:1958});
 const decisionReads:unknown[]=[],otherWrites:string[]=[];
 page.on('request',req=>{
   if(req.method()==='GET')return;
   if(new URL(req.url()).pathname.endsWith('/payout-subset-preview'))decisionReads.push(req.postDataJSON());
   else otherWrites.push(req.method());
 });
 await start(page,'payable-subset-'+source+'-drift',[archive]);
 await page.getByRole('button',{name:'Payable proof',exact:true}).click();
 await page.getByText('Review a subset of unpaid items',{exact:true}).click();
 const form=page.getByRole('form',{name:'Load payout subset'});
 await form.getByLabel('Statement for subset review').selectOption(archive.id);
 await form.getByRole('button',{name:'Load current unpaid lines'}).click();
 const panel=page.getByRole('region',{name:'Payout subset review'});
 await panel.getByRole('checkbox',{name:/LAMP-01/}).check();
 await panel.getByRole('button',{name:'Verify selected unpaid shares (1/24)',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('Payout evidence no longer matches');
 await expect(panel).toHaveCount(0);
 await form.getByRole('button',{name:'Load current unpaid lines'}).click();
 await expect(panel.getByRole('checkbox',{name:/LAMP-01/})).not.toBeChecked();
 await expect(panel.getByText('Selected unpaid: $0.00',{exact:true})).toBeVisible();
 expect(decisionReads).toEqual([
   {statementId:archive.id,version:1,selection:[]},
   {statementId:archive.id,version:1,selection:[{id:'subset-lamp',version:3}]},
   {statementId:archive.id,version:1,selection:[]},
 ]);
 expect(otherWrites).toEqual([]);
 expect(archive.data.closingCents).toBe(1958);
});
test('manager sees archived payable cents, opens signed source lines, and never displays mismatched evidence',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await start(page,'payable-proof',[
  row('bookkeeper-good','period_statement','Valid archive','closed',{month:'2026-11',consignorTitle:'Example shop'}),
  row('bookkeeper-bad','period_statement','Older archive','closed',{month:'2026-10',consignorTitle:'Example shop'}),
 ]);
 await page.getByRole('button',{name:'Payable proof',exact:true}).click();
 const proof=page.getByRole('region',{name:'Payable roll-forward proof'});
 const form=proof.getByRole('form',{name:'Review archived proof'});
 await form.getByLabel('Archived statement').selectOption({label:'2026-11 · Example shop'});
 await page.route('**/industry-operations/payable-proof/bookkeeper-good?offset=0',route=>{
  expect(route.request().method()).toBe('GET');
  expect(route.request().headers()['x-tenant-id']).toBe('tenant-fixture');
  return route.fulfill({json:{archive:{id:'different-archive',month:'2026-11',consignorTitle:'Example shop',
    openingCents:900,salePayableCents:0,recordedPaidCents:0,recordedReturnCents:0,adjustmentCents:0,closingCents:900,
    sourceDigest:'3'.repeat(64)},proof:{verified:true,reason:null,basis:{kind:'retained_preperiod_facts'},totalSources:0,nextOffset:null,lines:[]}}});
 },{times:1});
 await form.getByRole('button',{name:'Verify archived sources'}).click();
 await expect(proof.getByRole('alert')).toContainText('did not match this archived statement or source page');
 await expect(proof.getByRole('region',{name:'Archived payable totals'})).toHaveCount(0);
 await expect(proof.getByRole('region',{name:'Verified payable source lines'})).toHaveCount(0);
 await expect(form.getByLabel('Archived statement')).toHaveValue('bookkeeper-good');
 await form.getByRole('button',{name:'Verify archived sources'}).click();
 await expect(proof.getByText('Closing payable: $9.55',{exact:true})).toBeVisible();
 const sources=proof.getByRole('region',{name:'Verified payable source lines'});
 await expect(sources.getByText('Opening matches preceding archive prior-archive-123',{exact:true})).toBeVisible();
 await sources.getByText('2026-11-01 · Signed correction · -$2.45',{exact:true}).click();
 await expect(sources.getByText('Correction record synthetic-correction',{exact:true})).toBeVisible();
 await form.getByLabel('Archived statement').selectOption({label:'2026-10 · Example shop'});
 await form.getByRole('button',{name:'Verify archived sources'}).click();
 await expect(proof.getByRole('alert')).toContainText('Retained source records do not match');
 await expect(proof.getByText('Closing payable: $12.00',{exact:true})).toBeVisible();
 await expect(sources).toHaveCount(0);
});

test('phone manager finds same-name archives by reference and verifies only the selected closes',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const first={id:'e0a0d265-bb95-423f-8ec4-5376a9ba2fd7',consignorId:'f76fca05-a446-42b6-a274-04ccc7fa0ec7',month:'2026-11',sourceDigest:'1'.repeat(64),closingCents:955};
 const second={id:'926b9473-110e-4b75-b6b5-acee219a98d6',consignorId:'9b80c309-e627-4de5-a0fd-913f77fc2a44',month:'2026-11',sourceDigest:'2'.repeat(64),closingCents:-125};
 const sameName={...first,id:'b0a0d265-bb95-423f-8ec4-5376a9ba3fd7',consignorId:'a76fca05-a446-42b6-a274-04ccc7fa0ec7',closingCents:2500};
 await start(page,'close-coverage-phone',[
   row(first.id,'period_statement','Original close','closed',{...first,consignorTitle:'North shelf'}),
   row(second.id,'period_statement','Other close','closed',{...second,consignorTitle:'South shelf'}),
   row(sameName.id,'period_statement','Different consignor','closed',{...sameName,consignorTitle:'North shelf'}),
 ]);
 let corrupt=false;
 const calls:string[][]=[];
 await page.route('**/industry-operations/payable-proof/*',async route=>{
   const url=new URL(route.request().url());
   const id=url.pathname.split('/').at(-1);
   calls.push([route.request().method(),id??'']);
   const pin=id===first.id?first:id===second.id?second:null;
   if(!pin){await route.fulfill({status:404,json:{error:'Not found'}});return;}
   await route.fulfill({json:{archive:{...pin,sourceDigest:corrupt&&id===second.id?'3'.repeat(64):pin.sourceDigest},proof:{verified:true}}});
 });
 await page.getByRole('button',{name:'Payable proof',exact:true}).click();
 await page.getByText('Compare archived closes across consignors',{exact:true}).click();
 const coverage=page.getByRole('region',{name:'Selected archived close coverage'});
 await coverage.getByLabel('Month for close coverage').selectOption('2026-11');
 const filter=coverage.getByRole('searchbox',{name:'Find archived closes'});
 await filter.fill('North shelf');
 await expect(coverage.getByRole('checkbox')).toHaveCount(2);
 await filter.fill(first.id.slice(-6).toUpperCase());
 await expect(coverage.getByRole('checkbox')).toHaveCount(1);
 await coverage.getByRole('checkbox',{name:/North shelf.*ba2fd7/}).check();
 await filter.fill('not in the archives');
 await expect(coverage.getByText('No matching archives in this month.')).toBeVisible();
 await expect(coverage.getByRole('checkbox',{name:/North shelf.*ba2fd7/})).toBeChecked();
 await filter.fill(second.id);
 await coverage.getByRole('checkbox',{name:/South shelf.*9a98d6/}).check();
 await expect(coverage.getByRole('checkbox',{name:/North shelf.*ba2fd7/})).toBeChecked();
 await expect(coverage.getByRole('checkbox',{name:/ba3fd7/})).toHaveCount(0);
 expect(calls).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 const verify=coverage.getByRole('button',{name:'Verify selected archived closes (2/8)'});
 await verify.click();
 await expect(coverage.getByText('2 verified · 0 unknown of 2 selected closes')).toBeVisible();
 await expect(coverage.getByText('Verified positive archived closes: $9.55')).toBeVisible();
 await expect(coverage.getByText('Verified negative archived closes: -$1.25')).toBeVisible();
 corrupt=true;
 await verify.click();
 await expect(coverage.getByText('1 verified · 1 unknown of 2 selected closes')).toBeVisible();
 await expect(coverage.getByText('South shelf: Unknown evidence')).toBeVisible();
 await expect(coverage.getByText('Combined amounts withheld:',{exact:false})).toBeVisible();
 await expect(coverage.getByText('Verified positive archived closes:',{exact:false})).toHaveCount(0);
 expect(calls.map(([method,id])=>method+':'+id).sort()).toEqual([first.id,second.id,first.id,second.id].map(id=>'GET:'+id).sort());
 corrupt=false;
 await coverage.getByRole('button',{name:'Recheck only unknown archives'}).click();
 await expect(coverage.getByText('2 verified · 0 unknown of 2 selected closes')).toBeVisible();
 await expect(coverage.getByText('Verified positive archived closes: $9.55')).toBeVisible();
 expect(calls).toHaveLength(5);
 expect(calls.at(-1)).toEqual(['GET',second.id]);
});

test('manager filters consignor stock and downloads the exact local CSV with a phone viewport',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await start(page,'stock-export-phone',[row('csv-phone-consignor','consignor','CSV synthetic consignor','active',{reference:'CSV-PHONE'})]);
 await page.getByRole('button',{name:'Stock report',exact:true}).click();
 await page.getByText('Download consignor stock CSV',{exact:true}).click();
 const form=page.getByRole('form',{name:'Download consignor stock CSV'});
 await form.getByLabel('CSV consignor').selectOption({label:'CSV synthetic consignor'});
 await form.getByLabel('CSV stock lane').selectOption('sold');
 await form.getByLabel('CSV from date (UTC)').fill('2026-11-15');
 await form.getByLabel('CSV through date (UTC)').fill('2026-11-30');
 const downloading=page.waitForEvent('download');
 await form.getByRole('button',{name:'Download scoped stock CSV'}).click();
 const downloaded=await downloading;
 expect(downloaded.suggestedFilename()).toBe('consignment-stock-sold-2026-11-15-2026-11-30.csv');
 const stream=await downloaded.createReadStream(),parts:Buffer[]=[];
 for await(const fragment of stream)parts.push(Buffer.from(fragment));
 expect(Buffer.concat(parts).toString()).toBe('"stock_id","recorded_sale_cents","return_state"\r\n"fixture-source",2001,"full_return_recorded"\r\n');
 await expect(page.getByText('Stock CSV downloaded locally.',{exact:true})).toBeVisible();
});

test('manager runs the phone stock report and drills into unresolved and receipt-linked evidence',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 let stockReportReads=0;
 const writes:string[]=[];
 page.on('request',request=>{
   if(request.method()==='GET'&&new URL(request.url()).pathname==='/api/modules/consignment/industry-operations/stock-report')stockReportReads++;
   if(['POST','PATCH','PUT','DELETE'].includes(request.method()))writes.push(request.method());
 });
 await start(page,'stock-report',[]);
 await page.getByRole('button',{name:'Stock report',exact:true}).click();
 const report=page.getByRole('region',{name:'Stock aging and sell-through',exact:true});
 const run=report.getByRole('form',{name:'Run stock report'});
 await run.getByLabel('Intake cohort starts (UTC)').fill('2026-11-15');
 await run.getByLabel('Intake cohort through (UTC)').fill('2026-11-30');
 const runButton=run.getByRole('button',{name:'Run stock report'});
 const malformed={asOf:'2026-12-12T13:00:00.000Z',range:{start:'2026-11-01',end:'2026-11-30'},
   agingCounts:{},counts:{cohortIntake:0,verifiedSold:0,reversed:0,unsoldActive:0,unsoldExited:0,unresolved:0,unknownCohort:0},sellThrough:null,lines:[]};
 await page.route('**/industry-operations/stock-report?*',route=>route.fulfill({json:malformed}),{times:1});
 await runButton.click();
 await expect(report.getByRole('alert')).toContainText('The stock report could not be verified',{timeout:3000});
 await expect(report.getByRole('region',{name:'Sell-through totals'})).toHaveCount(0);
 await page.route('**/industry-operations/stock-report?*',route=>route.fulfill({json:{...malformed,
   range:{start:'2026-11-15',end:'2026-11-30'},counts:{...malformed.counts,verifiedSold:1},
   sellThrough:{sold:1,intake:1}}}),{times:1});
 await runButton.click();
 await expect(report.getByRole('alert')).toContainText('The stock report could not be verified');
 await expect(report.getByRole('region',{name:'Sell-through totals'})).toHaveCount(0);
 await runButton.click();
 await expect(report.getByRole('region',{name:'Aging totals'}).getByText('0 to 29 days: 1',{exact:true})).toBeVisible();
 await expect(report.getByRole('region',{name:'Sell-through totals'}).getByText('Sell-through unavailable until unresolved evidence is reviewed.')).toBeVisible();
 const sources=report.getByRole('region',{name:'Report stock sources'});
 const bin=sources.getByRole('combobox',{name:'Recorded stock bin'});
 const age=report.getByRole('region',{name:'Aging totals'}).getByRole('button',{name:'Show stock aged 0 to 29 days'});
 const sourceView=sources.getByRole('combobox',{name:'Show source records'});
 await age.click({timeout:2000});
 await expect(sources.getByRole('heading',{name:'Stock source records'})).toBeFocused();
 await expect(sourceView).toHaveValue('Current aging');
 await expect(sources.locator('summary')).toHaveText(['REPORT-LAMP · Desk Lamp · Unsold active']);
 await expect(age).toHaveAttribute('aria-pressed','true');
 await expect(report.getByText('Cohort intake: 3',{exact:true})).toBeVisible();
 await bin.selectOption({label:'No bin recorded'});
 await expect(sources.getByText('No source records match this view.')).toBeVisible();
 await sources.getByRole('button',{name:'Clear age range filter'}).click();
 await expect(sourceView).toHaveValue('Current aging');
 await expect(bin).toHaveValue('none');
 await expect(age).toHaveAttribute('aria-pressed','false');
 await sourceView.selectOption('All sources');
 await bin.selectOption({label:'SHOP/A1'},{timeout:2000});
 await expect(sources.locator('summary')).toHaveText(['REPORT-LAMP · Desk Lamp · Unsold active']);
 await bin.selectOption({label:'No bin recorded'});
 await expect(sources.locator('summary')).toHaveText(['REPORT-DESK · Desk · Verified sold','REPORT-VASE · Vase · Unresolved']);
 await bin.selectOption({label:'All recorded bins'});
 expect(stockReportReads).toBe(3);
 expect(writes).toEqual([]);
 await sources.getByRole('combobox',{name:'Show source records'}).selectOption('Unresolved');
 await expect(sources.getByText(/REPORT-DESK · Desk/)).toHaveCount(0);
 await sources.getByText('REPORT-VASE · Vase · Unresolved',{exact:true}).click();
 await expect(sources.getByText('Stock record stock-source-03 · Version 3 · sold',{exact:true})).toBeVisible();
 await expect(sources.getByText('Missing or inconsistent recorded stage, sale date, proceeds, checkout linkage or reversal evidence.')).toBeVisible();
 await sources.getByRole('combobox',{name:'Show source records'}).selectOption('Intake cohort');
 await sources.getByRole('searchbox',{name:'Find source by item, tag, bin or ID'}).fill('report-desk');
 await sources.getByText('REPORT-DESK · Desk · Verified sold',{exact:true}).click();
 await expect(sources.getByText('Recorded proceeds: $20.01 · 2026-11-22 UTC',{exact:true})).toBeVisible();
 await expect(sources.getByText('Linked checkout receipt-synthetic · Recorded external reference TENDER-REPORT-1',{exact:true})).toBeVisible();
});

test('manager opens the exact aging candidate in Markdowns without changing its asking price',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const stock=[row('aged-floor','stock_item','Oldest available','on_floor',{sku:'FLOOR-95',askingPriceCents:4400}),
   row('aged-newer','stock_item','Newer on floor','on_floor',{sku:'FLOOR-62',askingPriceCents:2000})];
 const writes:string[]=[];
 page.on('request',request=>{if(['POST','PATCH','PUT','DELETE'].includes(request.method()))writes.push(request.url());});
 await start(page,'aged-markdown',stock);
 await page.getByRole('button',{name:'Stock report',exact:true}).click();
 const report=page.getByRole('region',{name:'Stock aging and sell-through'});
 await report.getByLabel('Intake cohort starts (UTC)').fill('2026-11-15');
 await report.getByLabel('Intake cohort through (UTC)').fill('2026-11-30');
 await report.getByRole('button',{name:'Run stock report'}).click();
 await report.getByRole('combobox',{name:'Show source records'}).selectOption('Floor items 60+ days');
 const sources=report.getByRole('region',{name:'Report stock sources'});
 await expect(sources.locator('summary')).toHaveText(['FLOOR-95 · Oldest available · Outside cohort','FLOOR-62 · Newer on floor · Outside cohort']);
 await sources.getByText('FLOOR-95 · Oldest available · Outside cohort',{exact:true}).click();
 const review=sources.getByRole('button',{name:'Review this exact floor item for markdown',exact:true});
 await review.click();
 await expect(report.getByRole('alert')).toContainText('changed');
 await expect(page.getByRole('region',{name:'Inventory markdowns'})).toHaveCount(0);
 await sources.getByText('FLOOR-62 · Newer on floor · Outside cohort',{exact:true}).click();
 await sources.locator('details').filter({hasText:'FLOOR-62'}).getByRole('button',{name:'Review this exact floor item for markdown'}).click();
 const markdowns=page.getByRole('region',{name:'Inventory markdowns'});
 await expect(markdowns.getByRole('heading',{name:'Inventory markdowns'})).toBeFocused();
 await expect(markdowns.getByLabel('On-floor item')).toHaveValue('aged-newer');
 await expect(markdowns.getByText('Current asking price: $20.00')).toBeVisible();
 await expect(markdowns.getByLabel('New lower price (USD)')).toHaveValue('');
 await expect(markdowns.getByRole('checkbox',{name:'I reviewed the original price, new price and effective date.'})).not.toBeChecked();
 expect(writes).toEqual([]);
});

test('manager scans, assigns and transfers a physical bin; inventory can find the current bin after reload',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('fixture-bin-lamp','stock_item','Brass lamp','on_floor',{sku:'STORE-LAMP-01',askingPriceCents:4400,consignorShareBps:6000}),
  row('fixture-bin-other','stock_item','Held other','held',{sku:'HELD-BIN-01',askingPriceCents:1200,consignorShareBps:6000}),
 ];
 await start(page,'stock-bins',rows);
 await page.getByRole('button',{name:'Stock bins',exact:true}).click();
 const bins=page.getByRole('region',{name:'Stock bins',exact:true});
 const scan=bins.getByRole('textbox',{name:'Exact stock tag'});
 await scan.fill('HELD-BIN-01');await scan.press('Enter');
 await expect(bins.getByRole('alert')).toContainText('Only received or on-floor items');
 await scan.fill('store-lamp-01');await scan.press('Enter');
 const review=bins.getByRole('form',{name:'Review stock bin movement'});
 await review.getByRole('textbox',{name:'Destination bin'}).fill('SHOP/WRONG/A');
 await review.getByRole('checkbox').check();
 await scan.fill('HELD-BIN-01');
 await expect(review).toHaveCount(0);
 expect(rows.filter(row=>row.kind==='bin_transfer')).toHaveLength(0);
 await scan.fill('store-lamp-01');
 await expect(review).toHaveCount(0);
 await scan.press('Enter');
 await expect(review.getByRole('textbox',{name:'Destination bin'})).toHaveValue('');
 await expect(review.getByRole('checkbox')).not.toBeChecked();
 const move=async(from:string,to:string,reference:string)=>{
   await expect(review.getByText('Source bin: '+from,{exact:true})).toBeVisible();
   await review.getByRole('textbox',{name:'Destination bin'}).fill(to);
   await review.getByRole('textbox',{name:'Movement reference'}).fill(reference);
   await review.getByRole('textbox',{name:'Why was it moved?'}).fill('Placed on verified shelf by manager.');
   await review.getByRole('checkbox',{name:/verified the source/}).check();
   await review.getByRole('button',{name:'Record reviewed bin move'}).click();
   await expect(bins.getByText('Bin movement recorded. Price, stock stage and balances were not changed.')).toBeVisible();
 };
 await move('Unassigned','Shop/Floor/A2','BIN-BROWSER-1');
 await scan.fill('STORE-LAMP-01');await scan.press('Enter');
 await move('SHOP/FLOOR/A2','Shop/Display/Z9','BIN-BROWSER-2');
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Stock bins',exact:true}).click();
 await bins.getByText('BIN-BROWSER-2 · STORE-LAMP-01 · SHOP/FLOOR/A2 to SHOP/DISPLAY/Z9',{exact:true}).click();
 await expect(bins.getByText('Movement bin-event-BIN-BROWSER-2',{exact:true})).toBeVisible();
 const movement=rows.find(record=>record.id==='bin-event-BIN-BROWSER-2');
 await bins.getByText('Correct this latest named-bin move',{exact:true}).click();
 const correction=bins.getByRole('form',{name:'Correct bin move BIN-BROWSER-2'});
 await expect(correction).toBeVisible();
 await correction.getByLabel('Correction evidence reference').fill('BIN-BROWSER-CORRECT');
 await correction.getByLabel('Why was this location corrected?').fill('The item was physically put back on its prior shelf.');
 await correction.getByRole('checkbox').check();
 await correction.getByRole('button',{name:'Record physically verified correction'}).click();
 await expect(bins.getByText('Bin correction recorded. The original movement, price, stage and balances were preserved.')).toBeVisible();
 expect(rows.find(record=>record.id==='bin-event-BIN-BROWSER-2')).toEqual(movement);
 const updated=rows.find(record=>record.id==='fixture-bin-lamp');
 expect(updated?.data).toMatchObject({binCode:'SHOP/FLOOR/A2',binTransferId:'bin-event-BIN-BROWSER-CORRECT',askingPriceCents:4400});
 await page.getByRole('button',{name:'Inventory',exact:true}).click();
 const inventory=page.getByRole('region',{name:'Stock queue'});
 await inventory.getByRole('textbox',{name:'Search inventory'}).fill('shop/floor/a2');
 await expect(inventory.getByText('Brass lamp',{exact:true})).toBeVisible();
 await expect(inventory.getByText('Bin: SHOP/FLOOR/A2',{exact:true})).toBeVisible();
 await expect(inventory.getByText(/\$44\.00 asking/)).toBeVisible();
 await expect(inventory.getByText('Held other',{exact:true})).toHaveCount(0);
});

test('manager withdraws a future markdown and reopens its stop audit without repricing stock on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const future=new Date(Date.now()+4*86_400_000).toISOString().slice(0,10);
 const existing=row('fixture-unapplied-stock','stock_item','Withdrawn promo plate','on_floor',{
   sku:'WITHDRAW-PLATE',askingPriceCents:9500,consignorShareBps:6000,
 });
 const plan=row('fixture-unapplied-plan','markdown_plan','Original future markdown','scheduled',{
   stockId:existing.id,sku:'WITHDRAW-PLATE',stockTitle:existing.title,expectedVersion:1,oldCents:9500,newCents:7100,
   effectiveOn:future,reference:'FUTURE-PHONE-071',reason:'Previously planned promotion.',
 });
 const rows=[existing,plan];
 await start(page,'markdown-stop',rows);
 const region=page.getByRole('region',{name:'Inventory markdowns'});
 const summary=region.getByText('FUTURE-PHONE-071 · WITHDRAW-PLATE · $95.00 to $71.00',{exact:true});
 await page.getByRole('button',{name:'Markdowns',exact:true}).click();
 await summary.click();
 await region.getByText('Withdraw unapplied markdown',{exact:true}).click();
 const form=region.getByRole('form',{name:'Withdraw markdown FUTURE-PHONE-071'});
 await form.getByLabel('Withdrawal evidence reference').fill('STOP-PHONE-071');
 await form.getByLabel('Why withdraw this plan?').fill('Manager canceled the promotion before it started.');
 await form.getByRole('checkbox',{name:/verified the original plan and current asking price/}).check();
 await form.getByRole('button',{name:'Record markdown withdrawal'}).click();
 await expect(region.getByText('Markdown withdrawn. Stock price and sales history were not changed.',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Markdowns',exact:true}).click();
 await summary.click();
 await expect(region.getByText(/Withdrawn .* STOP-PHONE-071 .* Audit confirmed-stop-071/)).toBeVisible();
 await expect(region.getByText('Withdraw unapplied markdown',{exact:true})).toHaveCount(0);
 await expect(region.getByRole('button',{name:'Apply due markdown'})).toHaveCount(0);
 await region.getByLabel('On-floor item').selectOption({label:'WITHDRAW-PLATE · Withdrawn promo plate'});
 await expect(region.getByText('Current asking price: $95.00',{exact:true})).toBeVisible();
 expect(rows.find(record=>record.id===existing.id)).toEqual(existing);
 expect(rows.find(record=>record.id===plan.id)).toEqual(plan);
});

test('an inexact markdown receipt never confirms a price or permits a second application',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
   row('fixture-markdown-due-stock','stock_item','Bowl','on_floor',{sku:'MD-BOWL',askingPriceCents:9500}),
   row('fixture-plan-due','markdown_plan','Approved markdown','scheduled',{stockId:'fixture-markdown-due-stock',sku:'MD-BOWL',
     stockTitle:'Bowl',expectedVersion:1,oldCents:9500,newCents:7901,effectiveOn:'2024-01-01',reference:'MD-DUE-071',reason:'Seasonal adjustment.'}),
 ];
 await start(page,'markdown-wrong-application',rows);
 await page.getByRole('button',{name:'Markdowns',exact:true}).click();
 const desk=page.getByRole('region',{name:'Inventory markdowns'});
 await desk.getByText(/MD-DUE-071 · MD-BOWL/).click();
 const apply=desk.getByRole('form',{name:'Apply markdown MD-DUE-071'});
 await apply.getByRole('checkbox',{name:/apply the reviewed price/i}).check();
 await apply.getByRole('button',{name:'Apply due markdown'}).click();
 await expect(desk.getByRole('alert')).toContainText('The exact saved record could not be verified');
 await expect(apply.getByRole('button',{name:'Apply due markdown'})).toBeDisabled();
 await expect(desk.getByText(/Markdown applied to the current asking price|unverified-audit/)).toHaveCount(0);
 await expect(desk.getByRole('button',{name:'Download replacement shelf tag'})).toHaveCount(0);
 expect(rows.filter(item=>item.kind==='markdown_application')).toHaveLength(1);
});

test('manager schedules a future markdown then independently applies a previously due price',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const soon=new Date(Date.now()+2*86_400_000).toISOString().slice(0,10);
 const old=new Date(Date.now()-2*86_400_000).toISOString().slice(0,10);
 const rows=[
  row('fixture-markdown-1','stock_item','Plate','on_floor',{sku:'MD-PLATE',askingPriceCents:9500,consignorShareBps:6000}),
  row('fixture-markdown-due-stock','stock_item','Bowl','on_floor',{sku:'MD-BOWL',askingPriceCents:9500,consignorShareBps:6000}),
  row('fixture-plan-due','markdown_plan','Previous approved markdown','scheduled',{
    stockId:'fixture-markdown-due-stock',sku:'MD-BOWL',stockTitle:'Bowl',expectedVersion:1,oldCents:9500,newCents:7901,
    effectiveOn:old,reference:'MD-DUE-071',reason:'Older markdown ready to apply.',
  }),
 ];
 await start(page,'markdowns',rows);
 await page.getByRole('button',{name:'Markdowns',exact:true}).click();
 const region=page.getByRole('region',{name:'Inventory markdowns'});
 const form=region.getByRole('form',{name:'Schedule markdown'});
 await form.getByLabel('On-floor item').selectOption({label:'MD-PLATE · Plate'});
 await expect(form.getByText('Current asking price: $95.00')).toBeVisible();
 await form.getByLabel('New lower price (USD)').fill('82.01');
 await form.getByLabel('Effective date (UTC)').fill(soon);
 await form.getByLabel('Markdown reference').fill('MD-NEW-071');
 await form.getByLabel('Why mark this item down?').fill('Wait until next advertised promotion.');
 await form.getByRole('checkbox',{name:/reviewed the original price/}).check();
 await form.getByRole('button',{name:'Schedule reviewed markdown'}).click();
 await expect(region.getByText('Markdown scheduled. No stock price changed.')).toBeVisible();
 await region.getByText(/MD-NEW-071 · MD-PLATE/).click();
 await expect(region.getByText('Not due yet. No price has changed.')).toBeVisible();
 expect(rows.find(item=>item.id==='fixture-markdown-1')!.data.askingPriceCents).toBe(9500);
 await region.getByText(/MD-DUE-071 · MD-BOWL/).click();
 const apply=region.getByRole('form',{name:'Apply markdown MD-DUE-071'});
 await apply.getByRole('checkbox',{name:/apply the reviewed price/i}).check();
 await apply.getByRole('button',{name:'Apply due markdown'}).click();
 await expect(region.getByText('Markdown applied to the current asking price. No payment or previous sale changed.')).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Markdowns',exact:true}).click();
 await region.getByText(/MD-DUE-071 · MD-BOWL/).click();
 await expect(region.getByText(/Applied .* UTC · Audit fixture-apply-1/)).toBeVisible();
 const pendingTag=page.waitForEvent('download');
 const request=page.waitForRequest(req=>req.url().endsWith('/industry-operations/tag-reprint'));
 await region.getByRole('button',{name:'Download replacement shelf tag'}).click();
 const actualTag=await request;
 expect(actualTag.postDataJSON()).toEqual({id:'fixture-markdown-due-stock',version:2,sku:'MD-BOWL',markdownApplicationId:'fixture-apply-1'});
 const tagFile=await pendingTag;
 const tagStream=await tagFile.createReadStream(),tagChunks:Buffer[]=[];
 for await(const part of tagStream)tagChunks.push(Buffer.from(part));
 const tagHtml=Buffer.concat(tagChunks).toString();
 expect(tagHtml).toContain('$79.01');
 expect(tagHtml).not.toContain('$95.00');
 await region.getByText(/MD-NEW-071 · MD-PLATE/).click();
 await expect(region.getByText('Not due yet. No price has changed.')).toBeVisible();
 await form.getByLabel('On-floor item').selectOption({label:'MD-BOWL · Bowl'});
 await expect(form.getByText('Current asking price: $79.01')).toBeVisible();
 const changed=rows.findIndex(row=>row.id==='fixture-markdown-due-stock');
 rows[changed]={...rows[changed],status:'held',version:3};
 await page.getByRole('button',{name:'Refresh records'}).click();
 await region.getByText(/MD-DUE-071 · MD-BOWL/).click();
 await expect(region.getByText('The applied price is no longer the exact current floor version.',{exact:false})).toBeVisible();
 await expect(region.getByRole('button',{name:'Download replacement shelf tag'})).toHaveCount(0);
});

test('markdown authority blocks legacy same-version price overlaps but leaves withdrawal available on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const old=new Date(Date.now()-2*86_400_000).toISOString().slice(0,10);
 const stock=row('overlap-stock','stock_item','Overlap lamp','on_floor',{sku:'MD-OVERLAP',askingPriceCents:9500,consignorShareBps:6000});
 const rows=[stock,...['LEGACY-PRICE-A','LEGACY-PRICE-B'].map((reference,index)=>row('overlap-'+index,'markdown_plan','Legacy markdown','scheduled',{
    stockId:stock.id,sku:'MD-OVERLAP',stockTitle:stock.title,expectedVersion:stock.version,oldCents:9500,newCents:7901-index*100,
    effectiveOn:old,reference,reason:'Synthetic conflicting prior plan.',
 }))];
 await start(page,'markdown-overlap-phone',rows);
 const mutations:string[]=[];
 page.on('request',request=>{if(request.url().includes('/industry-operations')&&request.method()!=='GET')mutations.push(request.method());});
 await page.getByRole('button',{name:'Markdowns',exact:true}).click();
 const region=page.getByRole('region',{name:'Inventory markdowns'});
 const form=region.getByRole('form',{name:'Schedule markdown'});
 await form.getByLabel('On-floor item').selectOption({label:'MD-OVERLAP · Overlap lamp'});
 await expect(form.getByText(/Review LEGACY-PRICE-[AB], LEGACY-PRICE-[AB] in Markdown history/)).toBeVisible();
 await expect(form.getByRole('button',{name:'Schedule reviewed markdown'})).toBeDisabled();
 const exactHistory=region.locator('summary').filter({hasText:/LEGACY-PRICE-A · MD-OVERLAP/});
 await exactHistory.click();
 const exactPlan=exactHistory.locator('..');
 await expect(exactPlan.getByText('Multiple open markdowns cover this floor price/version. Withdraw overlaps before applying any price.')).toBeVisible();
 await expect(exactPlan.getByRole('button',{name:'Apply due markdown'})).toHaveCount(0);
 await expect(exactPlan.getByText('Withdraw unapplied markdown',{exact:true})).toBeVisible();
 expect(mutations).toEqual([]);
 expect(rows[0]).toEqual(stock);
});

test('manager records one untaxed original receipt line and preserves its sibling on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const today=new Date().toISOString().slice(0,10);
 const items=[
  {id:'phone-refund-item-a',sku:'RETURN-A',title:'Returned lamp',proceedsCents:2001},
  {id:'phone-refund-item-b',sku:'RETURN-B',title:'Untouched vase',proceedsCents:2900},
 ];
 const receipt=row('untaxed-phone-receipt','recorded_cart','Original basket','recorded',{
  tenderReference:'UNTAXED-PHONE-01',recordedOn:today,tenderMethod:'external_card',
  itemCount:2,externalTaxCents:0,proceedsCents:4901,recordedTenderCents:4901,receiptLines:JSON.stringify(items),
 });
 const rows=[receipt,...items.map(line=>row(line.id,'stock_item',line.title,'sold',{
  sku:line.sku,saleCents:line.proceedsCents,saleDate:today,askingPriceCents:line.proceedsCents,consignorShareBps:6000,
  checkoutReceiptId:receipt.id,checkoutTenderRef:'UNTAXED-PHONE-01',
 }))];
 const other=rows[2];
 await start(page,'partial-receipt-return',rows);
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const receipts=page.getByRole('region',{name:'Recorded checkout receipts'});
 await receipts.getByText(/UNTAXED-PHONE-01.*\$49\.01/).click();
 const returns=receipts.getByRole('region',{name:'Original checkout line returns'});
 await returns.getByText('Record one original receipt item return',{exact:true}).click();
 const form=returns.getByRole('form',{name:'Record one original receipt item return'});
 await form.getByLabel('Original receipt item').selectOption({label:'RETURN-A · Returned lamp · $20.01'});
 await form.getByLabel('Completed external refund reference').fill('PHONE-OUTSIDE-REFUND-01');
 await form.getByLabel('Actual external refund date (UTC)').fill(today);
 await form.getByLabel('Observed stock disposition').selectOption('quarantine');
 await form.getByLabel('Refund evidence note').fill('Checked external refund and held item for inspection.');
 await form.getByRole('checkbox',{name:/verified this line/}).check();
 await form.getByRole('button',{name:'Record original item return'}).click();
 await expect(returns.getByText('RETURN-A · $20.01 outside refund · PHONE-OUTSIDE-REFUND-01',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await receipts.getByText(/UNTAXED-PHONE-01.*\$49\.01/).click();
 await returns.getByText('RETURN-A · $20.01 outside refund · PHONE-OUTSIDE-REFUND-01',{exact:true}).click();
 await expect(returns.getByText('Consignor payable reversed: $12.01',{exact:true})).toBeVisible();
 const evidence=returns.getByRole('form',{name:'Review original refund medium'});
 await evidence.getByLabel('Observed refund medium').selectOption('external_card');
 await evidence.getByLabel('Independent evidence reference').fill('SYNTH-PHONE-REFUND-PROOF');
 await evidence.getByLabel('Evidence review note').fill('Confirmed exact original outside card refund record.');
 await evidence.getByRole('checkbox').check();
 await evidence.getByRole('button',{name:'Seal refund medium evidence'}).click();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await receipts.getByText(/UNTAXED-PHONE-01.*\$49\.01/).click();
 await returns.getByText('RETURN-A · $20.01 outside refund · PHONE-OUTSIDE-REFUND-01',{exact:true}).click();
 await expect(returns.getByText(/Outside card refund documented · SYNTH-PHONE-REFUND-PROOF/)).toBeVisible();
 expect(rows.find(record=>record.kind==='return_medium_review')?.data.creditIssued).toBe(false);

 await expect(receipts.locator('span').filter({hasText:'RETURN-B · Untouched vase · $29.00'})).toBeVisible();
 expect(rows.find(record=>record.id===receipt.id)).toEqual(receipt);
 expect(rows.find(record=>record.id===other.id)).toEqual(other);
});

test('manager reviews a predecessor and receives a one-item split exception on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const today=new Date().toISOString().slice(0,10);
 const rows=[row('exception-owner','consignor','Reviewed store consignor','active',{reference:'SYNTH-PARTY'}),
  row('exception-agreement','consignor_agreement','Original written split','recorded',{consignorId:'exception-owner',effectiveOn:today,consignorShareBps:6025})];
 await start(page,'phone-split-exception',rows);
 await page.getByText('One-item split exception',{exact:true}).click();
 const form=page.getByRole('form',{name:'Receive one split exception'});
 await form.getByLabel('Exception consignor').selectOption('exception-owner');
 await expect(form.getByText(/Current predecessor: 60\.25%/)).toBeVisible();
 await form.getByLabel('Exception item title').fill('Reviewed stool');
 await form.getByLabel('Exception item SKU').fill('EXCEPTION-PHONE-1');
 await form.getByLabel('Exception asking price (USD)').fill('25.01');
 await form.getByLabel('One-item consignor share (%)').fill('57.50');
 await form.getByLabel('Exception evidence reference').fill('SYNTH-PHONE-EXCEP');
 await form.getByLabel('Reason for this one-item exception').fill('Reviewed the original and approved this one tagged item.');
 await form.getByRole('checkbox').check();
 await form.getByRole('button',{name:'Seal exception and receive item'}).click();
 await expect(form.getByRole('alert')).toContainText('The exact saved record could not be verified');
 await expect(form.getByLabel('Exception item title')).toHaveValue('Reviewed stool');
 await expect(form.getByRole('checkbox')).toBeChecked();
 await expect(form.getByRole('button',{name:'Seal exception and receive item'})).toBeDisabled();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByText('One-item split exception',{exact:true}).click();
 const proof=page.getByRole('region',{name:'One-item exception receipts'});
 await expect(proof.getByText('SYNTH-PHONE-EXCEP · EXCEPTION-PHONE-1 · 60.25% → 57.50%')).toBeVisible();
 expect(rows[1].data.consignorShareBps).toBe(6025);
 expect(rows.filter(item=>item.kind==='intake_split_exception')).toHaveLength(1);
});
test('manager receives a distinct batch, rejects duplicate input, and opens one immutable intake receipt on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const today=new Date().toISOString().slice(0,10);
 const rows=[
  row('batch-owner','consignor','Synthetic batch owner','active',{reference:'BATCH-OWNER'}),
  row('batch-agreement','consignor_agreement','Written exact split','recorded',{consignorId:'batch-owner',effectiveOn:today,consignorShareBps:6025}),
 ];
 await start(page,'batch-intake-phone',rows);
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 const desk=page.getByRole('region',{name:'Reviewed batch intake'});
 const form=desk.getByRole('form',{name:'Receive a reviewed batch'});
 await form.getByLabel('Batch consignor').selectOption({label:'Synthetic batch owner'});
 await expect(form.getByText('Current written split: 60.25% · Frozen on receipt.',{exact:true})).toBeVisible();
 await form.getByLabel('Intake receipt reference').fill('BATCH-PHONE-007');
 await form.getByRole('button',{name:'Add another intake item'}).click();
 await expect(form.getByRole('group',{name:'Intake item 2'}).getByLabel('Exact item SKU')).toBeFocused();
 async function fill(index:number,title:string,sku:string,price:string){
  const group=form.getByRole('group',{name:'Intake item '+index});
  const scan=group.getByLabel('Exact item SKU');
  await scan.fill(sku);await scan.press('Enter');
  if(index===1)await expect(group.getByLabel('Item title')).toBeFocused();
  else await expect(scan).toBeFocused(); // Duplicate tag must not advance the scanner.
  await group.getByLabel('Item title').fill(title);
  await group.getByLabel('Asking price (USD)').fill(price);
  await group.getByRole('combobox',{name:/^Condition\b/}).selectOption('excellent');
  await group.getByLabel('Category').fill('Home');
 }
 await fill(1,'Intake lamp','batch-phone-a','20.01');
 await form.getByRole('group',{name:'Intake item 2'}).getByRole('button',{name:'Remove item 2'}).click();
 await form.getByRole('button',{name:'Add similar item (category and condition only)'}).click();
 const similar=form.getByRole('group',{name:'Intake item 2'});
 await expect(similar.getByLabel('Category')).toHaveValue('Home');
 await expect(similar.getByRole('combobox',{name:/^Condition\b/})).toHaveValue('excellent');
 await expect(similar.getByLabel('Exact item SKU')).toHaveValue('');
 await expect(similar.getByLabel('Item title')).toHaveValue('');
 await expect(similar.getByLabel('Asking price (USD)')).toHaveValue('');
 await fill(2,'Intake table','BATCH-PHONE-A','45.00');
 await expect(form.getByRole('region',{name:'Batch asking-price estimate'})).toContainText('total asking price $65.01');
 await expect(form.getByRole('region',{name:'Batch asking-price estimate'})).toContainText('Estimated consignor share $39.17 · estimated store share $25.84');
 await expect(form.getByText('Duplicate staged tag. Each item needs its own SKU.')).toHaveCount(2);
 await form.getByRole('checkbox',{name:/reviewed the physical items/}).check();
 await form.getByRole('button',{name:'Seal reviewed batch intake'}).click();
 await expect(desk.getByRole('alert')).toHaveText('Every item in this batch needs a distinct SKU.');
 expect(rows.filter(item=>item.kind==='stock_item')).toHaveLength(0);
 const nextScan=form.getByRole('group',{name:'Intake item 2'}).getByLabel('Exact item SKU');
 await nextScan.fill('BATCH-PHONE-B');await nextScan.press('Enter');
 await expect(form.getByRole('checkbox',{name:/reviewed the physical items/})).not.toBeChecked();
 await expect(form.getByRole('group',{name:'Intake item 2'}).getByLabel('Item title')).toBeFocused();
 await form.getByRole('checkbox',{name:/reviewed the physical items/}).check();
 expect(rows.filter(item=>item.kind==='stock_item')).toHaveLength(0);
 await form.getByRole('button',{name:'Seal reviewed batch intake'}).click();
 await expect(desk.getByText('All batch items received. One intake receipt was sealed; no sales or balances changed.',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 const receipts=desk.getByRole('region',{name:'Batch intake receipts'});
 await receipts.getByText('BATCH-PHONE-007 · 2 received · '+today+' UTC',{exact:true}).click();
 await expect(receipts.getByText('BATCH-PHONE-A · Intake lamp · $20.01 · Excellent · Home',{exact:true})).toBeVisible();
 await expect(receipts.getByText('BATCH-PHONE-B · Intake table · $45.00 · Excellent · Home',{exact:true})).toBeVisible();
 let wrongVersion=false;
 const downloadedDoc={format:'consignment-intake-receipt-v1',receiptId:'fixture-batch-receipt',receiptVersion:1,receivedOn:today,itemCount:2,
  items:[{sku:'BATCH-PHONE-A',askingCents:2001,condition:'excellent'},{sku:'BATCH-PHONE-B',askingCents:4500,condition:'excellent'}]};
 await page.route('**/industry-operations/intake-receipt/fixture-batch-receipt?version=1',async route=>{
  expect(route.request().method()).toBe('GET');
  return route.fulfill({json:{...downloadedDoc,receiptVersion:wrongVersion?2:1,privateFixture:'must not download'}});
 });
 const download=receipts.getByRole('button',{name:'Download original intake receipt (JSON)'});
 const pending=page.waitForEvent('download');
 await download.click();
 const file=await pending;
 expect(file.suggestedFilename()).toBe('consignment-intake-receipt-fixture-batch-receipt.json');
 const stream=await file.createReadStream(),chunks:Buffer[]=[];
 for await(const chunk of stream)chunks.push(Buffer.from(chunk));
 expect(JSON.parse(Buffer.concat(chunks).toString())).toEqual(downloadedDoc);
 wrongVersion=true;
 await download.click();
 await expect(receipts.getByRole('alert')).toContainText('The response did not match this original intake receipt.');
 await expect(receipts.getByText('Original intake receipt sent to browser downloads.')).toHaveCount(0);
 await page.getByRole('button',{name:'Inventory',exact:true}).click();
 const scan=page.getByRole('textbox',{name:'Scan or enter a tag'});
 await scan.fill('BATCH-PHONE-A');await scan.press('Enter');
 await expect(page.getByText('Intake: excellent · Home',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 const batchDetails=receipts.getByText(/BATCH-PHONE-007 · 2 received/);
 await batchDetails.click();
 await receipts.getByText('Review physical intake handoff',{exact:true}).click();
 const handoff=receipts.getByRole('form',{name:'Review physical intake handoff'});
 const firstFinding=handoff.getByRole('combobox',{name:/^BATCH-PHONE-A/});
 const secondFinding=handoff.getByRole('combobox',{name:/^BATCH-PHONE-B/});
 const advance=handoff.getByRole('button',{name:'Next unchecked tag',exact:true});
 const handoffRef=handoff.getByLabel('Handoff evidence reference');
 await expect(handoff.getByText(/^0 of 2 findings selected\./)).toBeVisible();
 await advance.click({timeout:3500});
 await expect(firstFinding).toBeFocused();
 await expect(firstFinding).toHaveValue('');
 await firstFinding.selectOption('present');
 await expect(handoff.getByText(/^1 of 2 findings selected\./)).toBeVisible();
 await advance.click();
 await expect(secondFinding).toBeFocused();
 await expect(secondFinding).toHaveValue('');
 await secondFinding.selectOption('damaged');
 await expect(handoff.getByText('2 of 2 findings selected. Confirm the evidence reference before sealing.')).toBeVisible();
 await advance.click();
 await expect(handoffRef).toBeFocused();
 await expect(firstFinding).toHaveValue('present');
 await expect(secondFinding).toHaveValue('damaged');
 expect(rows.filter(item=>item.kind==='intake_review')).toHaveLength(0);
 await handoffRef.fill('SYNTH-HANDOFF-PHONE');
 await handoff.getByRole('checkbox').check();
 await handoff.getByRole('button',{name:'Seal intake handoff'}).click();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 await batchDetails.click();
 await expect(receipts.getByRole('region',{name:'Sealed intake handoff'})).toContainText('BATCH-PHONE-B: Damaged');
 const inspected=receipts.getByRole('region',{name:'Sealed intake handoff'});
 const beforeNavigation=JSON.stringify(rows);
 const navigationWrites:string[]=[];
 page.on('request',request=>{if(request.url().includes('/industry-operations')&&request.method()!=='GET')navigationWrites.push(request.method());});
 await inspected.getByRole('button',{name:'Open next matched item: BATCH-PHONE-A'}).click();
 await expect(page.getByRole('region',{name:'Selected stock item'}).getByRole('heading',{name:'Intake lamp'})).toBeVisible();
 await expect(page.getByRole('textbox',{name:'Scan or enter a tag'})).toHaveValue('BATCH-PHONE-A');
 await expect(page.getByRole('button',{name:'Put on floor',exact:true})).toHaveCount(1);
 expect(navigationWrites).toEqual([]);
 expect(JSON.stringify(rows)).toBe(beforeNavigation);
 const aIndex=rows.findIndex(record=>record.id==='fixture-batch-0');
 rows[aIndex]={...rows[aIndex],version:rows[aIndex].version+1,data:{...rows[aIndex].data,binCode:'LATER-A'}};
 await page.getByRole('button',{name:'Refresh records'}).click();
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 await batchDetails.click();
 await expect(inspected.getByText('No exact unchanged matched item without a bin is available.',{exact:false})).toBeVisible();
 await expect(inspected.getByRole('button',{name:/Open next matched item/})).toHaveCount(0);
 expect(navigationWrites).toEqual([]);
 await inspected.getByText('Resolve BATCH-PHONE-B for the floor',{exact:true}).click();
 const beforeRetention=rows.find(item=>item.kind==='stock_item'&&item.data.sku==='BATCH-PHONE-B');
 await inspected.getByText('Record review and leave in receiving',{exact:true}).click();
 const keep=inspected.getByRole('form',{name:'Retain intake tag BATCH-PHONE-B'});
 await keep.getByLabel('Why keep it in receiving?').selectOption('condition_unresolved');
 await keep.getByLabel('Retention evidence reference').fill('SYNTH-KEEP-PHONE');
 await keep.getByLabel('What was checked').fill('Physical inspection still shows unresolved damage.');
 await keep.getByRole('checkbox').check();
 await keep.getByRole('button',{name:'Record evidence and keep in receiving'}).click();
 await expect.poll(()=>rows.find(item=>item.id==='fixture-kept-receiving')?.data.reference).toBe('SYNTH-KEEP-PHONE');
 expect(rows.find(item=>item.kind==='stock_item'&&item.data.sku==='BATCH-PHONE-B')).toEqual(beforeRetention);
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 await desk.getByText('Review open receiving issues',{exact:true}).click();
 const agenda=desk.getByRole('region',{name:'Receiving issue agenda'});
 await agenda.getByLabel('Receiving issue status').selectOption('retained');
 const beforeOpeningIssue=structuredClone(rows);
 const issueWrites:string[]=[];
 page.on('request',request=>{if(request.url().endsWith('/industry-operations')&&request.method()!=='GET')issueWrites.push(request.method());});
 const tagSearch=agenda.getByRole('searchbox',{name:'Filter by exact receiving tag'});
 await tagSearch.fill('batch-phone',{timeout:4000});
 await tagSearch.press('Enter');
 await expect(agenda.getByText('No matching open issue for that exact tag in this view.')).toBeVisible();
 await expect(tagSearch).toBeFocused();
 await expect(agenda.getByRole('button',{name:/Open exact receiving issue/})).toHaveCount(0);
 await tagSearch.fill(' batch-phone-b ');
 await tagSearch.press('Enter');
 await expect(agenda.getByRole('button',{name:'Open exact receiving issue BATCH-PHONE-B'})).toBeVisible();
 const exact=agenda.getByRole('region',{name:'Exact original receiving issue BATCH-PHONE-B'});
 await expect(exact.getByRole('heading',{name:'Review receiving tag BATCH-PHONE-B'})).toBeFocused();
 await expect(exact.getByText('Original handoff SYNTH-HANDOFF-PHONE · Current stock version 1')).toBeVisible();
 await exact.getByRole('button',{name:'Close receiving issue review',exact:true}).click();
 await expect(tagSearch).toBeFocused();
 await expect(tagSearch).toHaveValue(' batch-phone-b ');
 await tagSearch.press('Enter');
 await expect(exact.getByRole('heading',{name:'Review receiving tag BATCH-PHONE-B'})).toBeFocused();
 await tagSearch.fill('BATCH-PHONE-A');
 await expect(exact).toHaveCount(0);
 await agenda.getByRole('button',{name:'Clear receiving tag filter'}).click();
 await expect(tagSearch).toBeFocused();
 await agenda.getByRole('button',{name:'Open exact receiving issue BATCH-PHONE-B'}).click();
 await expect(exact.getByText('Original handoff SYNTH-HANDOFF-PHONE · Current stock version 1')).toBeVisible();
 const finding=agenda.getByRole('combobox',{name:'Physical finding'});
 await finding.selectOption('tag_mismatch',{timeout:3500});
 await expect(exact).toHaveCount(0);
 await expect(agenda.getByRole('button',{name:/Open exact receiving issue/})).toHaveCount(0);
 await expect(agenda.getByText('No open receiving issues match these filters.')).toBeVisible();
 await finding.selectOption('damaged');
 await expect(agenda.getByText('1 matching receiving issue in loaded records.')).toBeVisible();
 const firstIssue=agenda.getByRole('button',{name:'Review first matching issue · BATCH-PHONE-B',exact:true});
 expect((await firstIssue.boundingBox())?.height??0).toBeGreaterThanOrEqual(44);
 await firstIssue.click();
 await expect(exact.getByRole('heading',{name:'Review receiving tag BATCH-PHONE-B'})).toBeFocused();
 await expect(firstIssue).toBeDisabled();
 await expect(agenda.getByRole('button',{name:'Clear receiving issue filters',exact:true})).toHaveCount(0);
 await exact.getByRole('button',{name:'Close receiving issue review',exact:true}).click();
 await expect(exact).toHaveCount(0);
 await expect(firstIssue).toBeFocused();
 await expect(finding).toHaveValue('damaged');
 await firstIssue.click();
 await expect(exact.getByRole('heading',{name:'Review receiving tag BATCH-PHONE-B'})).toBeFocused();
 expect(issueWrites).toEqual([]);
 await expect(agenda.getByLabel('Receiving issue status')).toHaveValue('retained');
 await expect(exact).toBeVisible();
 const batchScope=agenda.getByRole('combobox',{name:'Original intake batch'});
 await agenda.getByRole('button',{name:'Open exact receiving issue BATCH-PHONE-B'}).click();
 await expect(exact).toBeVisible();
 const loadedBatch=batchScope.locator('option').filter({hasText:'BATCH-PHONE-007'});
 await expect(loadedBatch).toHaveCount(1);
 await batchScope.selectOption(await loadedBatch.getAttribute('value')??'unavailable');
 await expect(exact).toHaveCount(0);
 await expect(agenda.getByLabel('Receiving issue status')).toHaveValue('retained');
 await expect(finding).toHaveValue('damaged');
 await expect(agenda.getByRole('button',{name:'Open exact receiving issue BATCH-PHONE-B'})).toBeVisible();
 await tagSearch.fill('NO-MATCH');
 const clearFilters=agenda.getByRole('button',{name:'Clear receiving issue filters',exact:true});
 await expect(clearFilters).toBeVisible();
 expect((await clearFilters.boundingBox())?.height??0).toBeGreaterThanOrEqual(44);
 await clearFilters.click();
 await expect(tagSearch).toHaveValue('');
 await expect(tagSearch).toBeFocused();
 await expect(batchScope).toHaveValue('');
 await expect(finding).toHaveValue('all');
 await expect(agenda.getByLabel('Receiving issue status')).toHaveValue('all');
 await expect(clearFilters).toHaveCount(0);
 await expect(exact).toHaveCount(0);
 await agenda.getByRole('button',{name:'Open exact receiving issue BATCH-PHONE-B'}).click();
 await expect(clearFilters).toHaveCount(0);
 await exact.getByText('Resolve BATCH-PHONE-B for the floor',{exact:true}).click();
 await expect(exact.getByText(/Left in receiving · Condition still unresolved · SYNTH-KEEP-PHONE/)).toBeVisible();
 expect(rows).toEqual(beforeOpeningIssue);
 expect(issueWrites).toEqual([]);
 const resolve=exact.getByRole('form',{name:'Resolve intake tag BATCH-PHONE-B'});
 await resolve.getByLabel('Floor resolution reference').fill('SYNTH-FLOOR-PHONE');
 await resolve.getByLabel('What was physically verified').fill('Rechecked the same original tag and cleared the physical inspection.');
 await resolve.getByRole('checkbox').check();
 await resolve.getByRole('button',{name:'Seal finding and place on floor'}).click();
 await expect.poll(()=>rows.find(item=>item.kind==='intake_floor_resolution'&&item.data.decision!=='retain_received')?.data.reference).toBe('SYNTH-FLOOR-PHONE');
 expect(issueWrites).toEqual(['POST']);
 expect(rows.filter(item=>item.kind==='intake_floor_resolution'&&item.data.decision==='retain_received').map(item=>item.data.reference)).toEqual(['SYNTH-KEEP-PHONE']);
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 await batchDetails.click();
 await expect(inspected.getByText(/Floor release recorded for BATCH-PHONE-B · SYNTH-FLOOR-PHONE/)).toBeVisible();
 expect(rows.find(item=>item.kind==='stock_item'&&item.data.sku==='BATCH-PHONE-B')?.status).toBe('on_floor');

 expect(rows.filter(item=>item.kind==='intake_review')).toHaveLength(1);
 expect(rows.filter(item=>item.kind==='batch_intake')).toHaveLength(1);
});

test('manager resolves an original unknown POS row by exact active barcode and reopens the retained history on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const unknownSource=row('unknown-fingerprint-phone','pos_evidence_review','Saved unknown fingerprint','recorded',{
  sourceSha256:'9'.repeat(64),mappingVersion:'normalized-pos-v1',evidenceA:'M+00002sU+000000',evidenceB:'',evidenceC:'',evidenceD:'',
  totalRows:2,reviewed:1,duplicates:0,conflicts:0,invalid:0,unresolved:1,saleBasisCents:100,saleBasis:100,refundBasisCents:0,
 });
 const resolvedStock=row('unknown-tag-resolved','stock_item','New inventory lamp','on_floor',{
  sku:'NEW-EXACT-TAG',askingPriceCents:4500,consignorShareBps:6000,
 });
 const rows=[unknownSource,resolvedStock,row('unknown-held-item','stock_item','Held stock','held',{
  sku:'HELD-TAG',askingPriceCents:900,consignorShareBps:6000,
 })];
 await start(page,'unknown-pos-phone',rows);
 const saved=page.getByText(/Saved unknown fingerprint.*1\/2 matched/);
 await page.getByRole('button',{name:'POS review',exact:true}).click();
 await saved.click();
 const evidenceRow=page.getByRole('list',{name:'Saved POS evidence rows'}).getByRole('listitem').filter({hasText:'Row 3'});
 await expect(evidenceRow.getByText('Row 3 · unresolved',{exact:true})).toBeVisible();
 await evidenceRow.getByText('Resolve originally unknown SKU',{exact:true}).click();
 const scan=evidenceRow.getByLabel('Exact barcode from original row');
 await scan.fill('HELD-TAG');await scan.press('Enter');
 await expect(evidenceRow.getByRole('alert')).toContainText('Only received or on-floor items');
 await scan.fill('new-exact-tag');await scan.press('Enter');
 const review=evidenceRow.getByRole('form',{name:'Review unknown SKU row 3'});
 await expect(review.getByText('NEW-EXACT-TAG · New inventory lamp · Stock version 1',{exact:true})).toBeVisible();
 await review.getByLabel('Resolution evidence reference').fill('UNKNOWN-PHONE-007');
 await review.getByLabel('What establishes the match?').fill('Verified original export and exact newly received barcode.');
 await review.getByRole('checkbox',{name:/verified the original file fingerprint/}).check();
 await review.getByRole('button',{name:'Record reviewed SKU resolution'}).click();
 await expect(evidenceRow.getByText('Follow-up: exact active barcode reviewed',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'POS review',exact:true}).click();
 await saved.click();
 await evidenceRow.getByText('Follow-up: exact active barcode reviewed',{exact:true}).click();
 await expect(evidenceRow.getByText('The original row remains unknown as originally reviewed. No stock, sale or balance changed.',{exact:true})).toBeVisible();
 await expect(evidenceRow.getByText(/Evidence UNKNOWN-PHONE-007/)).toBeVisible();
 expect(rows.find(record=>record.id===unknownSource.id)).toEqual(unknownSource);
 expect(rows.find(record=>record.id===resolvedStock.id)).toEqual(resolvedStock);
});

test('manager links one reviewed POS line to the original sale and reopens the immutable evidence on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const native=row('pos-already-sold','stock_item','Existing lamp','sold',{
  sku:'POS-TAG-01',saleDate:'2026-12-10',saleCents:2001,askingPriceCents:2001,consignorShareBps:6000,
  checkoutReceiptId:'native-receipt-01',checkoutTenderRef:'POS-NATIVE-REF-01',
 });
 const rows=[native,row('saved-pos-fingerprint','pos_evidence_review','Saved POS fingerprint','recorded',{
  sourceSha256:'e'.repeat(64),mappingVersion:'normalized-pos-v1',evidenceA:'M+'+(2001).toString(36).padStart(6,'0')+'U+000000',
  evidenceB:'',evidenceC:'',evidenceD:'',totalRows:2,reviewed:1,duplicates:0,conflicts:0,invalid:0,unresolved:1,
  saleBasisCents:2001,refundBasisCents:0,
 })];
 await start(page,'pos-associate',rows);
 async function showMatched(){
  await page.getByRole('button',{name:'POS review',exact:true}).click();
  await page.getByText(/Saved POS fingerprint.*1\/2 matched/).click();
  await page.getByLabel('Saved row filter').selectOption('reviewed');
 }
 await showMatched();
 await page.getByText('Associate an existing checkout sale',{exact:true}).click();
 const form=page.getByRole('form',{name:'Associate POS row 2'});
 await form.getByLabel('Existing checkout item').selectOption({label:'POS-TAG-01 · Existing lamp · 2026-12-10'});
 await form.getByLabel('Original export SKU').fill('POS-TAG-01');
 await form.getByLabel('Original export sale date (UTC)').fill('2026-12-10');
 await form.getByLabel('Original external tender reference').fill('POS-NATIVE-REF-01');
 await form.getByLabel('Why these records match').fill('Fingerprint and original checkout row match.');
 await form.getByRole('checkbox',{name:/verified the original file fingerprint/}).check();
 await form.getByRole('button',{name:'Record reviewed association'}).click();
 await expect(page.getByText('Recorded sale associated · $20.01',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await showMatched();
 await page.getByText('Recorded sale associated · $20.01',{exact:true}).click();
 await page.getByRole('button',{name:'Open original checkout line',exact:true}).click();
 const line=page.getByRole('region',{name:'Verified original checkout line'});
 await expect(line).toContainText('POS-TAG-01 · $20.01 before tax');
 await expect(line).toContainText('Native receipt native-receipt-01.');
 await expect(line).not.toContainText('POS-NATIVE-REF-01');
 await expect(page.getByText('Manager-attested source row. No inventory, sale, or balance changed.',{exact:true})).toBeVisible();
 expect(rows.filter(record=>record.kind==='stock_item')).toEqual([native]);
});

test('manager records external custody terms on a phone and inspects the frozen terms of prior stock',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const today=new Date().toISOString().slice(0,10);
 const expiresOn=new Date(Date.now()+30*86_400_000).toISOString().slice(0,10);
 const stock=row('terms-frozen-stock','stock_item','Original lamp','on_floor',{sku:'TERMS-LAMP',askingPriceCents:4500,consignorShareBps:6000,
  custodyTermsId:'original-frozen-terms',custodyTermsSnapshot:JSON.stringify({intakeOn:today,expiresOn,minimumNoticeDays:7,donationAllowed:false})});
 const rows=[
  row('terms-shop-fixture','consignor','Synthetic terms owner','active',{reference:'TERMS-OWNER'}),stock,
 ];
 await start(page,'custody-terms-phone',rows);
 await page.getByRole('button',{name:'Consignors',exact:true}).click();
 const terms=page.getByRole('region',{name:'Consignor custody terms'});
 const form=terms.getByRole('form',{name:'Record approved custody terms'});
 await form.getByLabel('Custody consignor').selectOption({label:'Synthetic terms owner'});
 await form.getByLabel('Custody effective date (UTC)').fill(today);
 await form.getByLabel('Sale window (days from intake)').fill('45');
 await form.getByLabel('Minimum pickup notice (days)').fill('10');
 await form.getByLabel('Donation policy').selectOption('not-permitted');
 await form.getByLabel('Approved terms reference').fill('TERMS-PHONE-01');
 await form.getByRole('checkbox',{name:/verified these terms against the approved source/}).check();
 await form.getByRole('button',{name:'Record approved custody terms'}).click();
 await expect(terms.getByText('Custody terms recorded for future intakes. Existing stock was not changed.',{exact:true})).toBeVisible();
 await terms.getByText('Synthetic terms owner · '+today+' UTC',{exact:true}).click();
 await expect(terms.getByText('45 day sale window · 10 day minimum pickup notice',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Inventory',exact:true}).click();
 const scan=page.getByRole('textbox',{name:'Scan or enter a tag'});
 await scan.fill('TERMS-LAMP');await scan.press('Enter');
 await page.getByRole('button',{name:'Review item',exact:true}).click();
 const existing=page.getByRole('region',{name:'Selected stock item'});
 await expect(existing.getByText(/Minimum pickup notice 7 day\(s\)/)).toBeVisible();
 await expect(existing.getByText(/Donation not permitted by the recorded terms/)).toBeVisible();
 expect(rows.find(record=>record.id===stock.id)).toEqual(stock);
});

test('390px Consignment shows no pickup work list until its requested date range and rows match',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows:Row[]=[];
 await start(page,'pickup-worklist-invalid-load',rows);
 await page.getByRole('button',{name:'Pickup queue',exact:true}).click();
 await page.getByText('Pre-deadline pickup work list',{exact:true}).click();
 const load=page.getByRole('button',{name:'Load dated pickup work list'});
 const seal=page.getByRole('form',{name:'Seal pickup work-list review'});
 for(let attempt=0;attempt<2;attempt++){
  await load.click();
  await expect(page.getByRole('alert')).toContainText('Could not verify the requested UTC pickup window.',{timeout:2000});
  await expect(seal).toHaveCount(0);
  await expect(page.getByText('No outstanding pickups in this boundary.')).toHaveCount(0);
 }
 await load.click();
 await expect(seal.getByRole('checkbox',{name:'Review WINDOW-CHAIR'})).toBeVisible();
 expect(rows).toHaveLength(0);
});

test('390px consignment attestation stays with the exact selected pickup cases',async({page})=>verifyPickupReview(page,'normal'));
test('manager verifies the exact dated pickup work-list receipt on a phone (wrong-case)',async({page})=>verifyPickupReview(page,'wrong-case'));
test('manager verifies the exact dated pickup work-list receipt on a phone (wrong-read)',async({page})=>verifyPickupReview(page,'wrong-read'));
for(const variant of ['wrong-window','wrong-source','wrong-reviewed-day'] as const)
test('manager verifies the exact dated pickup work-list receipt on a phone ('+variant+')',async({page})=>verifyPickupReview(page,variant));
async function verifyPickupReview(page:Page,variant:'normal'|'wrong-case'|'wrong-window'|'wrong-source'|'wrong-read'|'wrong-reviewed-day'){
 await page.setViewportSize({width:390,height:844});
 const rows:Row[]=[];
 await start(page,'pickup-worklist-phone-'+variant,rows);
 const open=async()=>{
  await page.getByRole('button',{name:'Pickup queue',exact:true}).click();
  await page.getByText('Pre-deadline pickup work list',{exact:true}).click();
  const load=page.getByRole('form',{name:'Open pre-deadline work list'});
  await load.getByRole('button',{name:'Load dated pickup work list'}).click();
 };
 await open();
 const seal=page.getByRole('form',{name:'Seal pickup work-list review'});
 await expect(seal.getByText(/Minimum pickup notice 7 days/)).toBeVisible();
 await expect(seal.getByText(/Verify source documents .* No handoff is recorded/)).toBeVisible();
 await expect(seal.getByText('No verified frozen terms are attached to this case. Do not infer a handoff policy.')).toBeVisible();
 await seal.getByRole('checkbox',{name:'Review WINDOW-CHAIR'}).check();
 if(variant==='normal'){
  const tag=seal.getByRole('searchbox',{name:'Filter by exact pickup tag'});
  const attestation=seal.getByRole('checkbox',{name:/reviewed these exact outstanding cases/i});
  const sealButton=seal.getByRole('button',{name:'Seal dated work-list review'});
  await seal.getByLabel('Work-list evidence reference').fill('DRAFT-EXACT-SET');
  await seal.getByLabel('What remains unresolved?').fill('Original pickup needs an internal follow-up.');
  await attestation.check();
  await expect(sealButton).toBeEnabled();
  await tag.fill('WINDOW');
  await expect(attestation).toBeChecked();
  await expect(seal.getByText('No loaded pickups match these filters.')).toBeVisible();
  await tag.fill(' window-lamp ');
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'})).toBeVisible();
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-CHAIR'})).toHaveCount(0);
  await expect(seal.getByText('1 case selected · 1 hidden by filters')).toBeVisible();
  await seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'}).check();
  await expect(attestation).not.toBeChecked({timeout:1000});
  await expect(sealButton).toBeDisabled();
  await expect(seal.getByLabel('Work-list evidence reference')).toHaveValue('DRAFT-EXACT-SET');
  await seal.getByRole('button',{name:'Clear pickup filters'}).click();
  await expect(tag).toBeFocused();
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-CHAIR'})).toBeChecked();
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'})).toBeChecked();
  await seal.getByLabel('Pickup evidence').selectOption('needs-evidence');
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'})).toBeChecked();
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-CHAIR'})).toHaveCount(0);
  await expect(seal.getByText('2 cases selected · 1 hidden by filters')).toBeVisible();
  await attestation.check();
  await seal.getByRole('button',{name:'Remove WINDOW-CHAIR from review',exact:true}).click({timeout:2300});
  await expect(tag).toBeFocused();
  await expect(seal.getByLabel('Pickup evidence')).toHaveValue('needs-evidence');
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'})).toBeChecked();
  await expect(attestation).not.toBeChecked();
  await expect(sealButton).toBeDisabled();
  await expect(seal.getByLabel('Work-list evidence reference')).toHaveValue('DRAFT-EXACT-SET');
  await seal.getByRole('button',{name:'Clear pickup filters'}).click();
  await expect(seal.getByRole('checkbox',{name:'Review WINDOW-CHAIR'})).not.toBeChecked();
  await seal.getByRole('checkbox',{name:'Review WINDOW-CHAIR'}).check();
  await attestation.check();
  await seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'}).uncheck();
  await expect(attestation).not.toBeChecked();
  await expect(sealButton).toBeDisabled();
  await seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'}).check();
  expect(rows.filter(row=>row.kind==='pickup_window_receipt')).toHaveLength(0);
 }else await seal.getByRole('checkbox',{name:'Review WINDOW-LAMP'}).check();
 await seal.getByLabel('Work-list evidence reference').fill(' window-phone-01 ');
 await seal.getByLabel('What remains unresolved?').fill('  Two dated original pickups still need follow-up.  ');
 await seal.getByRole('checkbox',{name:/reviewed these exact outstanding cases/i}).check();
 await seal.getByRole('button',{name:'Seal dated work-list review'}).click();
 if(variant!=='normal'){
  await expect(page.getByRole('alert')).toContainText('Could not verify the receipt for these exact cases');
  await expect(page.getByText('Work-list review recorded. No handoff, notice, stock or ownership changed.')).toHaveCount(0);
  await expect(seal).toHaveCount(0);
  const retryPosts:string[]=[];
  page.on('request',request=>{
   if(request.method()==='POST'&&request.url().endsWith('/pickup-worklist'))retryPosts.push(request.url());
  });
  const recover=page.getByRole('button',{name:'Check original pickup review'});
  await recover.click({timeout:2500});
  if(variant==='wrong-read'){
   await expect(page.getByRole('alert')).toContainText('The original review is still unconfirmed.');
   await expect(page.getByText('Original pickup review found. Nothing was resubmitted.')).toHaveCount(0);
   await expect(recover).toBeEnabled();
  }else{
   await expect(page.getByText('Original pickup review found. Nothing was resubmitted.')).toBeVisible();
   const recent=page.getByRole('region',{name:'Reviewed pickup work lists'});
   await expect(recent.getByText(/WINDOW-PHONE-01 · 2 reviewed/)).toBeVisible();
   if(variant==='wrong-reviewed-day'){
    await recent.getByText(/OLDER-PICKUP · 1 reviewed/).click();
    await expect(recent.getByText('Saved pickup evidence could not be verified. Use the original custody records.')).toBeVisible();
    await recent.getByText(/WINDOW-PHONE-01 · 2 reviewed/).click();
    await expect(recent.getByText(/WINDOW-CHAIR · Fixture chair · Awaiting handoff/)).toBeVisible();
   }
  }
  expect(retryPosts).toEqual([]);
  expect(rows.filter(row=>row.kind==='pickup_window_receipt')).toHaveLength(1);
  return;
 }
 await expect(page.getByText('Work-list review recorded. No handoff, notice, stock or ownership changed.')).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await open();
 const recent=page.getByRole('region',{name:'Reviewed pickup work lists'});
 await recent.getByText(/WINDOW-PHONE-01 · 2 reviewed/).click();
 await expect(recent.getByText(/Two dated original pickups still need follow-up\./)).toBeVisible();
 await expect(recent.getByText(/WINDOW-CHAIR · Fixture chair · Awaiting handoff · Version 3/)).toBeVisible();
 expect(rows.filter(row=>row.kind==='pickup_window_receipt')).toHaveLength(1);
}

test('manager works the pickup deadline queue, records an internal check and opens the original custody case',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const today=new Date().toISOString().slice(0,10);
 const due=new Date(Date.now()-2*86_400_000).toISOString().slice(0,10);
 const noticeOn=new Date(Date.now()-8*86_400_000).toISOString().slice(0,10);
 const item=row('desk-queue-open','stock_item','Display chair','withdrawn',{sku:'QUEUE-CHAIR',askingPriceCents:1600,consignorShareBps:6000,
  pickupDueOn:due,noticeSentOn:noticeOn,noticeReference:'NOTICE-SYNTH-01',custodyCause:'consignor_request'});
 const done=row('desk-queue-done','stock_item','Completed chair','picked_up',{sku:'QUEUE-CLOSED',askingPriceCents:1200,consignorShareBps:6000,
  pickupDueOn:due,noticeSentOn:noticeOn,noticeReference:'NOTICE-SYNTH-02',custodyCause:'recall',handoffOn:today,handoffReference:'PICKUP-PROOF-02'});
 const rows=[item,done];
 await start(page,'custody-queue',rows);
 await page.getByRole('button',{name:'Pickup queue',exact:true}).click();
 const queue=page.getByRole('region',{name:'Internal pickup queue'});
 await queue.getByText('Overdue · QUEUE-CHAIR · Display chair',{exact:true}).click();
 await expect(queue.getByText('Original pickup deadline: '+due+' UTC',{exact:true})).toBeVisible();
 const form=queue.getByRole('form',{name:'Review pickup QUEUE-CHAIR'});
 await form.getByLabel('Next internal check (UTC)').fill(today);
 await form.getByLabel('Internal outcome').selectOption('escalate_review');
 await form.getByLabel('Internal review reference').fill('QUEUE-PHONE-01');
 await form.getByLabel('Review reason').fill('Manager will check the original custody paperwork.');
 await form.getByRole('checkbox',{name:/reviewed the original deadline/}).check();
 await form.getByRole('button',{name:'Record internal follow-up'}).click();
 await expect(queue.getByText('Internal follow-up recorded. No notice or handoff was sent or approved.',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Pickup queue',exact:true}).click();
 await queue.getByText('Overdue · QUEUE-CHAIR · Display chair',{exact:true}).click();
 await expect(queue.getByText('Next internal check: '+today+' UTC · Escalate for internal review',{exact:true})).toBeVisible();
 await queue.getByRole('button',{name:'Open original custody record'}).click();
 await expect(page.getByRole('region',{name:'Selected stock item'}).getByText('Pickup due '+due+' (UTC). Passing the deadline never transfers ownership.')).toBeVisible();
 await page.getByRole('button',{name:'Pickup queue',exact:true}).click();
 await queue.getByLabel('Pickup queue view').selectOption('completed');
 await queue.getByText('Pickup recorded · QUEUE-CLOSED · Completed chair',{exact:true}).click();
 await expect(queue.getByText('Actual handoff: '+today+' UTC · PICKUP-PROOF-02',{exact:true})).toBeVisible();
 await expect(queue.getByRole('button',{name:'Record internal follow-up'})).toHaveCount(0);
 expect(rows.find(record=>record.id===item.id)).toEqual(item);
});

for(const badSave of [false,true])test(badSave?'independent manager refuses a mismatched saved missing-item recount':
 'independent manager records a missing-item recount without stock changes and reopens the audit',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const missing=row('recount-fixture-item','stock_item','Missing brass dish','on_floor',{
   sku:'RECOUNT-DISH',askingPriceCents:2500,consignorShareBps:6000,
 });
 const source=[{id:missing.id,sku:missing.data.sku,title:missing.title,version:missing.version,observation:'missing'}];
 const rows=[
  missing,
  row('sealed-by-me','cycle_count','My sealed count','recorded',{
   reference:'COUNT-SELF',expectedCount:1,seenCount:0,missingCount:1,lines:JSON.stringify(source),sealedByMe:true,
  }),
  row('sealed-by-other','cycle_count','Another manager count','recorded',{
   reference:'COUNT-OTHER',expectedCount:1,seenCount:0,missingCount:1,lines:JSON.stringify(source),sealedByMe:false,
  }),
 ];
 const originalRows=structuredClone(rows);
 await start(page,badSave?'bad-recount-result':'missing-recount',rows);
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 const counts=page.getByRole('region',{name:'Sealed cycle counts'});
 await counts.getByText('COUNT-SELF · Expected 1 · Present 0 · Missing 1',{exact:true}).click();
 await expect(counts.getByText('A different manager must independently review this missing item.')).toBeVisible();
 await counts.getByText('COUNT-OTHER · Expected 1 · Present 0 · Missing 1',{exact:true}).click();
 const lookup=counts.getByRole('form',{name:'Find missing item in this sealed count'}).last();
 const tag=lookup.getByLabel('Scan a missing-item tag');
 await tag.fill('RECOUNT');await tag.press('Enter');
 await expect(counts.getByText('No single missing item matches in this sealed count.')).toBeVisible();
 expect(rows.filter(r=>r.kind==='cycle_discrepancy_review')).toHaveLength(0);
 await tag.fill('recount-dish');await tag.press('Enter');
 const review=counts.getByRole('form',{name:'Review missing item RECOUNT-DISH'});
 await expect(review).toBeVisible();
 expect(rows.filter(r=>r.kind==='cycle_discrepancy_review')).toHaveLength(0);
 await review.getByLabel('Recount result').selectOption('still_missing');
 await review.getByLabel('Recount evidence reference').fill('RECOUNT-PHONE-001');
 await review.getByLabel('What did you verify?').fill('Checked both floor bins and the fitting-room shelf.');
 await review.getByRole('checkbox',{name:/independently recounted this item/}).check();
 await review.getByRole('button',{name:'Save independent recount'}).click();
 if(badSave){
   await expect(counts.getByRole('alert')).toContainText('Could not verify this exact independent recount');
   await expect(counts.getByText('Independent recount: still missing, stock-control review needed',{exact:true})).toHaveCount(0);
   expect(rows).toEqual(originalRows);return;
 }
 await expect(counts.getByText('Independent recount: still missing, stock-control review needed',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 await counts.getByText('COUNT-OTHER · Expected 1 · Present 0 · Missing 1',{exact:true}).click();
 await counts.getByText('Independent recount: still missing, stock-control review needed',{exact:true}).click();
 await expect(counts.getByText('Evidence RECOUNT-PHONE-001 · Checked both floor bins and the fitting-room shelf.',{exact:true})).toBeVisible();
 await expect(counts.getByText('Reviewer account other-manager-fixture · Review saved-recount',{exact:true})).toBeVisible();
 await expect(counts.getByText('No inventory or balances changed.',{exact:true})).toBeVisible();
 await expect(review).toHaveCount(0);
 expect(rows.filter(record=>record.kind==='cycle_discrepancy_review')).toHaveLength(1);
 await expect(counts.getByText('A different manager must verify a later physical recovery.')).toBeVisible();
 const missingIndex=rows.findIndex(record=>record.id==='saved-recount');
 rows[missingIndex]={...rows[missingIndex],data:{...rows[missingIndex].data,reviewedByMe:false}};
 const originalReview=structuredClone(rows[missingIndex]);
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 await counts.getByText('COUNT-OTHER · Expected 1 · Present 0 · Missing 1',{exact:true}).click();
 await counts.getByText('Independent recount: still missing, stock-control review needed',{exact:true}).click();
 await counts.getByText('Record later physical recovery',{exact:true}).click();
 const recover=counts.getByRole('form',{name:'Confirm later recovery RECOUNT-DISH'});
 await recover.getByLabel('Recovery evidence reference').fill('RECOUNT-RECOVERY-PHONE');
 await recover.getByLabel('Where was the exact item found?').fill('The original marked dish was on the display shelf.');
 await recover.getByRole('checkbox').check();
 await recover.getByRole('button',{name:'Seal physical recovery evidence'}).click();
 await expect(counts.getByText('Later physical recovery recorded · RECOUNT-RECOVERY-PHONE · Review saved-recovery. Original count and recount were preserved.',{exact:true})).toBeVisible();
 expect(rows.find(record=>record.id==='saved-recount')).toEqual(originalReview);
 expect(rows.filter(record=>record.kind==='cycle_discrepancy_review')).toHaveLength(2);
 expect(rows.filter(record=>record.kind!=='cycle_discrepancy_review')).toEqual(originalRows);
});

test('sealed count rejects stale stock and tags matching two current stock rows on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const stale={...row('stale','stock_item','Moved only in live records','on_floor',{sku:'STALE-DISH',askingPriceCents:2500,consignorShareBps:6000}),version:2};
 const match=row('match','stock_item','Original missing vase','on_floor',{sku:'SHARED-VASE',askingPriceCents:4200,consignorShareBps:6000});
 const other=row('other','stock_item','Different current vase','on_floor',{sku:'shared-vase',askingPriceCents:1200,consignorShareBps:5000});
 const lines=[stale,match].map(entry=>({id:entry.id,sku:entry.data.sku,title:entry.title,version:1,observation:'missing'}));
 const rows=[stale,match,other,row('sealed','cycle_count','Frozen count','recorded',{
  reference:'COUNT-MIXED',expectedCount:2,seenCount:0,missingCount:2,lines:JSON.stringify(lines),sealedByMe:false,
 })];
 const unchanged=structuredClone(rows);
 await start(page,'missing-recount-stale',rows);
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 const counts=page.getByRole('region',{name:'Sealed cycle counts'});
 await counts.getByText('COUNT-MIXED · Expected 2 · Present 0 · Missing 2',{exact:true}).click();
 // Opening the sealed entry directly must enforce the same check as tag lookup.
 await expect(counts.getByText('This floor tag matches more than one item. Resolve the duplicate before recording a recount.',{exact:true})).toBeVisible({timeout:3500});
 await expect(counts.getByText('Record independent recount',{exact:true})).toHaveCount(0);

 const tag=counts.getByLabel('Scan a missing-item tag');
 for(const sku of ['STALE-DISH','SHARED-VASE']){
  await tag.fill(sku);await tag.press('Enter');
  await expect(counts.getByRole('status')).toContainText('This stock tag is stale or ambiguous. No review was opened.');
  await expect(counts.getByRole('form',{name:/Review missing item/})).toHaveCount(0);
 }
 expect(rows).toEqual(unchanged);
});

test('manager seals a phone spot count with exact scan and a missing-item correction reference',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
   row('10000000-0000-4000-8000-000000000001','stock_item','Dish','on_floor',{sku:'COUNT-DISH',askingPriceCents:1100,consignorShareBps:6000}),
   row('10000000-0000-4000-8000-000000000002','stock_item','Vase','on_floor',{sku:'COUNT-VASE',askingPriceCents:2001,consignorShareBps:6000}),
 ];
 const expected=[...rows];
 await start(page,'cycle-count',rows);
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 const region=page.getByRole('region',{name:'Inventory cycle count'});
 await region.getByRole('checkbox',{name:'COUNT-DISH · Dish',exact:true}).check();
 await region.getByRole('checkbox',{name:'COUNT-VASE · Vase',exact:true}).check();
 await region.getByRole('button',{name:'Begin selected count'}).click();
 const scan=region.getByRole('textbox',{name:'Scan exact count tag'});
 await scan.fill('not-a-tag');await scan.press('Enter');
 await expect(region.getByRole('alert')).toHaveText('Unknown tag. No item was counted.');
 await scan.fill('count-dish');await scan.press('Enter');
 await expect(region.getByText('Dish counted.',{exact:true})).toBeVisible();
 await scan.fill('COUNT-DISH');await scan.press('Enter');
 await expect(region.getByText('Tag already counted.',{exact:true})).toBeVisible();
 const seal=region.getByRole('button',{name:'Seal reviewed count'});
 await expect(seal).toBeDisabled();
 await region.getByRole('button',{name:'Mark missing: Vase'}).click();
 await expect(region.getByText('Expected 2 · Present 1 · Missing 1',{exact:true})).toBeVisible();
 await region.getByRole('textbox',{name:'Correction work reference'}).fill('COUNT-ISSUE-071');
 await region.getByRole('textbox',{name:'Discrepancy or follow-up note'}).fill('Vase not found by fitting room; assigned for recheck.');
 await region.getByRole('checkbox',{name:/reviewed each selected item/}).check();
 await seal.click();
 await expect(region.getByText('Count recorded. No inventory or balances were changed.')).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 await region.getByText('COUNT-ISSUE-071 · Expected 2 · Present 1 · Missing 1',{exact:true}).click();
 await expect(region.getByRole('listitem').filter({hasText:'COUNT-VASE · Vase · Missing'})).toBeVisible();
 await expect(region.getByText('Vase not found by fitting room; assigned for recheck.')).toBeVisible();
 expect(rows.filter(record=>record.kind==='stock_item')).toEqual(expected);
});

for(const wrongReadback of [false,true])test(wrongReadback?'manager reopens exact external payout after wrong receipt response without a duplicate':'manager reviews a closed payout worksheet and records exact existing external evidence',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('payout-party','consignor','Worksheet party','active',{reference:'P-1'}),
  row('payout-close','period_statement','Archived balance','closed',{consignorId:'payout-party',month:'2020-01',
    periodStart:'2020-01-01',periodThrough:'2020-01-31',openingCents:0,salePayableCents:1808,recordedPaidCents:0,recordedReturnCents:0,closingCents:1808}),
 ];
 await start(page,wrongReadback?'payout-wrong-readback':'pos',rows);
 await page.getByRole('button',{name:'Settlements',exact:true}).click();
 await page.getByRole('combobox',{name:'Show settlements for'}).selectOption('payout-party');
 const panel=page.getByRole('region',{name:'External payout worksheets'});
 await panel.getByRole('button',{name:'Prepare exact payout worksheet'}).click();
 await expect(panel.getByText('Draft · no payout recorded · 2020-01 · $18.08',{exact:true})).toBeVisible();
 await expect(panel.getByText('A-01 · Lamp · $6.03',{exact:true})).toBeVisible();
 await expect(panel.getByText('B-01 · Table · $12.05',{exact:true})).toBeVisible();
 await panel.getByLabel('Actual external payout date (UTC)').fill('2020-02-05');
 await panel.getByRole('combobox',{name:'External payout method'}).selectOption('external_check');
 await panel.getByRole('textbox',{name:'Unique external payout evidence reference'}).fill('SYNTH-CHECK-004');
 await panel.getByRole('textbox',{name:'External amount already paid (USD)'}).fill('18.07');
 await panel.getByRole('checkbox',{name:/reviewed the exact item amounts/}).check();
 await panel.getByRole('button',{name:'Record completed payout'}).click();
 await expect(page.getByRole('alert').filter({hasText:'It must match this exact worksheet'})).toBeVisible();
 expect(rows.filter(record=>record.kind==='recorded_batch_payout')).toHaveLength(0);
 await panel.getByRole('textbox',{name:'External amount already paid (USD)'}).fill('18.08');
 await panel.getByRole('button',{name:'Record completed payout'}).click();
 if(wrongReadback){
   await expect(page.getByRole('alert').filter({hasText:'exact saved record could not be verified'}).first()).toBeVisible();
   await expect(panel.getByText(/external reference MISMATCHED-REF/)).toHaveCount(0);
   expect(rows.filter(record=>record.kind==='recorded_batch_payout')).toHaveLength(1);
   await expect(panel.getByRole('button',{name:'Record completed payout'})).toHaveCount(0);
   await panel.getByRole('button',{name:'Check original payout receipt'}).click();
 }
 const recorded=panel.getByText('External payout recorded · 2020-01 · $18.08',{exact:true});
 await expect(recorded).toBeVisible();
 const details=panel.locator('details').filter({hasText:'External payout recorded · 2020-01 · $18.08'});
 if(!await details.getAttribute('open').then(value=>value!==null))await recorded.click();
 await expect(panel.getByText(/external reference SYNTH-CHECK-004/)).toBeVisible();
 expect(rows[1].data.closingCents).toBe(1808);
 expect(rows.filter(record=>record.kind==='recorded_batch_payout')).toHaveLength(1);
});

test('manager opens balanced closed drawer exact source and incomplete close on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await start(page,'drawer-sources-phone',[]);
 let responseMode:'wrong-header'|'short-page'|'exact'='wrong-header';
 let reads=0, wrongPageDigest=true;
 await page.route(/\/drawer-source-review\/balanced-native-close\?/,async route=>{
   reads++;expect(route.request().method()).toBe('GET');
   const next=new URL(route.request().url()).searchParams.get('offset')==='20';
   const archive={shiftOn:'2026-12-12',closedOn:'2026-12-12',openingCents:1000,recordedCashCents:3246,
     expectedCents:4246,countedCents:responseMode==='wrong-header'?4300:4246,
     varianceCents:responseMode==='wrong-header'?54:0,receiptCount:21,receiptDigest:(next&&wrongPageDigest?'b':'c').repeat(64)};
   const lines=Array.from({length:next?1:20},(_,i)=>({id:'native-closed-receipt-'+(next?20:i),recordedOn:'2026-12-12',
     tenderReference:next?'SYNTH-SECOND-PAGE':i===0?'SYNTH-DRAWER-CASH':null,cents:i===0&&!next?3226:1}));
   await route.fulfill({json:{archive:{id:'balanced-native-close',version:1,archive},proof:{status:'verified',
     receiptCount:21,foundCount:21,missingCount:0,nextOffset:next?null:20,lines:responseMode==='short-page'?[]:lines}}});
 });
 await page.getByRole('button',{name:'Drawer reviews',exact:true}).click();
 await page.getByText('Review original receipts for a closed drawer',{exact:true}).click();
 await page.getByRole('button',{name:'Load recent closed drawers'}).click();
 const form=page.getByRole('form',{name:'Verify retained drawer receipts'});
 const proof=page.getByRole('region',{name:'Sealed drawer receipt proof'});
 await form.getByLabel('Closed drawer').selectOption('balanced-native-close');
 const verify=form.getByRole('button',{name:'Verify original cash receipts'});
 await verify.click();
 await expect(page.getByRole('alert').filter({hasText:'Receipt evidence was withheld.'})).toBeVisible();
 await expect(proof).toHaveCount(0);
 responseMode='short-page';
 await verify.click();
 await expect(page.getByRole('alert').filter({hasText:'Receipt evidence was withheld.'})).toBeVisible();
 await expect(proof).toHaveCount(0);
 responseMode='exact';
 await verify.click();
 await expect(proof.getByRole('heading',{level:3,name:'Sealed drawer receipt proof',exact:true})).toBeFocused();
 await expect(proof.getByText('Showing receipts 1–20 of 21.')).toBeVisible();
 expect(reads).toBe(3);
 await expect(proof.getByText('Over or short: $0.00',{exact:true})).toBeVisible();
 await expect(proof.getByText(/\$32\.26 · SYNTH-DRAWER-CASH/)).toBeVisible();
 await proof.getByRole('button',{name:'Next receipts'}).click();
 await expect(page.getByRole('alert').filter({hasText:'Receipt evidence was withheld.'})).toBeVisible();
 await expect(proof).toHaveCount(0);
 await expect(page.getByText('SYNTH-SECOND-PAGE',{exact:false})).toHaveCount(0);
 wrongPageDigest=false;
 await verify.click();
 await proof.getByRole('button',{name:'Next receipts'}).click();
 await expect(proof.getByText('Showing receipts 21–21 of 21.')).toBeVisible();
 await expect(proof.getByText('SYNTH-SECOND-PAGE',{exact:false})).toBeVisible();
 expect(reads).toBe(6);
 await form.getByLabel('Closed drawer').selectOption('missing-native-close');
 await form.getByRole('button',{name:'Verify original cash receipts'}).click();
 await expect(proof.getByText(/At least 1 fewer sources than sealed/)).toBeVisible();
 await expect(proof.getByText(/SYNTH-DRAWER-CASH/)).toHaveCount(0);
 await expect(proof.getByText('Over or short: -$0.06',{exact:true})).toBeVisible();
});
test('manager checks retained receipts directly against the currently selected sealed variance on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await start(page,'drawer-direct-proof-phone',[]);
 let bad=false;
 const paths:string[]=[];
 await page.route('**/industry-operations/drawer-source-review**',async route=>{
   const url=new URL(route.request().url());
   paths.push(route.request().method()+' '+url.pathname.split('/').at(-1)+url.search);
   expect(route.request().headers()['x-tenant-id']).toBe('tenant-fixture');
   await route.fulfill({json:{
     archive:{id:'blind-fixture',version:1,archive:{shiftOn:'2026-12-12',closedOn:'2026-12-12',
       openingCents:1000,recordedCashCents:3226,expectedCents:4226,countedCents:4220,varianceCents:-6,receiptCount:1,
       receiptDigest:(bad?'b':'a').repeat(64)}},
     proof:{status:'verified',receiptCount:1,foundCount:1,missingCount:0,nextOffset:null,
       lines:[{id:'proof-receipt',recordedOn:'2026-12-12',tenderReference:bad?'WRONG-EVIDENCE':'SYNTH-EXACT-SOURCE',cents:3226}]},
   }});
 });
 await page.getByRole('button',{name:'Drawer reviews',exact:true}).click();
 const desk=page.getByRole('region',{name:'Drawer discrepancy reviews'});
 await desk.getByText('Needs first manager review · 2026-12-12 UTC · Variance -$0.06',{exact:true}).click();
 const exact=desk.getByRole('region',{name:'Exact drawer source evidence'}).filter({visible:true});
 const action=exact.getByRole('button',{name:'Verify receipts for this sealed variance'});
 await action.click();
 await expect(exact.getByText('SYNTH-EXACT-SOURCE',{exact:false})).toBeVisible();
 await expect(exact.getByRole('heading',{name:'Sealed drawer receipt proof'})).toBeFocused();
 bad=true;
 await action.click();
 await expect(exact.getByRole('alert')).toContainText('Receipt evidence was withheld.');
 await expect(exact.getByRole('region',{name:'Sealed drawer receipt proof'})).toHaveCount(0);
 await expect(exact.getByText('WRONG-EVIDENCE',{exact:false})).toHaveCount(0);
 expect(paths).toEqual(['GET blind-fixture?version=1&offset=0','GET blind-fixture?version=1&offset=0']);
});
test('independent manager reviews exact sealed drawer discrepancy on a phone and does not edit the count',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows:Row[]=[];
 await start(page,'drawer-review-phone',rows);
 await page.getByRole('button',{name:'Drawer reviews',exact:true}).click();
 const desk=page.getByRole('region',{name:'Drawer discrepancy reviews'});
 await desk.getByText('Needs first manager review · 2026-12-12 UTC · Variance -$0.05',{exact:true}).click();
 await expect(desk.getByText('A different manager must review this cashier count.',{exact:true})).toBeVisible();
 await desk.getByText('Needs first manager review · 2026-12-12 UTC · Variance -$0.06',{exact:true}).click();
 await expect(desk.getByText('Expected $42.26 · Counted $42.20 · 1 linked receipt(s)',{exact:true})).toBeVisible();
 const form=desk.getByRole('form',{name:'Review sealed drawer variance'});
 await form.getByLabel('Review outcome').selectOption('unexplained');
 await form.getByLabel('Manager evidence reference').fill('DRAWER-PHONE-REV');
 await form.getByLabel('What did you verify?').fill('Independently reviewed the close and found no confirmed cause.');
 await form.getByRole('checkbox',{name:/independently reviewed the sealed count/}).check();
 await form.getByRole('button',{name:'Seal manager review'}).click();
 await expect(desk.getByRole('region',{name:'Manager drawer evidence'})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Drawer reviews',exact:true}).click();
 await desk.getByText('Manager evidence recorded · 2026-12-12 UTC · Variance -$0.06',{exact:true}).click();
 await expect(desk.getByText('Still unexplained · DRAWER-PHONE-REV · 2026-12-12 UTC',{exact:true})).toBeVisible();
 await expect(desk.getByText('Expected $42.26 · Counted $42.20 · 1 linked receipt(s)',{exact:true})).toBeVisible();
 expect(rows.filter(record=>record.kind==='cash_drawer_discrepancy_review')).toHaveLength(1);
});

test('cashier opens counted float, explicitly links cash, then blind seals and reloads one drawer close',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('stock-cart-a','stock_item','Dish','on_floor',{sku:'DISH-1',askingPriceCents:1100,consignorShareBps:6025}),
  row('stock-cart-b','stock_item','Vase','on_floor',{sku:'VASE-2',askingPriceCents:2001,consignorShareBps:6000}),
 ];
 await start(page,'drawer-phone',rows);
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 await checkout.getByText('My cash drawer shift',{exact:true}).click();
 const open=checkout.getByRole('form',{name:'Open cash shift'});
 await open.getByLabel('Opening float counted (USD)').fill('10.00');
 await open.getByRole('checkbox',{name:/counted this drawer opening float/}).check();
 await open.getByRole('button',{name:'Open counted cash shift'}).click();
 await expect(checkout.getByText(/Opening float \$10\.00/)).toBeVisible();
 await page.getByRole('button',{name:'Inventory',exact:true}).click();
 const scan=page.getByRole('textbox',{name:'Scan or enter a tag'});
 for(const sku of ['DISH-1','VASE-2']){
   await scan.fill(sku);await scan.press('Enter');
   await page.getByRole('button',{name:'Hold and add to checkout'}).click();
   await expect(page.getByRole('button',{name:'In checkout',exact:true})).toBeVisible();
 }
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await checkout.getByRole('combobox',{name:'Already accepted tender'}).selectOption('cash');
 await checkout.getByRole('textbox',{name:'External receipt or unique cash drawer reference'}).fill('OUTSIDE-DRAWER-071');
 await checkout.getByRole('textbox',{name:'Tax charged externally (USD)'}).fill('1.25');
 await checkout.getByRole('textbox',{name:'Full tender already accepted (USD)'}).fill('32.26');
 await checkout.getByRole('checkbox',{name:/Link this already accepted cash/}).check();
 await checkout.getByRole('checkbox',{name:/verified every held item/}).check();
 await checkout.getByRole('button',{name:'Record checkout and create receipt'}).click();
 await expect(page.getByRole('region',{name:'Recorded checkout receipts'}).getByText(/OUTSIDE-DRAWER-071.*\$32\.26/)).toBeVisible();
 const blind=checkout.getByRole('form',{name:'Blind close cash shift'});
 if(!(await blind.isVisible()))await checkout.getByText('My cash drawer shift',{exact:true}).click();
 await expect(checkout.getByText('Expected: $42.26',{exact:true})).toHaveCount(0);
 await blind.getByLabel('Independently counted drawer (USD)').fill('42.20');
 await blind.getByLabel('Count note').fill('Direct blind count after close.');
 await blind.getByRole('checkbox',{name:'I counted the remaining drawer independently. Only separately confirmed sealed custody drops reduce expected cash; refunds and other movements are not represented as linked sales.',exact:true}).check();
 await blind.getByRole('button',{name:'Seal blind cash count'}).click();
 const closed=checkout.getByRole('region',{name:'Last sealed cash close'});
 await expect(closed.getByText('Expected: $42.26',{exact:true})).toBeVisible();
 await expect(closed.getByText('Variance: -$0.06',{exact:true})).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await checkout.getByText('My cash drawer shift',{exact:true}).click();
 await expect(closed.getByText('Close 4f13f048-a76c-4673-9865-596c5db33ad9',{exact:true})).toBeVisible();
 await expect(checkout.getByRole('form',{name:'Open cash shift'})).toBeVisible();
 const exportClose=closed.getByRole('button',{name:'Download sealed close for internal handoff'});
 let reads=0,writes=0;
 const mutation=(request:import('@playwright/test').Request)=>{
   if(request.url().includes('/cash-shift')){
     if(request.method()==='GET')reads++;else writes++;
   }
 };
 page.on('request',mutation);
 const [download]=await Promise.all([page.waitForEvent('download'),exportClose.click()]);
 expect(download.suggestedFilename()).toBe('consignment-drawer-4f13f048-a76c-4673-9865-596c5db33ad9.json');
 const stream=await download.createReadStream();const chunks=[];
 for await(const chunk of stream)chunks.push(chunk);
 const bytes=Buffer.concat(chunks).toString('utf8');
 expect(JSON.parse(bytes)).toMatchObject({closeId:'4f13f048-a76c-4673-9865-596c5db33ad9',openingFloatCents:1000,
   linkedCashCents:3226,linkedCashReceiptCount:1,expectedCents:4226,countedCents:4220,varianceCents:-6,exactCashReceiptDigest:'c'.repeat(64)});
 expect(bytes).not.toContain('Direct blind count after close.');
 expect(bytes).not.toContain('OUTSIDE-DRAWER-071');
 expect(reads).toBe(1);expect(writes).toBe(0);
 await page.route('**/industry-operations/cash-shift',route=>route.fulfill({json:{active:null,lastClose:null}}),{times:1});
 let withheldDownloads=0;page.on('download',()=>{withheldDownloads++;});
 await exportClose.click();
 await expect(checkout.getByRole('alert').filter({hasText:'This exact sealed close no longer matches.'})).toBeVisible();
 expect(reads).toBe(2);expect(writes).toBe(0);expect(withheldDownloads).toBe(0);
});

async function exerciseStockCheckout(page:Page,mode:'direct'|'lost'|'wrong-basket'|'reload'){
 const checkRequired=mode!=='direct';
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('stock-cart-a','stock_item','Dish','on_floor',{sku:'DISH-1',askingPriceCents:1100,consignorShareBps:6025}),
  row('stock-cart-b','stock_item','Vase','on_floor',{sku:'VASE-2',askingPriceCents:2001,consignorShareBps:6000}),
 ];
 await start(page,(mode==='lost'||mode==='reload')?'checkout-recovery-phone':mode==='wrong-basket'?'checkout-wrong-basket-receipt':'pos',rows);
 let checks=0,originalPosts=0;
 if(checkRequired){
  page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/industry-operations'))originalPosts++;});
  await page.route('**/industry-operations/checkout-recovery',async route=>{
   checks++;
   expect(route.request().method()).toBe('POST');
   const receipt=rows.find(row=>row.kind==='recorded_cart')!;
   expect(route.request().postDataJSON()).toMatchObject({tenderReference:'OUTSIDE-070',recordedTenderCents:3226,
     itemRefs:receipt.data.itemRefs,tenderMethod:'cash',externalTaxCents:125});
   if(checks===1)return route.fulfill({status:404,json:{error:'Unconfirmed'}});
   return route.fulfill({json:{id:receipt.id,tenderReference:receipt.data.tenderReference}});
  });
 }
 const scan=page.getByRole('textbox',{name:'Scan or enter a tag'});
 await scan.fill('DISH-1');await scan.press('Enter');
 await page.getByRole('button',{name:'Hold and add to checkout'}).click();
 await expect(page.getByRole('button',{name:'In checkout',exact:true})).toBeVisible();
 await scan.fill('VASE-2');await scan.press('Enter');
 await page.getByRole('button',{name:'Hold and add to checkout'}).click();
 await expect(page.getByRole('button',{name:'In checkout',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 await expect(checkout.getByText('Listed item proceeds:',{exact:false})).toContainText('$31.01');
 if(mode==='direct'){
  await expect.poll(()=>page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.includes('unpaid-basket:v1')))).toBe(true);
  await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
  const restore=checkout.getByRole('region',{name:'Restore unpaid basket'});
  await expect(restore.getByText('Original unpaid basket · 2 held item(s)')).toBeVisible();
  await expect(restore.getByText('Dish · DISH-1 · $11.00')).toBeVisible();
  await expect(restore.getByText('Vase · VASE-2 · $20.01')).toBeVisible();
  await expect(checkout.getByRole('button',{name:'Record checkout and create receipt'})).toHaveCount(0);
  await restore.getByRole('button',{name:'Restore exact held basket'}).click();
  await expect(restore).toHaveCount(0);
  await expect(checkout.getByText('Listed item proceeds:',{exact:false})).toContainText('$31.01');
  await expect(checkout.getByRole('textbox',{name:'Full tender already accepted (USD)'})).toHaveValue('');
  await expect(checkout.getByRole('checkbox',{name:/verified every held item/})).not.toBeChecked();
  expect(rows.filter(row=>row.kind==='recorded_cart')).toHaveLength(0);
 }
 await checkout.getByRole('combobox',{name:'Already accepted tender'}).selectOption('cash');
 await checkout.getByRole('textbox',{name:'External receipt or unique cash drawer reference'}).fill('OUTSIDE-070');
 await checkout.getByRole('textbox',{name:'Tax charged externally (USD)'}).fill('1.25');
 const amount=checkout.getByRole('textbox',{name:'Full tender already accepted (USD)'});
 const attestation=checkout.getByRole('checkbox',{name:/verified every held item/});
 const copyTotal=checkout.getByRole('button',{name:'Use reviewed total'});
 if(mode==='direct'){
  await expect(checkout.getByText('Reviewed sale total: $32.26',{exact:true})).toBeVisible();
  await copyTotal.click();
  await expect(amount).toHaveValue('32.26');
  await expect(attestation).not.toBeChecked();
  expect(rows.filter(row=>row.kind==='recorded_cart')).toHaveLength(0);
  await attestation.check();
  await checkout.getByLabel('Tax charged externally (USD)').fill('1.26');
  await expect(amount).toHaveValue('');
  await expect(attestation).not.toBeChecked();
  await checkout.getByLabel('Already accepted tender').selectOption('external_card');
  await expect(checkout.getByRole('region',{name:'Cash change estimate'})).toHaveCount(0);
  await copyTotal.click();
  await expect(amount).toHaveValue('32.27');
  await attestation.check();
  await checkout.getByLabel('Already accepted tender').selectOption('cash');
  await expect(amount).toHaveValue('');
  await expect(attestation).not.toBeChecked();
  await checkout.getByLabel('Tax charged externally (USD)').fill('1.25');
  await copyTotal.click();
  await attestation.check();
  await amount.fill('32.25');
  await expect(attestation).not.toBeChecked();
  await attestation.check();
  await checkout.getByRole('button',{name:'Record checkout and create receipt'}).click();
  await expect(page.getByText('Recorded tender must equal the exact held-item total plus external tax.',{exact:false})).toBeVisible();
  expect(rows.filter(row=>row.kind==='recorded_cart')).toHaveLength(0);
  await copyTotal.click();
  await expect(attestation).not.toBeChecked();
 }else await amount.fill('32.26');
 await attestation.check();
 await checkout.getByRole('button',{name:'Record checkout and create receipt'}).click();
 const receipts=page.getByRole('region',{name:'Recorded checkout receipts'});
 if(checkRequired){
  const recovery=checkout.getByRole('region',{name:'Recover unconfirmed checkout'});
  await expect(recovery).toBeVisible();
  await expect(checkout.getByRole('button',{name:'Remove Dish from basket'})).toBeDisabled();
  await expect(checkout.getByRole('button',{name:'Remove Vase from basket'})).toBeDisabled();
  await expect(receipts.getByText(/OUTSIDE-070/)).toHaveCount(0);
  await expect(checkout.getByRole('button',{name:'Record checkout and create receipt'})).toHaveCount(0);
  if(mode==='reload'){
   expect(await page.evaluate(()=>Object.values(sessionStorage).join(' '))).not.toContain('OUTSIDE-070');
   await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
   await expect(recovery).toBeVisible();
   await expect(checkout.getByRole('region',{name:'Checkout tag scanner'})).toHaveCount(0);
   await expect(checkout.getByRole('region',{name:'Restore unpaid basket'})).toHaveCount(0);
   await expect(checkout.getByRole('button',{name:'Record checkout and create receipt'})).toHaveCount(0);
   const reference=recovery.getByRole('textbox',{name:'Original external receipt reference'});
   await expect(reference).toHaveValue('');
   await reference.fill('WRONG-070');
   await recovery.getByRole('button',{name:'Check original recorded checkout'}).click();
   await expect(recovery.getByRole('alert')).toContainText('Nothing was sent.');
   expect(checks).toBe(0);
   expect(originalPosts).toBe(1);
   await reference.fill('OUTSIDE-070');
  }
  await recovery.getByRole('button',{name:'Check original recorded checkout'}).click();
  await expect(recovery.getByRole('alert')).toContainText('Do not take another tender.');
  await expect(recovery).toBeVisible();
  await recovery.getByRole('button',{name:'Check original recorded checkout'}).click();
  await expect(checkout.getByText(/No checkout or tender was repeated/)).toBeVisible();
  await expect(recovery).toHaveCount(0);
  expect(originalPosts).toBe(1);
  expect(checks).toBe(2);
 }
 await expect(receipts.getByText(/OUTSIDE-070.*\$32\.26/)).toBeVisible();
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await receipts.getByRole('textbox',{name:'Find exact external reference'}).fill('outside-070');
 await receipts.getByText(/OUTSIDE-070.*\$32\.26/).click();
 await expect(receipts.getByText('VASE-2 · Vase · $20.01',{exact:true})).toBeVisible();
 expect(rows.filter(record=>record.kind==='recorded_cart')).toHaveLength(1);
}

test('scan and hold two items, record outside tender once, and reopen exact receipt',async({page})=>{
 await exerciseStockCheckout(page,'direct');
});
test('cashier confirms the original checkout after a saved response is lost without recording twice',async({page})=>{
 await exerciseStockCheckout(page,'lost');
});
test('Consignment phone keeps the basket after a successful response for the wrong checkout lines',async({page})=>{
 await exerciseStockCheckout(page,'wrong-basket');
});
test('Consignment reload recovers only the original accepted checkout before another tender',async({page})=>{
 await exerciseStockCheckout(page,'reload');
});

test('manager records signed correction without changing its original closed statement',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('correction-party','consignor','Correction consignor','active',{reference:'CC-4'}),
  row('correction-close','period_statement','Original statement','closed',{consignorId:'correction-party',month:'2020-01',
    periodStart:'2020-01-01',periodThrough:'2020-01-31',openingCents:0,salePayableCents:1200,recordedPaidCents:0,recordedReturnCents:0,closingCents:1200}),
  row('correction-sale','stock_item','Walnut side table','sold',{consignorId:'correction-party',sku:'WST-1',
    saleDate:'2020-01-04',saleCents:2000,askingPriceCents:2500,consignorShareBps:6000}),
 ];
 await start(page,'pos',rows);
 await page.getByRole('button',{name:'Settlements',exact:true}).click();
 await page.getByRole('combobox',{name:'Show settlements for'}).selectOption('correction-party');
 const period=page.getByRole('region',{name:'Period close'});
 await period.getByText('Record a next-period correction',{exact:true}).click();
 await period.getByRole('combobox',{name:'Original closed statement'}).selectOption('correction-close');
 await period.getByRole('combobox',{name:'Original sale',exact:true}).selectOption('correction-sale');
 await period.getByRole('combobox',{name:'Correction direction'}).selectOption('decrease');
 await period.getByRole('textbox',{name:'Correction amount (USD)'}).fill('2.45');
 await period.getByLabel('Original evidence date (UTC)').fill('2020-01-11');
 await period.getByRole('textbox',{name:'External evidence reference'}).fill('SYNTH-CORR-1');
 await period.getByRole('textbox',{name:'Correction reason'}).fill('External payable correction');
 await period.getByRole('checkbox',{name:/confirmed the original sale/}).check();
 await period.getByRole('button',{name:'Save correction'}).click();
 await expect(period.getByText('-$2.45 · posted to 2020-02',{exact:true})).toBeVisible();
 await expect(period.getByText('Closing payable: $12.00',{exact:true})).toBeVisible();
 expect(rows[1].data.closingCents).toBe(1200);
});

test('manager closes a past month and downloads its fixed statement, not the current payable',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const date=new Date();date.setUTCDate(1);date.setUTCMonth(date.getUTCMonth()-1);
 const month=date.toISOString().slice(0,7);
 const rows=[row('statement-owner','consignor','Current shop owner','active',{reference:'CUR-009'})];
 await start(page,'reviewed-close',rows);
 await page.getByRole('button',{name:'Settlements',exact:true}).click();
 await page.getByRole('combobox',{name:'Show settlements for'}).selectOption('statement-owner');
 const period=page.getByRole('region',{name:'Period close'});
 await period.getByLabel('Statement month (UTC)').fill(month);
 await expect(period.getByRole('button',{name:'Close month and save statement'})).toHaveCount(0);
 await period.getByRole('button',{name:'Review month before closing'}).click();
 await expect(period.getByText('Reviewed closing payable: $12.00',{exact:true})).toBeVisible();
 await period.getByRole('checkbox',{name:/reviewed the recorded sales/}).check();
 await period.getByRole('button',{name:'Close month and save statement'}).click();
 await expect(period.getByRole('alert')).toContainText('Review this month again');
 expect(rows.filter(record=>record.kind==='period_statement')).toHaveLength(0);
 await period.getByRole('button',{name:'Review month before closing'}).click();
 await expect(period.getByRole('checkbox',{name:/reviewed the recorded sales/})).not.toBeChecked();
 await period.getByRole('checkbox',{name:/reviewed the recorded sales/}).check();
 await period.getByRole('button',{name:'Close month and save statement'}).click();
 await expect(period.getByRole('alert')).toContainText('original close is unconfirmed');
 expect(rows.filter(record=>record.kind==='period_statement')).toHaveLength(1);
 await period.getByRole('button',{name:'Retry exact reviewed close'}).click();
 await expect(period.getByText('Closed '+month,{exact:true})).toBeVisible();
 await expect(period.getByText('Closing payable: $12.00',{exact:true})).toBeVisible();
 const pending=page.waitForEvent('download');
 await period.getByRole('button',{name:'Download closed statement'}).click();
 const download=await pending;
 expect(download.suggestedFilename()).toBe('consignor-closed-'+month+'.txt');
 const stream=await download.createReadStream();
 const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));
 const statement=Buffer.concat(chunks).toString('utf-8');
 expect(statement).toContain('Pinned shop owner');
 expect(statement).not.toContain('Current shop owner');
 expect(statement).toContain('Closing payable: $12.00');
 expect(statement).toContain('Source digest: '+'c'.repeat(64));
});

test('manager records external refund, removes original payable, and quarantines the item',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const today=new Date().toISOString().slice(0,10);
 const rows=[row('stock-return','stock_item','Reading chair return','sold',{
   sku:'CHAIR-01',askingPriceCents:10001,consignorShareBps:6025,saleCents:9501,saleDate:today,
 })];
 await start(page,'pos',rows);
 await page.getByRole('button',{name:'Settlements',exact:true}).click();
 await expect(page.getByText('owed across',{exact:false})).toContainText('$57.24');
 await page.getByText('Record a full sale return',{exact:true}).click();
 await page.getByRole('textbox',{name:'External original sale receipt or line reference'}).fill('SALE-240/01');
 await page.getByRole('textbox',{name:'External refund receipt or line reference'}).fill('REF-900/01');
 await page.getByLabel('External refund date').fill(today);
 await page.getByRole('combobox',{name:'Stock disposition'}).selectOption('quarantine');
 await page.getByRole('button',{name:'Save sale return'}).click();
 await expect(page.getByText('owed across',{exact:false})).toContainText('$0.00');
 await expect(page.getByText('$57.24 removed from consignor payable',{exact:false})).toBeVisible();
 await expect(page.getByText('Sale SALE-240/01 · Refund REF-900/01',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Inventory',exact:true}).click();
 await expect(page.getByText('Held out of stock for inspection',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Log sale',exact:true})).toHaveCount(0);
});

test('cashier holds an item, sees it is unpaid, releases it, and returns to available stock',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('stock-hold','stock_item','Held reading chair','on_floor',{sku:'CHAIR-01',askingPriceCents:4500,consignorShareBps:6000})];
 await start(page,'pos',rows);
 await page.getByRole('button',{name:'Hold item for 15 minutes'}).click();
 await expect(page.getByText(/Held by you.*No payment recorded/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Hold item for 15 minutes'})).toHaveCount(0);
 expect(rows[0].status).toBe('held');
 await page.getByRole('button',{name:'Release hold',exact:true}).click();
 await expect(page.getByRole('button',{name:'Hold item for 15 minutes'})).toBeVisible();
 expect(rows[0].status).toBe('on_floor');
 expect(rows[0].data.holdUntil).toBeUndefined();
 expect(rows[0].data.consignorShareBps).toBe(6000);
});

test('manager records a dated agreement and receiving form uses its frozen split',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('consignor-test','consignor','Rowan Home','active',{reference:'RW-101'}),
   row('existing-receipt-tag','stock_item','Existing chair','received',{sku:'EXISTING-01',consignorId:'consignor-test',askingPriceCents:2500,consignorShareBps:6250})];
 await start(page,'pos',rows);
 await page.getByRole('button',{name:'Consignors',exact:true}).click();
 await page.getByRole('combobox',{name:'Agreement consignor',exact:true}).selectOption('consignor-test');
 const today=new Date().toISOString().slice(0,10);
 await page.getByLabel('Effective date (UTC)',{exact:true}).fill(today);
 await page.getByLabel('Agreement consignor share (%)').fill('62.50');
 await page.getByRole('button',{name:'Save agreement'}).click();
 const history=page.getByRole('region',{name:'Consignment agreement history'});
 await expect(history.getByText(/62\.50%/)).toBeVisible();
 await page.getByRole('button',{name:'Inventory',exact:true}).click();
 await page.getByRole('combobox',{name:'Consignor',exact:true}).selectOption('consignor-test');
 const share=page.getByLabel('Consignor share (%)',{exact:true});
 await expect(share).toHaveValue('62.50');
 await expect(share).toHaveAttribute('readonly','');
 await page.getByLabel('Item name').fill('Reading chair');
 const sku=page.getByLabel('SKU or tag number'),price=page.getByLabel('Asking price (USD)',{exact:true});
 const quick=page.getByRole('group',{name:'Quick asking price'});
 await quick.getByRole('button',{name:'$25.00',exact:true}).click();
 await expect(price).toHaveValue('25.00');
 await expect(page.getByRole('group',{name:'Quick manual consignor share'})).toHaveCount(0);
 await sku.fill('existing-01');
 await expect(page.getByRole('button',{name:'Receive stock'})).toBeDisabled();
 await expect(page.getByText('This exact tag is already recorded. Use a different tag.')).toBeVisible();
 await sku.fill('CHAIR-01');await sku.press('Enter');
 await expect(price).toBeFocused();
 expect(rows.filter(r=>r.kind==='stock_item')).toHaveLength(1);
 await price.fill('127.50');
 await expect(page.getByRole('region',{name:'At asking price estimate'})).toContainText('Consignor $79.69 · Shop $47.81');
 await page.getByRole('button',{name:'Receive stock'}).click();
 await expect(page.getByText('Reading chair',{exact:true})).toBeVisible();
 const received=rows.find(r=>r.kind==='stock_item'&&r.title==='Reading chair')!;
 expect(received.data.consignorShareBps).toBe(6250);
 expect(received.data.agreementId).toBeUndefined();
});


test('phone manual receiving keeps exact cash-free preview and clears split for a different consignor',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('manual-one','consignor','One Owner','active',{reference:'ONE'}),row('manual-two','consignor','Two Owner','active',{reference:'TWO'})];
 await start(page,'manual-quick-intake',rows);
 const consignor=page.getByRole('combobox',{name:'Consignor',exact:true});
 await consignor.selectOption('manual-one');
 await page.getByLabel('Item name',{exact:true}).fill('Desk lamp');
 await page.getByLabel('SKU or tag number').fill('MANUAL-NEW-1');
 await page.getByRole('group',{name:'Quick asking price'}).getByRole('button',{name:'$15.00',exact:true}).click();
 const split=page.getByRole('group',{name:'Quick manual consignor share'}),preview=page.getByRole('region',{name:'At asking price estimate'});
 await split.getByRole('button',{name:'60%',exact:true}).click();
 await expect(preview).toContainText('Consignor $9.00 · Shop $6.00');
 await consignor.selectOption('manual-two');
 await expect(page.getByLabel('Consignor share (%)',{exact:true})).toHaveValue('');
 await expect(preview).toHaveCount(0);
 await split.getByRole('button',{name:'50%',exact:true}).click();
 await expect(preview).toContainText('Consignor $7.50 · Shop $7.50');
 expect(rows.filter(r=>r.kind==='stock_item')).toHaveLength(0);
 await page.getByRole('button',{name:'Receive stock'}).click();
 await expect(page.getByText('Desk lamp',{exact:true})).toBeVisible();
 const received=rows.find(r=>r.kind==='stock_item')!;
 expect(received.data).toMatchObject({sku:'MANUAL-NEW-1',consignorId:'manual-two',askingPriceCents:1500,consignorShareBps:5000,saleCents:null});
});
test('manager scans two current floor tags and downloads one 4×2 batch on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('print-lamp','stock_item','First <Lamp>','on_floor',{sku:'LAMP-01',askingPriceCents:1903}),
  row('print-stool','stock_item','Second stool','on_floor',{sku:'STOOL-02',askingPriceCents:2301})];
 await start(page,'floor-label-batch',rows);
 await page.getByText('Print a reviewed floor tag batch',{exact:true}).click();
 const scanner=page.getByRole('textbox',{name:'Scan next original floor tag'});
 for(const sku of ['stool-02','lamp-01']){await scanner.fill(sku);await scanner.press('Enter');}
 const order=page.getByRole('list',{name:'Floor tag print order'});
 await expect(order.locator('li')).toHaveCount(2);
 await expect(order.getByText('$23.01 asking',{exact:false})).toBeVisible();
 await expect(order.getByText('$19.03 asking',{exact:false})).toBeVisible();
 const reviewed=page.getByRole('checkbox',{name:/original floor tags and their print order/});
 await reviewed.check();
 await order.getByRole('button',{name:'Move LAMP-01 earlier',exact:true}).click({timeout:3500});
 await expect(order.getByRole('listitem').first()).toContainText('LAMP-01');
 await expect(reviewed).not.toBeChecked();
 await expect(page.getByRole('button',{name:'Verify and download 4 × 2-inch batch',exact:true})).toBeDisabled();
 await reviewed.check();
 const intercept='**/industry-operations/tag-print-batch';
 await page.route(intercept,async route=>{
   const request=route.request().postDataJSON();
   expect(request.selection).toEqual([
     {id:'print-lamp',version:1,sku:'LAMP-01',askingCents:1903},{id:'print-stool',version:1,sku:'STOOL-02',askingCents:2301},
   ]);
   await route.fulfill({json:{lines:[
     {...request.selection[0],title:'First <Lamp>'},{...request.selection[1],title:'Second stool',askingCents:2302},
   ]}});
 });
 let wrongPriceDownloaded=false;
 const priceTracker=()=>{wrongPriceDownloaded=true;};
 page.on('download',priceTracker);
 await page.getByRole('button',{name:'Verify and download 4 × 2-inch batch',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveText('The server snapshot did not match all reviewed tags and prices. Nothing was downloaded.');
 page.off('download',priceTracker);
 expect(wrongPriceDownloaded).toBe(false);
 await page.unroute(intercept);
 const result=page.waitForEvent('download');
 await page.getByRole('button',{name:'Verify and download 4 × 2-inch batch',exact:true}).click();
 const html=await result;
 expect(html.suggestedFilename()).toBe('consignment-floor-tags-4x2.html');
 const chunks:Buffer[]=[];for await(const chunk of await html.createReadStream())chunks.push(Buffer.from(chunk));
 const content=Buffer.concat(chunks).toString('utf-8');
 expect(content.indexOf('SKU LAMP-01')).toBeLessThan(content.indexOf('SKU STOOL-02'));
 expect(content).toContain('First &lt;Lamp&gt;');
 expect(content).toContain('$23.01');
 rows[1]={...rows[1],version:2}; // another register changes a selected item
 let staleDownload=false;const track=()=>{staleDownload=true;};page.on('download',track);
 await page.getByRole('button',{name:'Verify and download 4 × 2-inch batch',exact:true}).click();
 await expect(page.getByRole('alert')).toHaveText('Nothing was printed. Refresh the floor tags.');
 page.off('download',track);expect(staleDownload).toBe(false);
});
test('stock tag identifies the exact SKU, exports a printable label, and flags ambiguity',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('tag-a','stock_item','Jade <Vase>','on_floor',{sku:'VASE-01',askingPriceCents:1999}),
  row('tag-b','stock_item','Tall vase','received',{sku:'VASE-010',askingPriceCents:3999}),
  row('tag-c','stock_item','Old orange vase','sold',{sku:'DUP',askingPriceCents:2999}),
  row('tag-d','stock_item','Second orange vase','received',{sku:'dup',askingPriceCents:2999})];
 await start(page,'pos',rows);
 const lookup=page.getByRole('textbox',{name:'Scan or enter a tag'});
 await lookup.fill('vase-01');await lookup.press('Enter');
 await expect(page.getByRole('status')).toHaveText('One exact tag match.');
 await expect(page.getByText('Tall vase',{exact:true})).toHaveCount(0);
 const saved=page.waitForEvent('download');
 await page.getByRole('button',{name:'Download printable tag'}).click();
 const download=await saved;
 expect(download.suggestedFilename()).toBe('consignment-stock-tag.html');
 const stream=await download.createReadStream();
 const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));
 const label=Buffer.concat(chunks).toString('utf-8');
 expect(label).toContain('Jade &lt;Vase&gt;');
 expect(label).toContain('aria-label="Code 39 barcode"');
 expect(label).toContain('$19.99');
 expect(label).not.toContain('Tall vase');
 const beforeVersion=rows[0].version;
 rows[0]={...rows[0],version:beforeVersion+1}; // Another terminal changed stock after the original scan.
 let staleDownload=false;const track=()=>{staleDownload=true;};
 page.on('download',track);
 await page.getByRole('button',{name:'Download printable tag'}).click();
 await expect(page.getByRole('alert')).toContainText('No unique current printable tag.');
 page.off('download',track);
 expect(staleDownload).toBe(false);
 expect(rows[0].version).toBe(beforeVersion+1);

 await lookup.fill('dUp');await lookup.press('Enter');
 await expect(page.getByRole('status')).toContainText('Multiple items share this tag');
  const ambiguous=page.getByRole('region',{name:'Stock queue'});
  await expect(ambiguous.getByRole('button',{name:/Hold and add|Log sale|Put on floor|Review item|Download printable tag/})).toHaveCount(0);
 await expect(page.getByText('Old orange vase',{exact:true})).toBeVisible();
 await expect(page.getByText('Second orange vase',{exact:true})).toBeVisible();
 await lookup.fill('UNKNOWN');await lookup.press('Enter');
 await expect(page.getByRole('status')).toHaveText('No item has this tag.');
 await page.getByRole('button',{name:'Clear tag lookup'}).click();
 await expect(page.getByText('Tall vase',{exact:true})).toBeVisible();
});

test('editing an exact scan on a phone hides the previous item before Enter',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('tag-a','stock_item','Original bowl','on_floor',{sku:'BOWL-01',askingPriceCents:1101}),
  row('tag-b','stock_item','Next vase','on_floor',{sku:'VASE-010',askingPriceCents:2001})];
 await start(page,'scan-retry',rows,false);
 const stock=page.getByRole('region',{name:'Stock queue'});
 const input=stock.getByRole('textbox',{name:'Scan or enter a tag'});
 await expect(input).toHaveAttribute('autocomplete','off');
 await expect(input).toHaveAttribute('autocapitalize','none');
 await input.fill('bowl-01');await input.press('Enter');
 await expect(stock.getByRole('status')).toHaveText('One exact tag match.');
 await stock.getByRole('button',{name:'Review item',exact:true}).click();
 await expect(page.getByRole('region',{name:'Selected stock item'})).toBeVisible();
 await input.fill('vase-');
 await expect(stock.getByRole('status')).toContainText('Press Enter');
 await expect(stock.getByText('Original bowl',{exact:true})).toHaveCount(0);
 await expect(stock.getByRole('button',{name:'Hold and add to checkout',exact:true})).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Selected stock item'})).toHaveCount(0);
 await input.fill('vase-010');await input.press('Enter');
 await expect(stock.getByRole('status')).toHaveText('One exact tag match.');
 await expect(stock.getByText('Next vase',{exact:true})).toBeVisible();
 await expect(stock.getByText('Original bowl',{exact:true})).toHaveCount(0);
 await expect(stock.getByRole('button',{name:'Hold and add to checkout',exact:true})).toHaveCount(1);
 await stock.getByRole('button',{name:'Clear tag lookup',exact:true}).click();
 await expect(input).toBeFocused();
 await input.fill('   ');
 await expect(stock.getByRole('button',{name:'Find exact tag'})).toBeDisabled();
});

test('cashier estimates change locally and cannot reuse the previous tax or basket quote on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('stock-cart-a','stock_item','Dish','on_floor',{sku:'DISH-1',askingPriceCents:1100,consignorShareBps:6025}),
  row('stock-cart-b','stock_item','Vase','on_floor',{sku:'VASE-2',askingPriceCents:2001,consignorShareBps:6000}),
 ];
 await start(page,'cash-change-estimate',rows,false);
 const scan=page.getByRole('textbox',{name:'Scan or enter a tag'});
 const add=async(sku:string)=>{
  await scan.fill(sku);await scan.press('Enter');
  await page.getByRole('button',{name:'Hold and add to checkout',exact:true}).click();
  await expect(page.getByRole('button',{name:'In checkout',exact:true})).toBeVisible();
 };
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 const estimate=checkout.getByRole('region',{name:'Cash change estimate'});
 await add('DISH-1');
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await checkout.getByLabel('Already accepted tender').selectOption('cash');
 await checkout.getByLabel('Tax charged externally (USD)').fill('0.25');
 await estimate.getByRole('button',{name:'$20',exact:true}).click();
 await expect(estimate.getByRole('status')).toHaveText('Change due: $8.75');
 const breakdown=estimate.getByText('Show one way to count the change',{exact:true});
 await breakdown.click({timeout:2000});
 const counts=estimate.getByRole('list',{name:'Example bills and coins'});
 await expect(counts.getByRole('listitem')).toHaveText(['1 × $5 bill','3 × $1 bills','3 × quarters']);
 await expect(estimate.getByText('Check that these denominations are available before giving change.')).toBeVisible();
 await expect(checkout.getByLabel('Full tender already accepted (USD)')).toHaveValue('');
 await estimate.getByRole('textbox',{name:'Cash handed over (estimate only, USD)'}).fill('11.24');
 await expect(estimate.getByRole('status')).toHaveText('Cash short by $0.01');
 await expect(breakdown).toHaveCount(0);
 await checkout.getByLabel('Tax charged externally (USD)').fill('0.26');
 await expect(estimate.getByRole('textbox',{name:'Cash handed over (estimate only, USD)'})).toHaveValue('');
 await estimate.getByRole('button',{name:'Exact total',exact:true}).click();
 await expect(estimate.getByRole('status')).toHaveText('Change due: $0.00');
 await page.getByRole('button',{name:'Inventory',exact:true}).click();
 await add('VASE-2');
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await expect(estimate).toHaveCount(0);
 await checkout.getByLabel('Already accepted tender').selectOption('cash');
 await expect(estimate.getByText('Reviewed cash total:',{exact:false})).toContainText('$31.01');
 await expect(estimate.getByRole('textbox',{name:'Cash handed over (estimate only, USD)'})).toHaveValue('');
 await expect(checkout.getByLabel('Full tender already accepted (USD)')).toHaveValue('');
 expect(rows.every(record=>record.kind==='stock_item'&&record.status==='held')).toBeTruthy();
});

test('phone counter opens the one native scanner and receiving form before manager tools',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const stock=row('phone-counter-stock','stock_item','Blue bowl','on_floor',
   {sku:'PHONE-TAG-01',askingPriceCents:1200,consignorShareBps:6000});
 await start(page,'phone-counter',[stock]);
 const controls=page.getByRole('navigation',{name:'Consignment counter controls'});
 const scanner=page.getByRole('textbox',{name:'Scan or enter a tag'});
 await expect(scanner).toBeInViewport();
 await controls.getByRole('button',{name:'Checkout',exact:true}).click();
 await controls.getByRole('button',{name:'Scan tag',exact:true}).focus();
 await page.keyboard.press('Enter');
 await expect(scanner).toBeFocused();
 await scanner.fill('phone-tag-01');await scanner.press('Enter');
 await expect(page.getByText('One exact tag match.',{exact:true})).toBeVisible();
 await expect(page.getByText('Blue bowl',{exact:true})).toBeVisible();
 await controls.getByRole('button',{name:'Receive item',exact:true}).click();
 await expect(page.getByRole('textbox',{name:'Item name',exact:true})).toBeFocused();
 await controls.getByRole('button',{name:'More shop tools',exact:true}).click();
 await expect(page.getByRole('button',{name:'Consignors',exact:true})).toBeFocused();
 await page.getByRole('button',{name:'Pickup queue',exact:true}).click();
 await expect(page.getByRole('region',{name:'Internal pickup queue'})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
 await page.setViewportSize({width:1440,height:900});
 await expect(controls).toBeHidden();
 await expect(page.getByRole('navigation',{name:'Consignment work areas'}).getByRole('button',{name:'Pickup queue',exact:true})).toBeVisible();
});

test('390px counter quickly isolates its own current holds and preserves exact tag lookup',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const now=Date.parse('2026-12-15T15:00:00Z');
  await page.clock.install({time:new Date(now)});
  const writes:string[]=[];
  page.on('request',request=>{if(request.method()!=='GET'&&request.url().includes('/industry-operations'))writes.push(request.method());});
  const stock=(id:string,title:string,status:string,heldByMe=false,holdUntil='')=>row(id,'stock_item',title,status,{
    sku:id,askingPriceCents:1000,consignorShareBps:6000,heldByMe,holdUntil,
  });
  await start(page,'counter-current-holds',[
    stock('READY','Ready floor bowl','on_floor'),
    stock('MINE','My held lamp','held',true,new Date(now+10_000).toISOString()),
    stock('OTHER','Their held chair','held',false,new Date(now+60_000).toISOString()),
    stock('PAST','Expired held plate','held',true,new Date(now-60_000).toISOString()),
    stock('UNKNOWN','Uncertain held pot','held',true,'not a date'),
  ],false);
  const inventory=page.getByRole('region',{name:'Stock queue'});
  const mine=inventory.getByRole('button',{name:'My active holds',exact:true});
  await mine.click({timeout:3500});
  await expect(mine).toHaveAttribute('aria-pressed','true');
  await expect(inventory.getByText('My held lamp',{exact:true})).toBeVisible();
  for(const title of ['Ready floor bowl','Their held chair','Expired held plate','Uncertain held pot'])
    await expect(inventory.getByText(title,{exact:true})).toHaveCount(0);
  const scan=inventory.getByRole('textbox',{name:'Scan or enter a tag'});
  await scan.fill('OTHER');
  await expect(mine).toBeDisabled();
  await scan.press('Enter');
  await expect(inventory.getByText('Their held chair',{exact:true})).toBeVisible();
  await expect(inventory.getByText('My held lamp',{exact:true})).toHaveCount(0);
  await inventory.getByRole('button',{name:'Clear tag lookup'}).click();
  await expect(mine).toHaveAttribute('aria-pressed','true');
  await page.clock.runFor(15_100);
  await expect(inventory.getByText('No active holds of yours match this view.')).toBeVisible();
  await inventory.getByRole('button',{name:'On floor',exact:true}).click();
  await expect(inventory.getByText('Ready floor bowl',{exact:true})).toBeVisible();
  expect(writes).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('phone cashier scans and explicitly stages two exact tags without leaving checkout',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('stock-cart-a','stock_item','Dish','on_floor',{sku:'DISH-1',askingPriceCents:1100,consignorShareBps:6025}),
  row('stock-cart-b','stock_item','Vase','on_floor',{sku:'VASE-2',askingPriceCents:2001,consignorShareBps:6000}),
  row('duplicate-a','stock_item','Duplicate first','on_floor',{sku:'DUPE-1',askingPriceCents:1000}),
  row('duplicate-b','stock_item','Duplicate second','on_floor',{sku:'dupe-1',askingPriceCents:2000}),
 ];
 const writes:string[]=[];
 page.on('request',request=>{
  if(['POST','PATCH','DELETE'].includes(request.method()))writes.push(request.method()+' '+new URL(request.url()).pathname);
 });
 await start(page,'checkout-inline-tag-phone',rows);
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 const scanner=checkout.getByRole('region',{name:'Checkout tag scanner'});
 const tag=scanner.getByRole('textbox',{name:'Scan or enter checkout tag'});
 const add=scanner.getByRole('button',{name:'Hold and add scanned item'});
 await tag.fill('DISH');await tag.press('Enter');
 await expect(scanner.getByText('No exact tag match.')).toBeVisible();
 await expect(add).toHaveCount(0);
 await tag.fill('DUPE-1');await tag.press('Enter');
 await expect(scanner.getByText('Multiple items share this tag. Nothing can be added.')).toBeVisible();
 await expect(add).toHaveCount(0);
 await tag.fill('dish-1');await tag.press('Enter');
 await expect(scanner.getByText('Dish',{exact:true})).toBeVisible();
 await tag.fill('VASE-2');
 await expect(add).toHaveCount(0);
 expect(writes).toEqual([]);
 await tag.fill('DISH-1');await tag.press('Enter');await add.click();
 await expect(checkout.getByRole('button',{name:'Remove Dish from basket'})).toBeVisible();
 await expect(tag).toBeFocused();await expect(tag).toHaveValue('');
 await tag.fill('VASE-2');await tag.press('Enter');await add.click();
 await expect(checkout.getByRole('button',{name:'Remove Vase from basket'})).toBeVisible();
 await tag.fill('DISH-1');await tag.press('Enter');
 await expect(scanner.getByText('This item is already in this basket.')).toBeVisible();
 await expect(add).toHaveCount(0);
 expect(writes).toEqual([
  expect.stringMatching(/^PATCH .*\/modules\/consignment\/industry-operations\/stock-cart-a$/),
  expect.stringMatching(/^PATCH .*\/modules\/consignment\/industry-operations\/stock-cart-b$/),
 ]);
 expect(rows.filter(record=>record.kind==='recorded_cart')).toHaveLength(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('inline scanner does not stage an item or replay a conflicting hold',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('stock-cart-a','stock_item','Dish','on_floor',{sku:'DISH-1',askingPriceCents:1100})];
 let writes=0;
 page.on('request',r=>{if(r.method()==='PATCH'&&r.url().endsWith('/stock-cart-a'))writes++;});
 await start(page,'checkout-inline-conflict',rows);
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 const scan=checkout.getByRole('textbox',{name:'Scan or enter checkout tag'});
 await scan.fill('DISH-1');await scan.press('Enter');
 const add=checkout.getByRole('button',{name:'Hold and add scanned item'});
 await add.click();
 await expect(page.getByRole('alert')).toHaveText('Tag review is no longer current.');
 await expect(add).toBeDisabled();
 await expect(scan).toHaveValue('DISH-1');
 await expect(checkout.getByRole('button',{name:'Remove Dish from basket'})).toHaveCount(0);
 expect(writes).toBe(1);
 expect(rows[0].status).toBe('on_floor');
});

async function exerciseCheckoutHoldRelease(page:Page,wrong:boolean){
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('stock-cart-a','stock_item','Dish','on_floor',{sku:'DISH-1',askingPriceCents:1100}),
  row('stock-cart-b','stock_item','Vase','on_floor',{sku:'VASE-2',askingPriceCents:2001}),
 ];
 const writes:string[]=[];
 page.on('request',request=>{
  if(['POST','PATCH','DELETE'].includes(request.method()))
   writes.push(request.method()+' '+new URL(request.url()).pathname.split('/').at(-1));
 });
 await start(page,wrong?'checkout-release-wrong-receipt':'checkout-release-exact',rows,false);
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 const scan=checkout.getByRole('textbox',{name:'Scan or enter checkout tag'});
 for(const tag of ['DISH-1','VASE-2']){
  await scan.fill(tag);await scan.press('Enter');
  await checkout.getByRole('button',{name:'Hold and add scanned item'}).click();
 }
 const remove=checkout.getByRole('button',{name:'Remove Dish from basket'});
 const tender=checkout.getByLabel('Full tender already accepted (USD)');await tender.fill('31.01');await expect(remove).toBeDisabled();await tender.fill('');await expect(remove).toBeEnabled();
 await remove.click();
 if(wrong){
  await expect(page.getByRole('alert')).toHaveText('Could not verify this exact hold release. Refresh records before changing the basket.');
  await expect(remove).toBeDisabled();
  await page.getByRole('button',{name:'Refresh records'}).click();
  await expect(remove).toBeEnabled();
  await expect(checkout.getByText('DISH-1 · $11.00 · not held',{exact:true})).toBeVisible();
  await remove.click();
 }
 await expect(remove).toHaveCount(0);
 await expect(checkout.getByRole('button',{name:'Remove Vase from basket'})).toBeVisible();
 await expect(checkout.getByText('$20.01',{exact:true}).first()).toBeVisible();
 expect(writes).toEqual(['PATCH stock-cart-a','PATCH stock-cart-b','PATCH stock-cart-a']);
}

test('phone register removes a held item only after the exact release receipt (wrong item)',async({page})=>{
 await exerciseCheckoutHoldRelease(page,true);
});
test('phone register removes a held item only after the exact release receipt (matching)',async({page})=>{
 await exerciseCheckoutHoldRelease(page,false);
});

for(const delayedTimer of [false,true])test(`checkout stops at hold expiry with ${delayedTimer?'a delayed timer':'no cashier input'}`,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const now=Date.now();
 await page.clock.install({time:new Date(now)});
 const rows=[row('stock-cart-a','stock_item','Test dish','on_floor',{sku:'DISH-HOLD',askingPriceCents:1100})];
 let recorded=0;
 page.on('request',request=>{
   if(request.method()==='POST'&&request.url().includes('/industry-operations'))recorded++;
 });
 await start(page,'cash-hold-expiry',rows,false);
 const scan=page.getByRole('textbox',{name:'Scan or enter a tag'});
 await scan.fill('DISH-HOLD');await scan.press('Enter');
 await page.getByRole('button',{name:'Hold and add to checkout',exact:true}).click();
 await expect(page.getByRole('button',{name:'In checkout',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const desk=page.getByRole('region',{name:'Recorded tender checkout'});
 const submit=desk.getByRole('button',{name:'Record checkout and create receipt',exact:true});
 await expect(submit).toBeEnabled();
 await desk.getByLabel('Already accepted tender').selectOption('cash');
 if(delayedTimer){
   await desk.getByLabel('External receipt or unique cash drawer reference').fill('EXPIRY-TEST');
   await desk.getByLabel('Full tender already accepted (USD)').fill('11.00');
   await desk.getByRole('checkbox',{name:/I verified every held item/}).check();
   await page.clock.setSystemTime(new Date(now+901_000));
   await submit.click();
   await expect(page.getByRole('alert')).toContainText('A basket hold expired');
 }else{
   await page.clock.fastForward(901_000);
   await expect(submit).toHaveCount(0,{timeout:3000});
   await expect(desk.getByText(/Do not collect another tender/)).toBeVisible();
 }
 expect(recorded).toBe(0);
 expect(rows[0].status).toBe('held');
});

test('manager verifies the exact saved batch after a mismatched receipt without receiving stock again',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const today=new Date().toISOString().slice(0,10);
 const rows=[
  row('batch-owner','consignor','Synthetic batch owner','active',{reference:'BATCH-OWNER'}),
  row('batch-agreement','consignor_agreement','Written exact split','recorded',{consignorId:'batch-owner',effectiveOn:today,consignorShareBps:6025}),
 ];
 await start(page,'batch-intake-uncertain',rows);
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();
 let writes=0;
 page.on('request',req=>{if(req.method()==='POST'&&req.postDataJSON()?.kind==='batch_intake')writes++;});
 const desk=page.getByRole('region',{name:'Reviewed batch intake'});
 const form=desk.getByRole('form',{name:'Receive a reviewed batch'});
 await form.getByLabel('Batch consignor').selectOption({label:'Synthetic batch owner'});
 await expect(form.getByText('Current written split: 60.25% · Frozen on receipt.',{exact:true})).toBeVisible();
 await form.getByLabel('Intake receipt reference').fill('BATCH-PHONE-007');
 await form.getByRole('button',{name:'Add another intake item'}).click();
 async function fill(index:number,title:string,sku:string,price:string){
  const group=form.getByRole('group',{name:'Intake item '+index});
  await group.getByLabel('Item title').fill(title);
  await group.getByLabel('Exact item SKU').fill(sku);
  await group.getByLabel('Asking price (USD)').fill(price);
  await group.getByRole('combobox',{name:/^Condition\b/}).selectOption('excellent');
  await group.getByLabel('Category').fill('Home');
 }
 await fill(1,'Intake lamp','batch-phone-a','20.01');
 await fill(2,'Intake table','BATCH-PHONE-A','45.00');
 await form.getByRole('checkbox',{name:/reviewed the physical items/}).check();
 await form.getByRole('button',{name:'Seal reviewed batch intake'}).click();
 await expect(desk.getByRole('alert')).toHaveText('Every item in this batch needs a distinct SKU.');
 expect(rows.filter(item=>item.kind==='stock_item')).toHaveLength(0);
 await form.getByRole('group',{name:'Intake item 2'}).getByLabel('Exact item SKU').fill('BATCH-PHONE-B');
 await expect(form.getByRole('checkbox',{name:/reviewed the physical items/})).not.toBeChecked();
 await form.getByRole('checkbox',{name:/reviewed the physical items/}).check();
 await form.getByRole('button',{name:'Seal reviewed batch intake'}).click();
 await expect(desk.getByRole('button',{name:'Check original batch receipt'})).toBeVisible();
 await expect(form.getByRole('button',{name:'Seal reviewed batch intake'})).toBeDisabled();
 await expect(desk.getByText('All batch items received.',{exact:false})).toHaveCount(0);
 expect(writes).toBe(1);
 await desk.getByRole('button',{name:'Check original batch receipt'}).click();
 await expect(desk.getByText('Original batch receipt verified. No new intake was submitted.',{exact:true})).toBeVisible();
 expect(writes).toBe(1);
 expect(rows.filter(item=>item.kind==='stock_item')).toHaveLength(2);
 expect(rows.filter(item=>item.kind==='batch_intake')).toHaveLength(1);
});

test('390px checkout rebuilds a basket from exact active holds without writing a hold or tender',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const now=Date.now();
 const startAt=new Date(now);
 await page.clock.install({time:startAt});
 const expires=(ms:number)=>new Date(now+ms).toISOString();
 const stock=(id:string,title:string,sku:string,heldByMe:boolean,holdUntil:string,askingPriceCents=1100)=>
  row(id,'stock_item',title,'held',{sku,askingPriceCents,heldByMe,holdUntil});
 const rows=[
  stock('own-long','Lamp','OWN-LAMP',true,expires(240_000)),
  stock('own-soon','Bowl','OWN-BOWL',true,expires(15_000)),
  stock('other','Other holder','OTHER',false,expires(60_000)),
  stock('expired','Expired plate','EXPIRED',true,expires(-60_000)),
  stock('uncertain','Unknown date','UNCERTAIN',true,'not-a-date'),
  stock('bad-price','Unknown price','BAD-PRICE',true,expires(30_000),0),
  stock('dupe','Duplicate tag','DUP',true,expires(90_000)),
  row('floor-dup','stock_item','Another item','on_floor',{sku:'dup',askingPriceCents:1000}),
 ];
 const writes:string[]=[];
 page.on('request',request=>{if(['POST','PATCH','DELETE'].includes(request.method()))writes.push(request.url());});
 await start(page,'checkout-reuse-holds',rows);
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 const scanner=checkout.getByRole('region',{name:'Checkout tag scanner'});
 await scanner.getByText('My active holds (2)',{exact:true}).click({timeout:3500});
 const holds=scanner.getByRole('region',{name:'My active checkout holds'});
 const review=holds.getByRole('button',{name:/Review held/});
 await expect(review).toHaveText(['Review held Bowl · OWN-BOWL','Review held Lamp · OWN-LAMP']);
 await review.first().click();
 const add=scanner.getByRole('button',{name:'Add held scanned item'});
 await expect(add).toBeVisible();
 await expect(checkout.getByRole('button',{name:'Remove Bowl from basket'})).toHaveCount(0);
 await page.clock.runFor(15_100);
 await expect(add).toHaveCount(0);
 await expect(review).toHaveText(['Review held Lamp · OWN-LAMP']);
 await review.first().click();
 await expect(add).toBeFocused();
 await add.click();
 await expect(checkout.getByRole('button',{name:'Remove Lamp from basket'})).toBeVisible();
 await expect(scanner.getByRole('textbox',{name:'Scan or enter checkout tag'})).toBeFocused();
 await expect(holds.getByText('No eligible unstaged holds.',{exact:true})).toBeVisible();
 expect(writes).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('phone sealed count withholds a recovery tied to the wrong original recount version',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const item=row('recount-fixture-item','stock_item','Missing brass dish','on_floor',{sku:'RECOUNT-DISH'});
 const source=[{id:item.id,sku:item.data.sku,title:item.title,version:item.version,observation:'missing'}];
 const count=row('sealed-by-other','cycle_count','Another manager count','recorded',{
  reference:'COUNT-OTHER',expectedCount:1,seenCount:0,missingCount:1,lines:JSON.stringify(source),sealedByMe:false});
 const facts={countId:count.id,stockId:item.id,sku:item.data.sku,countReference:'COUNT-OTHER',expectedVersion:1};
 const prior=row('recount-one','cycle_discrepancy_review','Exact original recount','reviewed',{
  ...facts,reviewerId:'different-manager',reviewedByMe:false,outcome:'still_missing',
  reference:'COUNT-EXACT',reason:'Original check did not locate the dish.'});
 const recovery=row('wrong-recovery','cycle_discrepancy_review','Unverified recovery','reviewed',{
  ...facts,reviewerId:'other-manager',reviewedByMe:false,outcome:'located_after_recount',
  originalReviewId:prior.id,originalReviewVersion:prior.version+1,reference:'DO-NOT-SHOW',reason:'Unrelated proof.'});
 const rows=[item,count,prior,recovery];
 let writes=0;
 page.on('request',req=>{if(req.method()!=='GET'&&req.url().includes('/industry-operations'))writes++;});
 await start(page,'recovery-proof-mismatch',rows);
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 const counts=page.getByRole('region',{name:'Sealed cycle counts'});
 await counts.getByText('COUNT-OTHER · Expected 1 · Present 0 · Missing 1',{exact:true}).click();
 await expect(counts.getByRole('alert')).toContainText('Could not verify the linked recount evidence',{timeout:3500});
 await expect(counts.getByText(/Later physical recovery recorded/)).toHaveCount(0);
 await expect(counts.getByText(/DO-NOT-SHOW/)).toHaveCount(0);
 await expect(counts.getByRole('button',{name:'Seal physical recovery evidence'})).toHaveCount(0);
 expect(writes).toBe(0);
});


test('phone confirms the actual bin and its retained move after an unclear response without moving twice',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const stock=row('fixture-bin-lamp','stock_item','Brass lamp','on_floor',{sku:'STORE-LAMP-01',askingPriceCents:4400,consignorShareBps:6000});
 const rows=[stock];
 let posts=0;
 page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/industry-operations'))posts++;});
 await start(page,'binary-bin-move-lost',rows);
 await page.getByRole('button',{name:'Stock bins',exact:true}).click();
 const bins=page.getByRole('region',{name:'Stock bins',exact:true});
 const scan=bins.getByRole('textbox',{name:'Exact stock tag'});
 await scan.fill('store-lamp-01');await scan.press('Enter');
 const review=bins.getByRole('form',{name:'Review stock bin movement'});
 await review.getByRole('textbox',{name:'Destination bin'}).fill('Shop/Floor/A2');
 await review.getByRole('textbox',{name:'Movement reference'}).fill('BIN-RETURN-EXACT');
 await review.getByRole('textbox',{name:'Why was it moved?'}).fill('Placed on the verified synthetic shelf.');
 await review.getByRole('checkbox',{name:/verified the source/}).check();
 await review.getByRole('button',{name:'Record reviewed bin move'}).click();
 await expect(bins.getByRole('status')).toContainText('Verified the retained bin movement',{timeout:3500});
 await expect(bins.getByText('BIN-RETURN-EXACT · STORE-LAMP-01 · Unassigned to SHOP/FLOOR/A2',{exact:true})).toBeVisible();
 await expect(bins.getByRole('alert')).toHaveCount(0);
 expect(posts).toBe(1);
 expect(rows.find(record=>record.id===stock.id)).toMatchObject({version:2,status:'on_floor',
   data:{binCode:'SHOP/FLOOR/A2',binTransferId:'bin-event-BIN-RETURN-EXACT',askingPriceCents:4400,consignorShareBps:6000}});
});

test('phone does not confirm or retry a stale bin response with conflicting retained evidence',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const stock=row('fixture-bin-lamp','stock_item','Brass lamp','on_floor',{sku:'STORE-LAMP-01'});
 const rows=[stock];
 let posts=0;
 page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/industry-operations'))posts++;});
 await start(page,'binary-bin-move-conflicting',rows);
 await page.getByRole('button',{name:'Stock bins',exact:true}).click();
 const bins=page.getByRole('region',{name:'Stock bins',exact:true});
 await bins.getByRole('textbox',{name:'Exact stock tag'}).fill('STORE-LAMP-01');
 await bins.getByRole('button',{name:'Find stock tag'}).click();
 const review=bins.getByRole('form',{name:'Review stock bin movement'});
 await review.getByRole('textbox',{name:'Destination bin'}).fill('SHOP/FLOOR/A2');
 await review.getByRole('textbox',{name:'Movement reference'}).fill('BIN-RETURN-CONFLICT');
 await review.getByRole('textbox',{name:'Why was it moved?'}).fill('Placed on the verified synthetic shelf.');
 await review.getByRole('checkbox',{name:/verified the source/}).check();
 await review.getByRole('button',{name:'Record reviewed bin move'}).click();
 await expect(bins.getByRole('alert')).toContainText('Could not verify this exact bin move');
 await expect(bins.getByRole('status').filter({hasText:/Bin movement recorded|Verified the retained/})).toHaveCount(0);
 await expect(review).toHaveCount(0);
 expect(posts).toBe(1);
});

test('phone movement history paginates and finds only the exact tag or correction reference',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=Array.from({length:23},(_,i)=>row('movement-'+i,'bin_transfer','Reviewed bin transfer','recorded',{
   reference:'BIN-HIST-'+String(i).padStart(2,'0'),sku:i===22?'LAMP-01':i===21?'LAMP-010':'SHELF-'+i,
   stockTitle:'Synthetic physical item',expectedFrom:'SHOP/A1',destination:'SHOP/Z9',reason:'Verified in the shop',
   ...(i===22?{correctsId:'movement-original'}:{}),
 }));
 const writes:string[]=[];
 page.on('request',request=>{if(['POST','PATCH','PUT','DELETE'].includes(request.method()))writes.push(request.url());});
 await start(page,'bin-history',rows);
 await page.getByRole('button',{name:'Stock bins',exact:true}).click();
 const history=page.getByRole('region',{name:'Stock movement history'});
 await expect(history.locator(':scope > details > summary')).toHaveCount(20);
 await expect(history.getByText('Showing 1–20 of 23 loaded movements.')).toBeVisible();
 await history.getByRole('button',{name:'More movements'}).click();
 await expect(history.locator(':scope > details > summary')).toHaveCount(3);
 const filter=history.getByRole('searchbox',{name:'Find exact stock tag or movement reference'});
 await filter.fill(' lamp-01 ');
 await expect(history.locator(':scope > details > summary')).toHaveText(['BIN-HIST-22 · LAMP-01 · SHOP/A1 to SHOP/Z9']);
 await expect(history.getByText(/LAMP-010/)).toHaveCount(0);
 await filter.fill('bin-hist-21');
 await expect(history.locator(':scope > details > summary')).toHaveText(['BIN-HIST-21 · LAMP-010 · SHOP/A1 to SHOP/Z9']);
 const bin=history.getByRole('searchbox',{name:'Exact bin code'});
 await bin.fill(' shop/a1 ');
 const direction=history.getByRole('combobox',{name:'Bin movement direction'});
 await direction.selectOption('in');
 await expect(history.locator(':scope > details > summary')).toHaveCount(0);
 await direction.selectOption('out');
 await expect(history.locator(':scope > details > summary')).toHaveText(['BIN-HIST-21 · LAMP-010 · SHOP/A1 to SHOP/Z9']);
 await filter.fill('missing');
 await expect(history.getByText('No exact matches in loaded movement history.')).toBeVisible();
 await history.getByRole('button',{name:'Clear movement filter'}).click();
 await expect(filter).toBeFocused();
 await expect(history.locator(':scope > details > summary')).toHaveCount(20);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
 expect(writes).toEqual([]);
});

test('Consignment phone verifies the original bin correction without sending it twice',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const original=row('bin-event-BIN-BROWSER-2','bin_transfer','Stock bin movement','recorded',{
   stockId:'fixture-bin-lamp',sku:'STORE-LAMP-01',stockTitle:'Brass lamp',expectedVersion:2,
   expectedFrom:'SHOP/FLOOR/A2',destination:'SHOP/DISPLAY/Z9',reference:'BIN-BROWSER-2',reason:'Placed on verified shelf.',
   stageAtMove:'on_floor',newVersion:3,reviewed:true,
 });
 const rows=[original,{...row('fixture-bin-lamp','stock_item','Brass lamp','on_floor',
    {sku:'STORE-LAMP-01',askingPriceCents:4400,consignorShareBps:6000,binCode:'SHOP/DISPLAY/Z9',binTransferId:original.id}),version:3}];
 let writes=0,reads=0;
 page.on('request',request=>{if(request.url().endsWith('/industry-operations')){
   if(request.method()==='POST')writes++;if(request.method()==='GET')reads++;
 }});
 await start(page,'bin-correction-wrong-response',rows);
 await page.getByRole('button',{name:'Stock bins',exact:true}).click();
 const bins=page.getByRole('region',{name:'Stock bins',exact:true});
 await bins.getByText('BIN-BROWSER-2 · STORE-LAMP-01 · SHOP/FLOOR/A2 to SHOP/DISPLAY/Z9',{exact:true}).click();
 await bins.getByText('Correct this latest named-bin move',{exact:true}).click();
 const correction=bins.getByRole('form',{name:'Correct bin move BIN-BROWSER-2'});
 await correction.getByLabel('Correction evidence reference').fill(' bin-browser-correct ');
 await correction.getByLabel('Why was this location corrected?').fill('The item was physically put back on its prior shelf.');
 await correction.getByRole('checkbox').check();
 const before=reads;
 await correction.getByRole('button',{name:'Record physically verified correction'}).click();
 await expect(bins.getByRole('status').filter({hasText:'Verified the retained bin correction and current stock location.'})).toBeVisible();
 expect(reads).toBeGreaterThan(before);
 expect(writes).toBe(1);
 expect(rows.find(item=>item.id===original.id)).toEqual(original);
 expect(rows.find(item=>item.id==='fixture-bin-lamp')?.data).toMatchObject({binCode:'SHOP/FLOOR/A2',askingPriceCents:4400});
});


test('manager releases two exact matched intake items on phone and checks original lost receipt without repeating write',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const batchId='11111111-1111-4111-8111-111111111111',handoffId='22222222-2222-4222-8222-222222222222',party='33333333-3333-4333-8333-333333333333';
 const originals=['good','fair','needs_review'].map((condition,i)=>({id:`44444444-4444-4444-8444-44444444444${i}`,sku:'MATCH-'+i,title:'Matched '+i,askingCents:1000+i,condition,category:'Home'}));
 const frozen={consignorId:party,consignorShareBps:6000};
 const batch=row(batchId,'batch_intake','Original batch','recorded',{...frozen,reference:'PHONE-MATCH',itemCount:3,receivedOn:'2026-12-06',receiptRows:JSON.stringify(originals)});
 const handoff=row(handoffId,'intake_review','Original handoff','recorded',{batchId,batchVersion:1,reference:'PHONE-HANDOFF',discrepancies:0,recordedRows:JSON.stringify(originals.map(x=>({id:x.id,sku:x.sku,version:1,result:'present'})))});
 const rows=[row(party,'consignor','Original consignor','active',{reference:'P-1'}),batch,handoff,...originals.map(x=>row(x.id,'stock_item',x.title,'received',{...frozen,batchIntakeId:batchId,sku:x.sku,batchCondition:x.condition,batchCategory:x.category,askingPriceCents:x.askingCents}))];
 await start(page,'floor-batch',rows);let posts=0,reads=0;let receipt:Record<string,unknown>|null=null;
 await page.route('**/industry-operations/intake-floor-batch/'+batchId+'*',async r=>{
  expect(r.request().headers()['x-tenant-id']).toBe('tenant-fixture');const u=new URL(r.request().url());
  if(r.request().method()==='POST'){posts++;const body=r.request().postDataJSON();expect(body.selection).toEqual(originals.slice(0,2).map(x=>({id:x.id,sku:x.sku,askingCents:x.askingCents,version:1})));expect(body.handoffId).toBe(handoffId);expect(body.reviewed).toBe(true);
   receipt={receiptId:'55555555-5555-4555-8555-555555555555',tenantId:'tenant-fixture',batchId,requestId:body.requestId,batchVersion:1,handoffId,handoffVersion:1,lines:body.selection.map((x:object)=>({...x,resultingVersion:2}))};
   for(const item of rows.filter(x=>originals.slice(0,2).some(o=>o.id===x.id))){item.status='on_floor';item.version=2;}return r.abort();}
  expect(r.request().method()).toBe('GET');reads++;if(u.searchParams.has('requestId')){expect(u.searchParams.get('requestId')).toBe(receipt?.requestId);return r.fulfill({json:receipt});}
  return r.fulfill({json:{tenantId:'tenant-fixture',batchId,receipts:[receipt]}});
 });
 await page.getByRole('button',{name:'Batch intake',exact:true}).click();await page.getByText(/PHONE-MATCH · 3 received/).click();
 const release=page.getByRole('region',{name:'Release matched intake batch'});
 await expect(release.getByRole('checkbox',{name:/MATCH-2/})).toHaveCount(0);
 await release.getByRole('checkbox',{name:/MATCH-0/}).check();await expect(release.getByRole('button',{name:'Release 1 reviewed items together'})).toBeDisabled();
 await release.getByRole('checkbox',{name:/MATCH-1/}).check();await release.getByRole('checkbox',{name:/physically matched/}).check();
 await release.getByRole('button',{name:'Release 2 reviewed items together'}).click();await expect(release.getByRole('status')).toContainText('unconfirmed');
 await release.getByRole('button',{name:'Check original floor release'}).click();await expect.poll(()=>reads).toBe(1);expect(posts).toBe(1);
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});await page.getByRole('button',{name:'Batch intake',exact:true}).click();await page.getByText(/PHONE-MATCH · 3 received/).click();
 await release.getByRole('button',{name:'Load my saved floor release receipts'}).click();await expect(release).toContainText('Historical receipt, not current stock status');await expect(release).toContainText('MATCH-0');await expect(release).toContainText('MATCH-1');expect(posts).toBe(1);expect(reads).toBe(2);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
 await page.setViewportSize({width:1440,height:900});await expect(release.getByText('Historical receipt, not current stock status.')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('manager reviewed checkout uses net line prices, explicit tax, and reopens a mobile receipt',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[
  row('stock-cart-a','stock_item','Dish','on_floor',{sku:'DISH-1',askingPriceCents:1100,consignorShareBps:6025}),
  row('stock-cart-b','stock_item','Vase','on_floor',{sku:'VASE-2',askingPriceCents:2001,consignorShareBps:6000}),
 ];
 await start(page,'manager-pricing-phone',rows);
 const scan=page.getByRole('textbox',{name:'Scan or enter a tag'});
 for(const sku of ['DISH-1','VASE-2']){
  await scan.fill(sku);await scan.press('Enter');await page.getByRole('button',{name:'Hold and add to checkout'}).click();
  await expect(page.getByRole('button',{name:'In checkout',exact:true})).toBeVisible();
 }
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 const checkout=page.getByRole('region',{name:'Recorded tender checkout'});
 await checkout.getByRole('checkbox',{name:/Use reviewed item discounts/}).check();
 await expect(checkout.getByRole('button',{name:'Record checkout and create receipt'})).toBeDisabled();
 await checkout.getByRole('textbox',{name:'Reviewed tax rate (%)'}).fill('7.25');
 await checkout.getByLabel('Manager pricing reason').selectOption('approved_promotion');
 await checkout.getByRole('textbox',{name:'Discount for Dish (USD)'}).fill('1.00');
 await checkout.getByRole('textbox',{name:'Discount for Vase (USD)'}).fill('2.00');
 await expect(checkout.getByText('Reviewed item proceeds: $28.01')).toBeVisible();
 await checkout.getByRole('combobox',{name:'Already accepted tender'}).selectOption('cash');
 await checkout.getByRole('textbox',{name:'External receipt or unique cash drawer reference'}).fill('REVIEWED-PRICE');
 await expect(checkout.getByRole('textbox',{name:'Reviewed calculated tax (USD)'})).toHaveValue('2.03');
 await checkout.getByRole('button',{name:'Use reviewed total'}).click();
 await expect(checkout.getByRole('textbox',{name:'Full tender already accepted (USD)'})).toHaveValue('30.04');
 const verified=checkout.getByRole('checkbox',{name:/verified every held item/});await verified.check();
 // A pricing edit invalidates the paid amount and confirmation.
 await checkout.getByRole('textbox',{name:'Discount for Dish (USD)'}).fill('1.01');
 await expect(verified).not.toBeChecked();
 await expect(checkout.getByRole('textbox',{name:'Full tender already accepted (USD)'})).toHaveValue('');
 await checkout.getByRole('textbox',{name:'Discount for Dish (USD)'}).fill('1.00');
 await checkout.getByRole('button',{name:'Use reviewed total'}).click();await verified.check();
 await checkout.getByRole('button',{name:'Record checkout and create receipt'}).click();
 const receipts=page.getByRole('region',{name:'Recorded checkout receipts'});
 await expect(receipts.getByText(/REVIEWED-PRICE.*\$30\.04/)).toBeVisible();
 expect(rows.filter(r=>r.kind==='recorded_cart')).toHaveLength(1);
 await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});
 await page.getByRole('button',{name:'Checkout',exact:true}).click();
 await receipts.getByText(/REVIEWED-PRICE.*\$30\.04/).click();
 await expect(receipts.getByText('VASE-2: original $20.01, discount $2.00, final proceeds $18.01')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('manager receives shop-owned property and reopens its separate receipt on a phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await start(page,'owned-intake-phone',[]);
 await page.getByRole('button',{name:'Shop-owned intake and inventory (0)'}).click();
 const intake=page.getByRole('region',{name:'Shop-owned inventory intake'});
 await intake.getByLabel('Acquisition evidence reference').fill('SHOP-ACQ-01');
 await intake.getByLabel('Ownership basis').selectOption('purchased');
 await intake.getByLabel('Item title').fill('Shop lamp');await intake.getByLabel('Unique SKU / tag').fill('OWN-LAMP');
 await intake.getByLabel('Actual condition').selectOption('good');await intake.getByLabel('Physical receiving bin').fill('recv/a1');
 await intake.getByLabel('Asking price (USD)').fill('25');await intake.getByLabel('Recorded acquisition cost (USD)').fill('9');
 await intake.getByRole('button',{name:'Review acquisition',exact:true}).click();
 const review=intake.getByRole('region',{name:'Review shop ownership'});
 await expect(review.getByText('OWN-LAMP · Shop lamp')).toBeVisible();
 await expect(review.getByRole('button',{name:'Record reviewed shop-owned intake'})).toBeDisabled();
 await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Record reviewed shop-owned intake'}).click();
 await expect(intake.getByText('Owned receiving inventory (1)')).toBeVisible();
 await intake.getByText(/SHOP-ACQ-01 ·/).click();
 await expect(intake.getByText(/OWN-LAMP · Shop lamp · good · RECV\/A1/)).toBeVisible();
 await expect(intake.getByText('Shop-owned · good · RECV/A1')).toBeVisible();
 await intake.getByText('Manage exact owned item').click();
 await intake.getByLabel('Verified destination bin').fill('SHOP/B2');
 await intake.getByLabel('Unique physical action reference').fill('MOVE-OWN-1');
 await intake.getByLabel('Reason and observed evidence').fill('Physically verified move to display');
 await intake.getByText('I physically checked this exact original tag and confirm the action already took place.').click();
 await intake.getByRole('button',{name:'Record reviewed stock action'}).click();
 await expect(intake.getByText('Shop-owned · good · SHOP/B2')).toBeVisible();
 await intake.getByText(/MOVE-OWN-1 · OWN-LAMP/).click();
 await expect(intake.getByText('RECV/A1 / good → SHOP/B2 / good · received',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});


test('manager scans complete signed location cohort and seals a misplaced tag on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row('11111111-1111-4111-8111-111111111111','stock_item','Lamp','received',{sku:'LOC-A',binCode:'RECV/A1',askingPriceCents:1000}),row('22222222-2222-4222-8222-222222222222','stock_item','Clock','received',{sku:'LOC-B',binCode:'RECV/A1',askingPriceCents:2000})];
 await start(page,'location-phone',rows);
 await page.getByRole('button',{name:'Cycle count',exact:true}).click();
 const desk=page.getByRole('region',{name:'Complete location cycle count'});await desk.getByLabel('Named inventory bin').fill('recv/a1');await desk.getByLabel('Recorded stock stage').selectOption('received');await desk.getByRole('button',{name:'Load complete location cohort'}).click();
 const cohort=desk.getByRole('region',{name:'Exact location cohort'});await expect(cohort.getByText('RECV/A1 · received · 2 expected items')).toBeVisible();
 await cohort.getByLabel('Scan or enter exact expected tag').fill('LOC-A');await cohort.getByRole('button',{name:'Find exact location tag'}).click();await cohort.getByRole('button',{name:'Seen in expected bin'}).click();
 await cohort.getByLabel('Scan or enter exact expected tag').fill('LOC-B');await cohort.getByRole('button',{name:'Find exact location tag'}).click();await cohort.getByLabel('Actually observed bin').fill('RECV/B2');await cohort.getByRole('button',{name:'Seen in different bin'}).click();
 await cohort.getByLabel('Count reference').fill('LOC-PHONE-01');await cohort.getByLabel('Variance reason / investigation reference').fill('Clock found in wrong receiving bin');await cohort.getByRole('checkbox').check();await cohort.getByRole('button',{name:'Seal complete location count'}).click();
 await desk.getByText(/LOC-PHONE-01 · RECV\/A1/).click();await expect(desk.getByText('1 seen · 0 missing · 1 misplaced')).toBeVisible();await expect(desk.getByText('Expected RECV/A1 · observed RECV/B2')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});


test('manager associates existing negative POS row and retains file reconciliation on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const rows=[row(posReturnId,'checkout_line_return','Synthetic refund','recorded',{sku:'POS-RET',returnDate:'2026-12-10',refundedItemCents:2001}),row(posSourceId,'pos_evidence_review','Saved refund POS file','recorded',{sourceSha256:'e'.repeat(64),mappingVersion:'normalized-pos-v1',evidenceA:'M+'+(2001).toString(36).padStart(6,'0')+'M-'+(2001).toString(36).padStart(6,'0'),evidenceB:'',evidenceC:'',evidenceD:'',totalRows:2,reviewed:2,duplicates:0,conflicts:0,invalid:0,unresolved:0,saleBasisCents:2001,refundBasisCents:2001})];
 await start(page,'pos-reconciliation-phone',rows);await page.getByRole('button',{name:'POS review',exact:true}).click();await page.getByText(/Saved refund POS file.*2\/2 matched/).click();await page.getByLabel('Saved row filter').selectOption('reviewed');await page.getByText('Associate an existing checkout refund',{exact:true}).click();
 await page.getByLabel('Existing native return').selectOption(posReturnId);await page.getByLabel('Original source SKU').fill('POS-RET');await page.getByLabel('Original source refund date').fill('2026-12-10');await page.getByLabel('Original external refund reference').fill('POS-REFUND');await page.getByLabel('Original external sale reference').fill('POS-SALE');await page.getByLabel('Why the refund matches').fill('Verified exact original refund evidence');await page.getByRole('checkbox',{name:/compared this row/}).check();await page.getByRole('button',{name:'Record reviewed refund association'}).click();
 await page.getByText(/Saved refund POS file.*2\/2 matched/).click();
 const desk=page.getByRole('region',{name:'Native POS import reconciliation'});await desk.getByRole('button',{name:'Compare saved source with native records'}).click();await expect(desk.getByText('1 linked · 1 unmatched · 0 excluded')).toBeVisible();await desk.getByLabel('Reconciliation receipt reference').fill('POS-RECON-01');await desk.getByRole('checkbox',{name:/reviewed the linked/}).check();await desk.getByRole('button',{name:'Save reviewed import reconciliation'}).click();
 await page.getByText(/Saved refund POS file.*2\/2 matched/).click();await expect(desk.getByText(/POS-RECON-01 ·/)).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});


test('manager prepares minimum payout review and an independent bookkeeper unlocks exact external recording on phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});const rows=[row('payout-party','consignor','Worksheet party','active',{reference:'P-1'}),row('payout-close','period_statement','Archived balance','closed',{consignorId:'payout-party',month:'2020-01',periodStart:'2020-01-01',periodThrough:'2020-01-31',openingCents:0,salePayableCents:1808,recordedPaidCents:0,recordedReturnCents:0,closingCents:1808})];
 await start(page,'payout-approval-phone',rows);const open=async()=>{await page.getByRole('button',{name:'Settlements',exact:true}).click();await page.getByRole('combobox',{name:'Show settlements for'}).selectOption('payout-party');};await open();const panel=page.getByRole('region',{name:'External payout worksheets'});await panel.getByRole('button',{name:'Prepare exact payout worksheet'}).click();
 const approval=panel.getByRole('region',{name:'Payout threshold and independent approval'});await expect(panel.getByRole('button',{name:'Record completed payout'})).toHaveCount(0);await approval.getByLabel('Shop minimum payout threshold (USD)').fill('10');await approval.getByLabel('Approved shop policy reference').fill('SHOP-MIN-10');await approval.getByLabel('Unique approval evidence reference').fill('APPROVAL-REQUEST');await approval.getByLabel('Review reason').fill('Reviewed exact shop policy and worksheet');await approval.getByRole('checkbox').check();await approval.getByRole('button',{name:'Request independent payout review'}).click();
 await panel.getByText(/Draft · no payout recorded · 2020-01/).click();await expect(approval.getByText('A different authorized manager or bookkeeper must review this worksheet.')).toBeVisible();
 rows.find(r=>r.kind==='payout_approval_request')!.data.recordedByMe=false;await page.reload();await page.addStyleTag({content:css});await page.addScriptTag({content:js});await open();await panel.getByText(/Draft · no payout recorded · 2020-01/).click();
 await approval.getByLabel('Independent decision').selectOption('approved');await approval.getByLabel('Unique approval evidence reference').fill('APPROVAL-DECISION');await approval.getByLabel('Review reason').fill('Independent bookkeeper verified exact worksheet');await approval.getByRole('checkbox').check();await approval.getByRole('button',{name:'Record independent payout decision'}).click();
 await panel.getByText(/Draft · no payout recorded · 2020-01/).click();await expect(approval.getByText(/Approved independently/)).toBeVisible();await expect(panel.getByRole('button',{name:'Record completed payout'})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});


test('manager exports exact reconciled stock sources from phone',async({page})=>{
 await page.setViewportSize({width:390,height:844});await start(page,'stock-proof-phone',[]);await page.getByRole('button',{name:'Stock report',exact:true}).click();
 const desk=page.getByRole('region',{name:'Stock aging and sell-through'});await desk.getByRole('button',{name:'Run stock report'}).click();const proof=desk.getByRole('region',{name:'Reconciled native stock evidence'});await expect(proof.getByText('1 verified native sales · 0 verified native returns')).toBeVisible();
 const saved=page.waitForEvent('download');await proof.getByRole('button',{name:'Download exact reconciled stock report'}).click();expect((await saved).suggestedFilename()).toMatch(/^verified-stock-.*\.csv$/);
 await page.route('**/industry-operations/stock-report.csv?*',r=>r.fulfill({status:409,json:{error:'changed'}}),{times:1});await proof.getByRole('button',{name:'Download exact reconciled stock report'}).click();await expect(desk.getByRole('alert')).toContainText('original stock report changed');await expect(proof).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
