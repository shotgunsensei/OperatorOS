import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {computeConsignmentBlindClose} from './consignment-cash-shift.js';
import {readConsignmentCheckoutLines} from './consignment.js';

const slug='consignment',closeType='industry_v1:cash_shift_close',shiftType='industry_v1:cash_shift',
  receiptType='industry_v1:recorded_cart',max=5000,pageSize=20;
type Data=Record<string,unknown>;
type Drawer={createdByUserId:string;data:Data};
type Source=Drawer&{id:string;status:string};
type Line={id:string;recordedOn:string;tenderReference:string|null;cents:number};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const reference=(v:unknown):string|null=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:/-]{2,89}$/.test(v)?v:null;
function day(v:unknown):v is string{
  if(typeof v!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(v))return false;
  const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;
}
function archiveShape(close:Drawer){
  const {shiftId,shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount,receiptDigest}=close.data;
  if(!id(shiftId)||!id(close.createdByUserId)||!day(shiftOn)||!day(closedOn)||closedOn<shiftOn||
    typeof receiptDigest!=='string'||!/^[a-f0-9]{64}$/.test(receiptDigest)||
    typeof receiptCount!=='number'||!Number.isSafeInteger(receiptCount)||receiptCount<0||receiptCount>max||
    typeof openingCents!=='number'||!Number.isSafeInteger(openingCents)||openingCents<0||openingCents>99_999_999||
    typeof recordedCashCents!=='number'||!Number.isSafeInteger(recordedCashCents)||recordedCashCents<0||
    recordedCashCents>4_499_999_955_000||!Number.isSafeInteger(expectedCents)||expectedCents!==openingCents+recordedCashCents||
    typeof countedCents!=='number'||!Number.isSafeInteger(countedCents)||countedCents<0||countedCents>4_500_099_954_999||
    varianceCents!==countedCents-expectedCents)return null;
  return {shiftId,shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount,receiptDigest};
}
type ResultStatus='verified'|'archive_unavailable'|'shift_unavailable'|'sources_missing'|'source_mismatch'|'source_limit';
export function verifyConsignmentDrawerSources(close:Drawer,shift:Source|undefined,sources:Source[]){
  const archive=archiveShape(close);
  const base={receiptCount:archive?.receiptCount??null,foundCount:Math.min(sources.length,max+1),
    missingCount:archive?Math.max(0,archive.receiptCount-sources.length):null};
  const fail=(status:ResultStatus)=>({...base,status,lines:[] as Line[]});
  if(!archive)return fail('archive_unavailable');
  if(!shift||shift.id!==archive.shiftId||shift.status!=='closed'||shift.createdByUserId!==close.createdByUserId||
    shift.data.shiftOn!==archive.shiftOn||shift.data.openingCents!==archive.openingCents)return fail('shift_unavailable');
  if(sources.length>max)return fail('source_limit');
  if(sources.length<archive.receiptCount)return fail('sources_missing');
  if(sources.length!==archive.receiptCount||new Set(sources.map(s=>s.id)).size!==sources.length||sources.some(row=>
    !id(row.id)||row.status!=='recorded'||row.createdByUserId!==close.createdByUserId||row.data.drawerShiftId!==archive.shiftId||
    row.data.recordedOn!==archive.shiftOn||row.data.tenderMethod!=='cash'))return fail('source_mismatch');
  const totals=computeConsignmentBlindClose(archive.openingCents,sources.map(row=>row.data.recordedTenderCents),archive.countedCents);
  if(!totals||Object.entries(totals).some(([k,v])=>close.data[k]!==v))return fail('source_mismatch');
  const ordered=[...sources].sort((a,b)=>a.id.localeCompare(b.id));
  const actual=createHash('sha256').update(JSON.stringify(ordered.map(r=>[r.id,r.data.recordedTenderCents]))).digest('hex');
  if(actual!==archive.receiptDigest)return fail('source_mismatch');
  return {...base,status:'verified' as const,lines:ordered.map(r=>({
    id:r.id,recordedOn:archive.shiftOn,tenderReference:reference(r.data.tenderReference),cents:Number(r.data.recordedTenderCents),
  }))};
}
const isDigest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const isVersion=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=2147483647;
const cents=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
type VersionedSource=Source&{version:number};
type JournalClose=Drawer&{id:string;version:number};
const exclusions={discount:'not_captured',refund:'not_in_scope',externalCard:'not_in_scope',
  consignorLiability:'not_attributed',fees:'not_attributed',bankSettlement:'not_verified'} as const;

/** The cash count seals receipt IDs and received cents, not an accounting
 * period. Re-prove the native immutable sale snapshot independently and pin
 * the breakdown on the preview/export. Do not derive discounts or liabilities
 * from today's stock records or associate unrelated card/refund rows.
 */
export function readConsignmentDrawerJournal(close:JournalClose,shift:VersionedSource|undefined,sources:VersionedSource[]){
  const archive=archiveShape(close);
  if(!archive||!id(close.id)||!isVersion(close.version)||!shift||!isVersion(shift.version)
    ||verifyConsignmentDrawerSources(close,shift,sources).status!=='verified')return null;
  const rows=[];
  let saleBasisCents=0,externalTaxCents=0,cashTenderCents=0,itemCount=0;
  for(const source of [...sources].sort((a,b)=>a.id.localeCompare(b.id))){
    const d=source.data;
    // A native cart is written once; a rewritten or unstructured receipt
    // must not be treated as original even if its tender still matches.
    if(source.version!==1||!cents(d.proceedsCents)||d.proceedsCents===0||!cents(d.externalTaxCents)
      ||d.externalTaxCents>99_999_999||!cents(d.recordedTenderCents)
      ||d.recordedTenderCents!==d.proceedsCents+d.externalTaxCents
      ||typeof d.receiptLines!=='string'||d.receiptLines.length>6000)return null;
    try{
      const expected=readConsignmentCheckoutLines(d.itemRefs);
      const pricing=consignmentCheckoutPricing(expected,d.pricingReview);
      if(pricing.taxCents!==undefined&&pricing.taxCents!==d.externalTaxCents)return null;
      const actual=JSON.parse(d.receiptLines);
      if(!Array.isArray(actual)||actual.length!==expected.length||d.itemCount!==expected.length)return null;
      const seen=new Set<string>();let subtotal=0;
      for(const line of actual){
        if(!line||!id(line.id)||seen.has(line.id)||!cents(line.proceedsCents)
          ||!pricing.netLines.some(entry=>entry.id===line.id&&entry.proceedsCents===line.proceedsCents&&(!pricing.review||(entry.askingCents===line.askingCents&&entry.discountCents===line.discountCents))))return null;
        seen.add(line.id);subtotal+=line.proceedsCents;
      }
      if(subtotal!==d.proceedsCents)return null;
      rows.push({receiptId:source.id,receiptVersion:source.version,itemCount:expected.length,
        saleBasisCents:d.proceedsCents,externalTaxCents:d.externalTaxCents,cashTenderCents:d.recordedTenderCents,
        // Only opaque native item IDs and integer snapshots enter the digest;
        // titles, SKUs, tender references and other private fields never leave the server.
        linePin:pricing.review?pricing.netLines.map(entry=>[entry.id,expected.find(r=>r.id===entry.id)!.version,entry.askingCents,entry.discountCents]):expected.map(entry=>[entry.id,entry.version,entry.askingCents])});
      saleBasisCents+=d.proceedsCents;externalTaxCents+=d.externalTaxCents;cashTenderCents+=d.recordedTenderCents;itemCount+=expected.length;
    }catch{return null;}
  }
  if(![saleBasisCents,externalTaxCents,cashTenderCents,itemCount].every(Number.isSafeInteger)
    ||saleBasisCents+externalTaxCents!==cashTenderCents||cashTenderCents!==archive.recordedCashCents)return null;
  const {shiftOn,closedOn,openingCents,expectedCents,countedCents,varianceCents,receiptCount,receiptDigest}=archive;
  const totals={saleBasisCents,externalTaxCents,cashTenderCents,itemCount,receiptCount,openingCents,expectedCents,countedCents,varianceCents};
  const journalDigest=createHash('sha256').update(JSON.stringify(['consignment-sealed-cash-journal-v1',close.id,close.version,
    receiptDigest,shift.id,shift.version,shiftOn,closedOn,totals,rows])).digest('hex');
  const preview={closeId:close.id,closeVersion:close.version,shiftOn,closedOn,receiptDigest,journalDigest,totals,exclusions};
  return {preview,rows:rows.map(({linePin:_,...row})=>row)};
}

export function consignmentDrawerJournalCsv(journal:NonNullable<ReturnType<typeof readConsignmentDrawerJournal>>){
  const p=journal.preview,t=p.totals;
  // All emitted fields are validated digits, fixed enums, dates, UUIDs and
  // digests. No free text, contact information, or payment references.
  const head=['row_type','close_id','close_version','receipt_seal_sha256','journal_sha256','shift_date_utc','close_date_utc',
    'receipt_id','receipt_version','item_count','recorded_sale_basis_cents','recorded_external_tax_cents','recorded_cash_tender_cents',
    'opening_float_cents','expected_cash_cents','counted_cash_cents','variance_cents','discount_status','refund_status',
    'external_card_status','consignor_liability_status','fees_status','bank_settlement_status'];
  const pin=[p.closeId,p.closeVersion,p.receiptDigest,p.journalDigest,p.shiftOn,p.closedOn];
  const gaps=Object.values(p.exclusions);
  return [head,['drawer_summary',...pin,'','',t.itemCount,t.saleBasisCents,t.externalTaxCents,t.cashTenderCents,
    t.openingCents,t.expectedCents,t.countedCents,t.varianceCents,...gaps],
    ...journal.rows.map(r=>['cash_receipt',...pin,r.receiptId,r.receiptVersion,r.itemCount,r.saleBasisCents,r.externalTaxCents,r.cashTenderCents,
      '','','','',...gaps])].map(row=>row.join(',')).join('\r\n')+'\r\n';
}

const lane=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const position=(v:unknown)=>typeof v==='string'&&/^(?:0|[1-9][0-9]{0,4})$/.test(v)&&Number(v)%pageSize===0?Number(v):null;
const projection=(close:{id:string;version:number;createdByUserId:string;data:Data})=>{
  const a=archiveShape(close);
  if(!a)return {id:close.id,version:close.version,archive:null};
  const {shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount}=a;
  return {id:close.id,version:close.version,archive:{shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount}};
};
export function registerConsignmentDrawerSourceReview(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]};
  const path='/v1/modules/consignment/industry-operations/drawer-source-review';
  const tenant=(request:unknown)=>(request as {tenantContext:{tenantId:string}}).tenantContext.tenantId;
  app.get(path,opts,async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Closed drawer source review requires manager access.'});
    const query=(request.query??{}) as Record<string,unknown>,offset=position(query.offset??'0');
    if(offset===null||Object.keys(query).some(k=>k!=='offset'))return reply.code(400).send({error:'Choose a valid archive page.'});
    const rows=await db.select().from(items).where(and(...lane(tenant(request)),eq(items.itemType,closeType),eq(items.status,'closed')))
      .orderBy(desc(items.createdAt),desc(items.id)).offset(offset).limit(pageSize+1);
    return {records:rows.slice(0,pageSize).map(projection),nextOffset:rows.length>pageSize?offset+pageSize:null};
  });
  async function journal(request:FastifyRequest,reply:FastifyReply,download:boolean){
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Sealed cash journal requires manager access.'});
    const {id:closeId}=request.params as {id:string};
    const q=(request.query??{}) as Record<string,unknown>;
    const keys=download?['version','receiptDigest','journalDigest']:['version','receiptDigest'];
    if(!id(closeId))return reply.code(404).send({error:'Closed drawer unavailable.'});
    if(Object.keys(q).length!==keys.length||Object.keys(q).some(k=>!keys.includes(k))
      ||typeof q.version!=='string'||!/^[1-9][0-9]{0,9}$/.test(q.version)||Number(q.version)>2147483647
      ||!isDigest(q.receiptDigest)||(download&&!isDigest(q.journalDigest)))
      return reply.code(400).send({error:'Choose the exact verified drawer and journal digest.'});
    const scope=lane(tenant(request));
    const result=await db.transaction(async tx=>{
      const [close]=await tx.select().from(items).where(and(...scope,eq(items.itemType,closeType),eq(items.status,'closed'),eq(items.id,closeId))).limit(1);
      if(!close)return {ok:false as const,status:404,error:'Closed drawer unavailable.'};
      const shape=archiveShape(close);
      if(!shape||close.version!==Number(q.version)||shape.receiptDigest!==q.receiptDigest)
        return {ok:false as const,status:409,error:'The exact closed drawer changed. Reopen the source proof.'};
      const [shift]=await tx.select().from(items).where(and(...scope,eq(items.itemType,shiftType),eq(items.id,shape.shiftId))).limit(1);
      const receipts=await tx.select().from(items).where(and(...scope,eq(items.itemType,receiptType),
        sql`${items.data}->>'drawerShiftId' = ${shape.shiftId}`)).limit(max+1);
      const verified=readConsignmentDrawerJournal(close,shift,receipts);
      if(!verified||(download&&verified.preview.journalDigest!==q.journalDigest))
        return {ok:false as const,status:409,error:'The retained cash journal does not match this exact proof. No partial journal was exported.'};
      return {ok:true as const,journal:verified};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    if(!download)return result.journal.preview;
    reply.header('Content-Disposition',`attachment; filename="consignment-cash-journal-${closeId}.csv"`);
    reply.header('X-Consignment-Journal-Digest',result.journal.preview.journalDigest);
    return reply.type('text/csv; charset=utf-8').send(consignmentDrawerJournalCsv(result.journal));
  }
  app.get(path+'/:id/journal',opts,(request,reply)=>journal(request,reply,false));
  app.get(path+'/:id/journal.csv',opts,(request,reply)=>journal(request,reply,true));
  app.get(path+'/:id',opts,async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'Closed drawer source review requires manager access.'});
    const {id:closeId}=request.params as {id:string};
    const query=(request.query??{}) as Record<string,unknown>,offset=position(query.offset??'0');
    const v=query.version;
    if(!id(closeId))return reply.code(404).send({error:'Closed drawer unavailable.'});
    if(offset===null||Object.keys(query).some(k=>k!=='version'&&k!=='offset')||typeof v!=='string'||
      !/^[1-9][0-9]{0,9}$/.test(v)||Number(v)>2147483647)return reply.code(400).send({error:'Choose one exact archive version and receipt page.'});
    const scope=lane(tenant(request));
    const result=await db.transaction(async tx=>{
      const [close]=await tx.select().from(items).where(and(...scope,eq(items.itemType,closeType),eq(items.status,'closed'),eq(items.id,closeId))).limit(1);
      if(!close)return {ok:false as const,status:404,error:'Closed drawer unavailable.'};
      if(close.version!==Number(v))return {ok:false as const,status:409,error:'The closed drawer version changed. Reload the archive.'};
      const shape=archiveShape(close);
      const [shift]=shape?await tx.select().from(items).where(and(...scope,eq(items.itemType,shiftType),eq(items.id,shape.shiftId))).limit(1):[];
      const receipts=shape?await tx.select().from(items).where(and(...scope,eq(items.itemType,receiptType),
        sql`${items.data}->>'drawerShiftId' = ${shape.shiftId}`)).limit(max+1):[];
      const proof=verifyConsignmentDrawerSources(close,shift,receipts);
      const selected=projection(close);
      const exactArchive={...selected,archive:selected.archive&&shape?{...selected.archive,receiptDigest:shape.receiptDigest}:null};
      return {ok:true as const,archive:exactArchive,proof:{...proof,lines:proof.lines.slice(offset,offset+pageSize),
        nextOffset:proof.lines.length>offset+pageSize?offset+pageSize:null}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return {archive:result.archive,proof:result.proof};
  });
}
