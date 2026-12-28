import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentAllocation,readConsignmentCheckoutLines} from './consignment.js';
import {readStockSourceProof} from './consignment-stock-source-proof.js';
import {originalUntaxedReturnLine} from './consignment-checkout-line-return.js';

type Row=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='consignment',saleType='industry_v1:recorded_cart',returnType='industry_v1:checkout_line_return',stockType='industry_v1:stock_item',reviewType='industry_v1:return_medium_review',cap=500;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const money=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=899_999_991;
const date=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const sourcePin=(row:Row)=>createHash('sha256').update(JSON.stringify([row.id,row.version,row.status,row.createdByUserId,row.data])).digest('hex');
const lane=(tenant:string)=>[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
function sale(row:Row){
  const d=row.data;
  if(!id(row.id)||row.itemType!==saleType||row.status!=='recorded'||row.version!==1||!date(d.recordedOn)||!money(d.proceedsCents)||!money(d.externalTaxCents)||!money(d.recordedTenderCents)||
    d.proceedsCents<1||d.proceedsCents+d.externalTaxCents!==d.recordedTenderCents||!['cash','external_card'].includes(String(d.tenderMethod))||
    (Object.hasOwn(d,'drawerShiftId')&&(!id(d.drawerShiftId)||d.tenderMethod!=='cash'))||typeof d.receiptLines!=='string'||d.receiptLines.length>6000)return null;
  try{
    const refs=readConsignmentCheckoutLines(d.itemRefs),lines=JSON.parse(d.receiptLines);
    const pricing=consignmentCheckoutPricing(refs,d.pricingReview);
    if(pricing.taxCents!==undefined&&pricing.taxCents!==d.externalTaxCents)return null;
    if(!Array.isArray(lines)||lines.length!==refs.length||refs.length!==d.itemCount||new Set(lines.map(l=>l.id)).size!==refs.length||
      lines.some(l=>!pricing.netLines.some(r=>r.id===l.id&&r.proceedsCents===l.proceedsCents&&(!pricing.review||(r.askingCents===l.askingCents&&r.discountCents===l.discountCents))))||pricing.proceedsCents!==d.proceedsCents)return null;
    return {sourceId:row.id,on:d.recordedOn,method:d.tenderMethod==='cash'?(id(d.drawerShiftId)?'drawer_linked_cash':'unlinked_cash'):'external_card',
      saleBasisCents:d.proceedsCents,externalTaxCents:d.externalTaxCents,tenderCents:d.recordedTenderCents,refs,pin:sourcePin(row)};
  }catch{return null;}
}
function refund(row:Row,original:Row|undefined,stock:Row|undefined,reviews:Row[]){
  const d=row.data,s=stock?.data;
  if(!id(row.id)||!original||!stock||!s||!sale(original)||row.version!==1||row.status!=='recorded'||!date(d.returnDate)||
    stock.status!=='sale_returned'||stock.id!==d.stockId||original.id!==d.checkoutId||s.returnReceiptId!==row.id||s.checkoutReceiptId!==original.id||
    s.saleDate!==original.data.recordedOn||String(d.returnDate)<String(s.saleDate)||s.returnDate!==d.returnDate||s.refundReceiptReference!==d.refundReference||
    s.saleReceiptReference!==d.originalReference||s.checkoutTenderRef!==d.originalReference||s.returnDisposition!==d.disposition||
    !['quarantine','returned_to_consignor'].includes(String(d.disposition))||!Number.isSafeInteger(d.expectedVersion)||stock.version!==Number(d.expectedVersion)+1||
    !money(d.refundedItemCents)||!money(d.consignorShareReversalCents)||!money(d.shopShareReversalCents)||s.refundedItemCents!==d.refundedItemCents||s.saleCents!==d.refundedItemCents||
    s.returnConsignorCents!==d.consignorShareReversalCents||s.returnShopCents!==d.shopShareReversalCents)return null;
  const line=originalUntaxedReturnLine(original.data,d);
  if(!line||line.sku!==s.sku||line.sku!==d.sku||line.cents!==d.refundedItemCents||line.basketSize!==d.basketSize||!Number.isSafeInteger(s.consignorShareBps)||Number(s.consignorShareBps)<0||Number(s.consignorShareBps)>10000)return null;
  const split=consignmentAllocation(line.cents,Number(s.consignorShareBps));
  if(split.consignorCents!==d.consignorShareReversalCents||split.shopCents!==d.shopShareReversalCents)return null;
  let medium='unknown';
  const sorted=[...reviews].sort((a,b)=>Number(a.data.priorReviewId!==null)-Number(b.data.priorReviewId!==null));
  if(sorted.length>2)return null;
  for(let i=0;i<sorted.length;i++){
    const r=sorted[i],v=r.data;
    if(r.status!=='recorded'||r.version!==1||r.createdByUserId===row.createdByUserId||v.returnId!==row.id||v.returnVersion!==row.version||
      v.checkoutId!==original.id||v.stockId!==stock.id||v.cents!==line.cents||v.refundReference!==d.refundReference||v.originalReturnOn!==d.returnDate||
      v.fundsMoved!==false||v.creditIssued!==false||!date(v.recordedOn)||v.recordedOn<String(d.returnDate)||v.priorReviewId!==(i?sorted[0].id:null)||
      !['unresolved','external_cash','external_card','documented_external_store_credit'].includes(String(v.medium))||
      (i===1&&(sorted[0].data.medium!=='unresolved'||v.medium==='unresolved')))return null;
    medium=v.medium==='unresolved'?'unknown':String(v.medium);
  }
  return {sourceId:row.id,originalId:original.id,on:d.returnDate,medium,refundCents:line.cents,consignorReversalCents:split.consignorCents,shopReversalCents:split.shopCents,
    proof:[sourcePin(row),sourcePin(stock),sourcePin(original),sorted.map(sourcePin)]};
}
async function read(tx:Tx,tenant:string,from:string,through:string){
  const scope=lane(tenant),within=(key:string)=>sql`${items.data}->>${key} >= ${from} AND ${items.data}->>${key} <= ${through}`;
  const sales=await tx.select().from(items).where(and(...scope,eq(items.itemType,saleType),within('recordedOn'))).orderBy(items.id).limit(cap+1);
  const returns=await tx.select().from(items).where(and(...scope,eq(items.itemType,returnType),within('returnDate'))).orderBy(items.id).limit(cap+1);
  if(sales.length+returns.length>cap)return null;
  if(returns.some(r=>!id(r.data.stockId)||!id(r.data.checkoutId))||new Set(returns.map(r=>r.data.stockId)).size!==returns.length)return null;
  const stock=returns.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),inArray(items.id,returns.map(r=>String(r.data.stockId))))):[];
  const originals=returns.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,saleType),inArray(items.id,returns.map(r=>String(r.data.checkoutId))))):[];
  const reviews=returns.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,reviewType),inArray(sql<string>`${items.data}->>'returnId'`,returns.map(r=>r.id)))).limit(cap*2+1):[];
  if(reviews.length>cap*2)return null;
  const saleRows=sales.map(sale),returnRows=returns.map(r=>refund(r,originals.find(x=>x.id===r.data.checkoutId),stock.find(x=>x.id===r.data.stockId),reviews.filter(x=>x.data.returnId===r.id)));
  if(saleRows.some(r=>!r)||returnRows.some(r=>!r))return null;
  const ss=saleRows.filter(r=>r!==null),rr=returnRows.filter(r=>r!==null);
  const sum=(nums:number[])=>nums.reduce((a,b)=>a+b,0);
  const totals={sales:ss.length,returns:rr.length,saleBasisCents:sum(ss.map(r=>r.saleBasisCents)),externalTaxCents:sum(ss.map(r=>r.externalTaxCents)),
    drawerLinkedCashCents:sum(ss.filter(r=>r.method==='drawer_linked_cash').map(r=>r.tenderCents)),unlinkedCashCents:sum(ss.filter(r=>r.method==='unlinked_cash').map(r=>r.tenderCents)),
    externalCardCents:sum(ss.filter(r=>r.method==='external_card').map(r=>r.tenderCents)),refundCents:sum(rr.map(r=>r.refundCents)),
    refundCashCents:sum(rr.filter(r=>r.medium==='external_cash').map(r=>r.refundCents)),refundCardCents:sum(rr.filter(r=>r.medium==='external_card').map(r=>r.refundCents)),
    refundCreditCents:sum(rr.filter(r=>r.medium==='documented_external_store_credit').map(r=>r.refundCents)),refundUnknownCents:sum(rr.filter(r=>r.medium==='unknown').map(r=>r.refundCents)),
    consignorReversalCents:sum(rr.map(r=>r.consignorReversalCents)),shopReversalCents:sum(rr.map(r=>r.shopReversalCents))};
  const digest=createHash('sha256').update(JSON.stringify(['consignment-native-journal-v1',tenant,from,through,ss,rr,totals])).digest('hex');
  return {preview:{from,through,digest,totals},sales:ss.map(({refs:_,pin:__,...r})=>r),returns:rr.map(({proof:_,...r})=>r)};
}
type LedgerLine={kind:'sale'|'outside_return';sourceId:string;originalId:string;stockId:string;consignorId:string;on:string;method:string;listedCents:number;discountCents:number;netCents:number;consignorCents:number;shopCents:number;shareBps:number};
async function readTenderLedger(tx:Tx,tenant:string,from:string,through:string){
 const journal=await read(tx,tenant,from,through);if(!journal)return null;
 const scope=lane(tenant),receiptIds=journal.sales.map(s=>s.sourceId),returnIds=journal.returns.map(r=>r.sourceId);
 const receipts=receiptIds.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,saleType),inArray(items.id,receiptIds))):[];
 const returns=returnIds.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,returnType),inArray(items.id,returnIds))):[];
 if(receipts.length!==receiptIds.length||returns.length!==returnIds.length)return null;
 const saleInputs=receipts.map(r=>({record:r,value:sale(r)}));if(saleInputs.some(r=>!r.value))return null;
 const saleIds=saleInputs.flatMap(r=>r.value!.refs.map(l=>l.id)),returnStockIds=returns.map(r=>r.data.stockId).filter(id);
 if(returnStockIds.length!==returns.length||new Set(saleIds).size!==saleIds.length)return null;
 const stockIds=[...new Set([...saleIds,...returnStockIds])],stock=stockIds.length?await tx.select().from(items).where(and(...scope,eq(items.itemType,stockType),inArray(items.id,stockIds))):[];
 if(stock.length!==stockIds.length)return null;
 const proofs=await readStockSourceProof(tx,tenant,stock);
 if(stock.some(r=>!['native_sale','native_return'].includes(proofs.get(r.id)?.state??'')||!id(r.data.consignorId)||!Number.isSafeInteger(r.data.consignorShareBps)||Number(r.data.consignorShareBps)<0||Number(r.data.consignorShareBps)>10000))return null;
 const lines:LedgerLine[]=[],pins=stock.map(r=>[sourcePin(r),proofs.get(r.id)?.sourcePins]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
 for(const {record,value} of saleInputs){
  const v=value!,pricing=consignmentCheckoutPricing(v.refs,record.data.pricingReview);
  for(const item of pricing.netLines){
   const s=stock.find(r=>r.id===item.id)!;
   if(s.data.checkoutReceiptId!==record.id||s.data.saleCents!==item.proceedsCents)return null;
   const shareBps=Number(s.data.consignorShareBps),split=consignmentAllocation(item.proceedsCents,shareBps);
   lines.push({kind:'sale',sourceId:record.id,originalId:'',stockId:s.id,consignorId:String(s.data.consignorId),on:v.on,method:v.method,listedCents:item.askingCents,discountCents:item.discountCents,netCents:item.proceedsCents,consignorCents:split.consignorCents,shopCents:split.shopCents,shareBps});
  }
 }
 for(const r of returns){
  const s=stock.find(x=>x.id===r.data.stockId),j=journal.returns.find(x=>x.sourceId===r.id);
  if(!s||!j||s.data.returnReceiptId!==r.id)return null;
  lines.push({kind:'outside_return',sourceId:r.id,originalId:j.originalId,stockId:s.id,consignorId:String(s.data.consignorId),on:j.on,method:j.medium,
    listedCents:0,discountCents:0,netCents:j.refundCents,consignorCents:j.consignorReversalCents,shopCents:j.shopReversalCents,shareBps:Number(s.data.consignorShareBps)});
 }
 lines.sort((a,b)=>a.sourceId.localeCompare(b.sourceId)||a.stockId.localeCompare(b.stockId));
 const sold=lines.filter(l=>l.kind==='sale'),reversed=lines.filter(l=>l.kind==='outside_return'),sum=(rows:LedgerLine[],k:'listedCents'|'discountCents'|'netCents'|'consignorCents'|'shopCents')=>rows.reduce((n,r)=>n+r[k],0);
 const totals={...journal.preview.totals,listedCents:sum(sold,'listedCents'),discountCents:sum(sold,'discountCents'),consignorSalesCents:sum(sold,'consignorCents'),shopSalesCents:sum(sold,'shopCents'),
   netConsignorMovementCents:sum(sold,'consignorCents')-sum(reversed,'consignorCents'),netShopMovementCents:sum(sold,'shopCents')-sum(reversed,'shopCents')};
 if(totals.listedCents-totals.discountCents!==totals.saleBasisCents||sum(sold,'netCents')!==totals.saleBasisCents||totals.consignorSalesCents+totals.shopSalesCents!==totals.saleBasisCents||
   sum(reversed,'netCents')!==totals.refundCents||sum(reversed,'consignorCents')!==totals.consignorReversalCents||sum(reversed,'shopCents')!==totals.shopReversalCents)return null;
 const consignors=[...new Set(lines.map(l=>l.consignorId))].sort().map(consignorId=>{
  const s=sold.filter(l=>l.consignorId===consignorId),r=reversed.filter(l=>l.consignorId===consignorId);
  return {consignorId,saleCents:sum(s,'netCents'),refundCents:sum(r,'netCents'),shareSalesCents:sum(s,'consignorCents'),shareReversalCents:sum(r,'consignorCents'),netShareMovementCents:sum(s,'consignorCents')-sum(r,'consignorCents')};
 });
 const digest=createHash('sha256').update(JSON.stringify(['consignment-native-tender-ledger-v1',tenant,from,through,journal.preview.digest,pins,lines,totals,consignors])).digest('hex');
 return {preview:{from,through,digest,totals,consignors},sales:journal.sales,returns:journal.returns,lines};
}
export function registerConsignmentPeriodJournal(app:FastifyInstance,isManager:(r:unknown)=>boolean){
  const path='/v1/modules/consignment/industry-operations/period-journal',opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]};
  for(const ledger of [false,true])for(const download of [false,true])app.get(path+(ledger?'/tender-ledger':'')+(download?'.csv':''),opts,async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!isManager(request))return reply.code(403).send({error:'Native period journal requires a manager.'});
    const {from,through,digest,...extra}=(request.query??{}) as Record<string,unknown>;
    if(Object.keys(extra).length||!date(from)||!date(through)||from>through||through>new Date().toISOString().slice(0,10)||Date.parse(through)-Date.parse(from)>30*86400000||
      (download?typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest):digest!==undefined))return reply.code(400).send({error:'Select an exact UTC window of at most 31 days.'});
    const tenant=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext.tenantId;
    if(ledger){
      const report=await db.transaction(tx=>readTenderLedger(tx,tenant,from,through),{isolationLevel:'repeatable read',accessMode:'read only'});
      if(!report||(download&&report.preview.digest!==digest))return reply.code(409).send({error:'Exact native tender, stock allocation or reversal evidence is incomplete or changed. No partial ledger was exported.'});
      if(!download)return report.preview;
      const header=['kind','from_utc','through_utc','ledger_sha256','source_id','original_id','stock_id','consignor_id','recorded_on_utc','recorded_method','listed_cents','discount_cents','net_item_cents','external_tax_cents','accepted_tender_cents','outside_refund_cents','consignor_share_bps','consignor_movement_cents','shop_movement_cents'];
      const p=[from,through,report.preview.digest];
      const rows=[...report.sales.map(r=>['sale_receipt',...p,r.sourceId,'','','',r.on,r.method,'','','',r.externalTaxCents,r.tenderCents,'','','','']),
        ...report.returns.map(r=>['return_receipt',...p,r.sourceId,r.originalId,'','',r.on,r.medium,'','','','','',r.refundCents,'','','']),
        ...report.lines.map(r=>[r.kind==='sale'?'sale_allocation':'return_allocation',...p,r.sourceId,r.originalId,r.stockId,r.consignorId,r.on,r.method,r.kind==='sale'?r.listedCents:'',r.kind==='sale'?r.discountCents:'',r.kind==='sale'?r.netCents:-r.netCents,'','','',r.shareBps,r.kind==='sale'?r.consignorCents:-r.consignorCents,r.kind==='sale'?r.shopCents:-r.shopCents])];
      reply.header('X-Consignment-Ledger-Digest',report.preview.digest).header('Content-Disposition',`attachment; filename="native-consignment-tender-ledger-${from}-${through}.csv"`);
      return reply.type('text/csv; charset=utf-8').send([header,['window',...p],...rows].map(r=>r.join(',')).join('\r\n')+'\r\n');
    }
    const journal=await db.transaction(tx=>read(tx,tenant,from,through),{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!journal||(download&&journal.preview.digest!==digest))return reply.code(409).send({error:'The selected native evidence is incomplete, changed or above 500 records. No partial journal was exported.'});
    if(!download)return journal.preview;
    const header=['kind','from_utc','through_utc','journal_sha256','source_id','original_id','recorded_on_utc','recorded_method','sale_basis_cents','entered_external_tax_cents','tender_cents','outside_refund_cents','consignor_share_reversal_cents','shop_share_reversal_cents'];
    const p=[from,through,journal.preview.digest];
    const rows=[...journal.sales.map(r=>['sale',...p,r.sourceId,'',r.on,r.method,r.saleBasisCents,r.externalTaxCents,r.tenderCents,'','','']),
      ...journal.returns.map(r=>['outside_return',...p,r.sourceId,r.originalId,r.on,r.medium,'','','',r.refundCents,r.consignorReversalCents,r.shopReversalCents])];
    reply.header('X-Consignment-Journal-Digest',journal.preview.digest).header('Content-Disposition',`attachment; filename="native-consignment-${from}-${through}.csv"`);
    return reply.type('text/csv; charset=utf-8').send([header,['window',...p,'','','','','','','','','',''],...rows].map(r=>r.join(',')).join('\r\n')+'\r\n');
  });
}
