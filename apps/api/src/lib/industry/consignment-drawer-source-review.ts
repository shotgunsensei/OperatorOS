import {consignmentCheckoutPricing} from "@operatoros/sdk/consignment-checkout-pricing";
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,inArray,isNull,or,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../tenant-auth.js';
import {readCashDropSet,cashDropFacts,matchesCashDropSeal,type CashDropSet} from './consignment-native-cash-drop.js';
import {computeConsignmentBlindClose,readEmptyDrawerVoid} from './consignment-cash-shift.js';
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
  const {shiftId,shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount,receiptDigest}=close.data,drop=cashDropFacts(close.data);
  if(!drop||!id(shiftId)||!id(close.createdByUserId)||!day(shiftOn)||!day(closedOn)||closedOn<shiftOn||
    typeof receiptDigest!=='string'||!/^[a-f0-9]{64}$/.test(receiptDigest)||
    typeof receiptCount!=='number'||!Number.isSafeInteger(receiptCount)||receiptCount<0||receiptCount>max||
    typeof openingCents!=='number'||!Number.isSafeInteger(openingCents)||openingCents<0||openingCents>99_999_999||
    typeof recordedCashCents!=='number'||!Number.isSafeInteger(recordedCashCents)||recordedCashCents<0||
    recordedCashCents>4_499_999_955_000||!Number.isSafeInteger(expectedCents)||expectedCents!==openingCents+recordedCashCents-drop.cashDropCents||expectedCents<0||
    typeof countedCents!=='number'||!Number.isSafeInteger(countedCents)||countedCents<0||countedCents>4_500_099_954_999||
    varianceCents!==countedCents-expectedCents)return null;
  return {shiftId,shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount,receiptDigest,...drop};
}
type ResultStatus='verified'|'archive_unavailable'|'shift_unavailable'|'sources_missing'|'source_mismatch'|'source_limit';
const legacyDrops:CashDropSet={count:0,cashDropCents:0,dropDigest:'',pending:0,rows:[]};
export function verifyConsignmentDrawerSources(close:Drawer,shift:Source|undefined,sources:Source[],drops:CashDropSet|null=legacyDrops){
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
  const totals=computeConsignmentBlindClose(archive.openingCents,sources.map(row=>row.data.recordedTenderCents),archive.countedCents,archive.cashDropCents);
  if(!totals||Object.entries(totals).some(([k,v])=>close.data[k]!==v))return fail('source_mismatch');
  const ordered=[...sources].sort((a,b)=>a.id.localeCompare(b.id));
  const actual=createHash('sha256').update(JSON.stringify(ordered.map(r=>[r.id,r.data.recordedTenderCents]))).digest('hex');
  if(!matchesCashDropSeal(close.data,actual,drops))return fail('source_mismatch');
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
export function readConsignmentDrawerJournal(close:JournalClose,shift:VersionedSource|undefined,sources:VersionedSource[],drops:CashDropSet|null=legacyDrops){
  const archive=archiveShape(close);
  if(!archive||!id(close.id)||!isVersion(close.version)||!shift||!isVersion(shift.version)
    ||verifyConsignmentDrawerSources(close,shift,sources,drops).status!=='verified')return null;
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
  const totals={saleBasisCents,externalTaxCents,cashTenderCents,itemCount,receiptCount,openingCents,expectedCents,countedCents,varianceCents,...(archive.cashDropCount?{cashDropCount:archive.cashDropCount,cashDropCents:archive.cashDropCents}:{})};
  const journalDigest=createHash('sha256').update(JSON.stringify(['consignment-sealed-cash-journal-v1',close.id,close.version,
    receiptDigest,shift.id,shift.version,shiftOn,closedOn,totals,rows])).digest('hex');
  const preview={closeId:close.id,closeVersion:close.version,shiftOn,closedOn,receiptDigest,journalDigest,totals,exclusions};
  return {preview,rows:rows.map(({linePin:_,...row})=>row),...(archive.cashDropCount?{dropRows:drops!.rows.filter(v=>v.status==='received').map(v=>({id:v.id,amountCents:v.command.amountCents}))}:{})};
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
  const table=[head,['drawer_summary',...pin,'','',t.itemCount,t.saleBasisCents,t.externalTaxCents,t.cashTenderCents,
    t.openingCents,t.expectedCents,t.countedCents,t.varianceCents,...gaps],
    ...journal.rows.map(r=>['cash_receipt',...pin,r.receiptId,r.receiptVersion,r.itemCount,r.saleBasisCents,r.externalTaxCents,r.cashTenderCents,
      '','','','',...gaps])];
  if(journal.dropRows?.length){table[0].push('cash_drop_count','cash_drop_cents','cash_drop_id');table[1].push(t.cashDropCount!,t.cashDropCents!,'');for(const row of table.slice(2))row.push('','','');for(const d of journal.dropRows)table.push(['cash_drop',...pin,'','','','','','','','','','',...gaps,1,d.amountCents,d.id]);}
  return table.map(row=>row.join(',')).join('\r\n')+'\r\n';
}

const lane=(tenantId:string)=>[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
const position=(v:unknown)=>typeof v==='string'&&/^(?:0|[1-9][0-9]{0,4})$/.test(v)&&Number(v)%pageSize===0?Number(v):null;
const projection=(close:{id:string;version:number;createdByUserId:string;data:Data})=>{
  const a=archiveShape(close);
  if(!a)return {id:close.id,version:close.version,archive:null};
  const {shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount}=a;
  return {id:close.id,version:close.version,archive:{shiftOn,closedOn,openingCents,recordedCashCents,expectedCents,countedCents,varianceCents,receiptCount,...(a.cashDropCount?{cashDropCount:a.cashDropCount,cashDropCents:a.cashDropCents}:{})}};
};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export function registerConsignmentDrawerSourceReview(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean,lock?: (tx:Tx,t:string)=>Promise<void>){
  const opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]};
  const path='/v1/modules/consignment/industry-operations/drawer-source-review';
  registerDailyDrawerReview(app,hasManagerAccess);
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
      const drops=await readCashDropSet(tx,tenant(request),shape.shiftId,close.createdByUserId,shape.shiftOn);
      const verified=readConsignmentDrawerJournal(close,shift,receipts,drops);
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
  const handoffKind='sealed_cash_handoff_v1',handoffLane='consignment-drawer-handoff-private';
  const handoffEnabled=()=>!!lock&&process.env.OPERATOROS_CONSIGNMENT_DRAWER_HANDOFF==='1';
  const handoffScope=(t:string)=>[eq(items.tenantId,t),eq(items.moduleSlug,handoffLane),eq(items.itemType,handoffKind),isNull(items.deletedAt)];
  async function handoffSource(tx:Tx,t:string,closeId:string){
    const scope=lane(t),[close]=await tx.select().from(items).where(and(...scope,eq(items.itemType,closeType),eq(items.id,closeId),eq(items.status,'closed'))).limit(1);
    const shape=close&&archiveShape(close);if(!close||!shape)return null;
    const [shift]=await tx.select().from(items).where(and(...scope,eq(items.itemType,shiftType),eq(items.id,shape.shiftId))).limit(1),receipts=await tx.select().from(items).where(and(...scope,eq(items.itemType,receiptType),sql`${items.data}->>'drawerShiftId'=${shape.shiftId}`)).limit(max+1);
    const drops=await readCashDropSet(tx,t,shape.shiftId,close.createdByUserId,shape.shiftOn);
    const journal=readConsignmentDrawerJournal(close,shift,receipts,drops);return journal?{close,shape,proof:journal.preview}:null;
  }
  async function readHandoff(tx:Tx,t:string,closeId:string){
    const rows=await tx.select().from(items).where(and(...handoffScope(t),sql`${items.data}->>'closeId'=${closeId}`)).limit(2);
    if(rows.length>1)throw Error('HANDOFF');if(!rows.length)return null;
    const row=rows[0],d=row.data;
    if(row.version!==1||row.status!=='recorded'||d.closeId!==closeId||!id(d.commandId)||!id(d.bagReference)||!id(d.evidenceReference)||!day(d.receivedOn)||!id(row.createdByUserId)||!isVersion(d.closeVersion)||!isDigest(d.receiptDigest)||!isDigest(d.journalDigest)||!cents(d.countedCents))throw Error('HANDOFF');
    const digest=createHash('sha256').update(JSON.stringify([t,row.createdByUserId,closeId,d.closeVersion,d.receiptDigest,d.journalDigest,d.commandId,d.bagReference,d.evidenceReference,d.receivedOn,d.countedCents])).digest('hex');
    const evidence=await tx.select({metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,t),eq(activityFeed.entityType,handoffKind),eq(activityFeed.entityId,row.id),eq(activityFeed.userId,row.createdByUserId),eq(activityFeed.action,'consignment_drawer_handoff_received'))).limit(2);
    if(d.digest!==digest||evidence.length!==1||evidence[0].metadata?.digest!==digest)throw Error('HANDOFF');
    return {id:row.id,version:row.version,receiverId:row.createdByUserId,closeId,closeVersion:d.closeVersion,receiptDigest:d.receiptDigest,journalDigest:d.journalDigest,commandId:d.commandId,bagReference:d.bagReference,evidenceReference:d.evidenceReference,receivedOn:d.receivedOn,countedCents:d.countedCents,digest};
  }
  app.get(path+'/:id/handoff',opts,async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');if(!hasManagerAccess(request))return reply.code(403).send({error:'Manager access required.'});
    const t=tenant(request),{id:closeId}=request.params as {id:string},u=(request as unknown as {user:{id:string}}).user.id;if(!id(closeId))return reply.code(404).send({error:'Exact closed drawer unavailable.'});
    try{const result=await db.transaction(async tx=>{const s=await handoffSource(tx,t,closeId);if(!s)return null;const recorded=await readHandoff(tx,t,closeId);if(recorded&&(recorded.closeVersion!==s.proof.closeVersion||recorded.receiptDigest!==s.proof.receiptDigest||recorded.journalDigest!==s.proof.journalDigest||recorded.countedCents!==s.shape.countedCents||recorded.receiverId===s.close.createdByUserId))throw Error('HANDOFF');return {closeId,closeVersion:s.proof.closeVersion,receiptDigest:s.proof.receiptDigest,journalDigest:s.proof.journalDigest,countedCents:s.shape.countedCents,closedOn:s.shape.closedOn,writeEnabled:handoffEnabled()&&u!==s.close.createdByUserId&&!recorded,recorded};},{isolationLevel:'repeatable read',accessMode:'read only'});return result??reply.code(404).send({error:'Exact sealed cash journal unavailable.'});}catch{return reply.code(409).send({error:'Retained handoff evidence is inconsistent; no replacement is allowed.'});}
  });
  app.post(path+'/:id/handoff',{preHandler:[...opts.preHandler,requireTenantModuleWriteAccess],bodyLimit:1200},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');if(!hasManagerAccess(request)||!lock)return reply.code(403).send({error:'Independent manager access required.'});const t=tenant(request),u=(request as unknown as {user:{id:string}}).user.id,{id:closeId}=request.params as {id:string};
    const b=request.body as Record<string,unknown>,keys=['closeVersion','receiptDigest','journalDigest','commandId','bagReference','evidenceReference','receivedOn','countedCents','reviewed'];if(!id(closeId)||!b||Object.keys(b).length!==keys.length||!keys.every(k=>Object.hasOwn(b,k))||!isVersion(b.closeVersion)||!isDigest(b.receiptDigest)||!isDigest(b.journalDigest)||!id(b.commandId)||!id(b.bagReference)||!id(b.evidenceReference)||!day(b.receivedOn)||b.receivedOn>new Date().toISOString().slice(0,10)||!cents(b.countedCents)||b.reviewed!==true)return reply.code(400).send({error:'Confirm exact sealed drawer, actual received count and opaque custody references.'});
    const d={closeId,closeVersion:b.closeVersion,receiptDigest:b.receiptDigest,journalDigest:b.journalDigest,commandId:b.commandId,bagReference:b.bagReference,evidenceReference:b.evidenceReference,receivedOn:b.receivedOn,countedCents:b.countedCents};
    try{const result=await db.transaction(async tx=>{await lock(tx,t);const s=await handoffSource(tx,t,closeId);if(!s||s.close.createdByUserId===u||s.proof.closeVersion!==b.closeVersion||s.proof.receiptDigest!==b.receiptDigest||s.proof.journalDigest!==b.journalDigest||s.shape.countedCents!==b.countedCents||String(b.receivedOn)<s.shape.closedOn)throw Error('HANDOFF');
      const digest=createHash('sha256').update(JSON.stringify([t,u,closeId,d.closeVersion,d.receiptDigest,d.journalDigest,d.commandId,d.bagReference,d.evidenceReference,d.receivedOn,d.countedCents])).digest('hex');
      const prior=await readHandoff(tx,t,closeId);if(prior){if(prior.receiverId!==u||prior.digest!==digest)throw Error('HANDOFF');return {receipt:prior,replay:true};}if(!handoffEnabled())throw Error('HANDOFF');
      const duplicate=await tx.select({id:items.id}).from(items).where(and(...handoffScope(t),or(sql`${items.data}->>'commandId'=${d.commandId}`,sql`${items.data}->>'bagReference'=${d.bagReference}`,sql`${items.data}->>'evidenceReference'=${d.evidenceReference}`))).limit(1);if(duplicate.length)throw Error('HANDOFF');
      const [row]=await tx.insert(items).values({tenantId:t,moduleSlug:handoffLane,itemType:handoffKind,status:'recorded',createdByUserId:u,title:'Sealed cash received by independent manager',data:{...d,digest}}).returning();
      await tx.insert(activityFeed).values({tenantId:t,userId:u,entityType:handoffKind,entityId:row.id,action:'consignment_drawer_handoff_received',metadata:{moduleSlug:slug,digest}});
      const receipt=await readHandoff(tx,t,closeId);if(!receipt)throw Error('HANDOFF');return {receipt,replay:false};
    });return reply.code(result.replay?200:201).send(result.receipt);}catch{return reply.code(409).send({error:'Exact independent receipt refused. If physical cash differs, use the existing discrepancy and independent recount; no money or cash totals changed.'});}
  });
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
      const drops=shape?await readCashDropSet(tx,tenant(request),shape.shiftId,close.createdByUserId,shape.shiftOn):null;
      const proof=verifyConsignmentDrawerSources(close,shift,receipts,drops);
      const selected=projection(close);
      const exactArchive={...selected,archive:selected.archive&&shape?{...selected.archive,receiptDigest:shape.receiptDigest}:null};
      return {ok:true as const,archive:exactArchive,proof:{...proof,lines:proof.lines.slice(offset,offset+pageSize),
        nextOffset:proof.lines.length>offset+pageSize?offset+pageSize:null}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return {archive:result.archive,proof:result.proof};
  });
}

/** Daily manager handoff sums only independently verified native cash journals. No cash is moved or reconciled to bank. */
type DayRow=VersionedSource;
export function dailyDrawerEvidence(tenantId:string,date:string,shifts:DayRow[],closes:DayRow[],sources:DayRow[],dropSets?:Map<string,CashDropSet|null>){
 const rows=[];let complete=shifts.length>0;const seen=new Set<string>();
 for(const shift of [...shifts].sort((a,b)=>a.id.localeCompare(b.id))){
  const related=closes.filter(c=>c.data.shiftId===shift.id),linked=sources.filter(r=>r.data.drawerShiftId===shift.id);
  if(!id(shift.id)||!isVersion(shift.version)||!id(shift.createdByUserId)||shift.data.shiftOn!==date){complete=false;continue;}
  if(shift.status==='voided'&&related.length===0&&linked.length===0&&(!dropSets||dropSets.get(shift.id)?.rows.length===0)){const voided=readEmptyDrawerVoid(shift);if(voided){rows.push({shiftId:shift.id,shiftVersion:shift.version,state:'voided' as const,close:null,voided:{reference:voided.reference,voidedOn:voided.voidedOn}});continue;}}
  if(shift.status==='open'&&related.length===0){complete=false;rows.push({shiftId:shift.id,shiftVersion:shift.version,state:'open' as const,close:null});continue;}
  if(shift.status!=='closed'||related.length!==1||related[0].status!=='closed'||related[0].version!==1){complete=false;rows.push({shiftId:shift.id,shiftVersion:shift.version,state:'unverified' as const,close:null});continue;}
  const close=related[0];seen.add(close.id);const journal=readConsignmentDrawerJournal(close,shift,linked,dropSets?dropSets.get(shift.id)??null:legacyDrops);
  if(!journal){complete=false;rows.push({shiftId:shift.id,shiftVersion:shift.version,state:'unverified' as const,close:null});continue;}
  rows.push({shiftId:shift.id,shiftVersion:shift.version,state:'verified' as const,close:journal.preview});
 }
 const orphanCount=closes.filter(c=>!shifts.some(s=>s.id===c.data.shiftId)).length+sources.filter(r=>!shifts.some(s=>s.id===r.data.drawerShiftId)).length;
 if(orphanCount||seen.size!==closes.length||rows.length!==shifts.length||new Set(shifts.map(s=>s.id)).size!==shifts.length||new Set(sources.map(r=>r.id)).size!==sources.length)complete=false;
 const totals={drawerCount:rows.filter(r=>r.state==='verified').length,receiptCount:0,itemCount:0,saleBasisCents:0,externalTaxCents:0,cashTenderCents:0,shortageCents:0,overageCents:0};
 for(const r of rows){if(!r.close)continue;const t=r.close.totals;totals.receiptCount+=t.receiptCount;totals.itemCount+=t.itemCount;totals.saleBasisCents+=t.saleBasisCents;totals.externalTaxCents+=t.externalTaxCents;totals.cashTenderCents+=t.cashTenderCents;totals.shortageCents+=Math.max(0,-t.varianceCents);totals.overageCents+=Math.max(0,t.varianceCents);}
 if(!Object.values(totals).every(Number.isSafeInteger)||totals.saleBasisCents+totals.externalTaxCents!==totals.cashTenderCents)complete=false;
 const digest=complete?createHash('sha256').update(JSON.stringify(['consignment-daily-drawer-v1',tenantId,date,rows,totals])).digest('hex'):null;
 return {date,complete,digest,rows,orphanCount,totals:complete?totals:null};
}
function registerDailyDrawerReview(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const path='/v1/modules/consignment/industry-operations/drawer-day-review',opts={preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]};
 async function run(request:FastifyRequest,reply:FastifyReply,download:boolean){
  reply.header('Cache-Control','private, no-store');if(!manager(request))return reply.code(403).send({error:'Daily drawer review requires manager access.'});
  const q=(request.query??{}) as Record<string,unknown>;
  if(!day(q.date)||Object.keys(q).length!==(download?2:1)||(download&&!isDigest(q.digest)))return reply.code(400).send({error:'Choose an exact UTC shift date and reviewed digest.'});
  const date=q.date,tenantId=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext.tenantId;
  const result=await db.transaction(async tx=>{
   const scope=lane(tenantId),shifts=await tx.select().from(items).where(and(...scope,eq(items.itemType,shiftType),sql`${items.data}->>'shiftOn'=${date}`)).limit(51);
   if(shifts.length>50)return null;
   const ids=shifts.map(s=>s.id);
   const closes=await tx.select().from(items).where(and(...scope,eq(items.itemType,closeType),or(sql`${items.data}->>'shiftOn'=${date}`,ids.length?inArray(sql<string>`${items.data}->>'shiftId'`,ids):undefined))).limit(101);
   const receipts=await tx.select().from(items).where(and(...scope,eq(items.itemType,receiptType),or(and(sql`${items.data}->>'recordedOn'=${date}`,sql`${items.data}->>'drawerShiftId' is not null`),ids.length?inArray(sql<string>`${items.data}->>'drawerShiftId'`,ids):undefined))).limit(max+1);
   const dropRows=await tx.select({id:items.id,data:items.data}).from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,'consignment-cash-drop-private'),eq(items.itemType,'cash_drop_custody_v1'),isNull(items.deletedAt),sql`${items.data}->>'shiftOn'=${date}`)).limit(5001);
   if(closes.length>100||receipts.length>max||dropRows.length>5000||dropRows.some(r=>!ids.includes(String(r.data.shiftId))))return null;const dropSets=new Map<string,CashDropSet|null>();for(const shift of shifts)dropSets.set(shift.id,await readCashDropSet(tx,tenantId,shift.id,shift.createdByUserId,date));
   return dailyDrawerEvidence(tenantId,date,shifts,closes,receipts,dropSets);
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  if(!result)return reply.code(409).send({error:'Daily retained evidence exceeds the review bound. No incomplete totals are shown.'});
  if(!download)return result;
  if(!result.complete||!result.digest||result.digest!==q.digest||!result.totals)return reply.code(409).send({error:'Daily drawer proof changed or remains incomplete. No CSV was prepared.'});
  // No names, private notes, card references, or external settlement claims. Opening float and counts are per drawer only.
  const headers=['row_type','shift_date_utc','day_digest','shift_id','close_id','journal_digest','receipt_count','item_count','sale_basis_cents','external_tax_cents','cash_tender_cents','opening_float_cents','expected_cents','counted_cents','variance_cents','shortage_cents','overage_cents'];
  const t=result.totals,rows=[headers,['day_summary',date,result.digest,'','','',t.receiptCount,t.itemCount,t.saleBasisCents,t.externalTaxCents,t.cashTenderCents,'','','','',t.shortageCents,t.overageCents],...result.rows.map(r=>{if(r.state==='voided')return ['voided_empty_opening',date,result.digest,r.shiftId,'','','','','','','','','','','','',''];const c=r.close!,v=c.totals;return ['sealed_drawer',date,result.digest,r.shiftId,c.closeId,c.journalDigest,v.receiptCount,v.itemCount,v.saleBasisCents,v.externalTaxCents,v.cashTenderCents,v.openingCents,v.expectedCents,v.countedCents,v.varianceCents,Math.max(0,-v.varianceCents),Math.max(0,v.varianceCents)];})];
  if(result.rows.some(r=>r.close?.totals.cashDropCount)){rows[0].push('cash_drop_count','cash_drop_cents');rows[1].push(result.rows.reduce((n,r)=>n+(r.close?.totals.cashDropCount??0),0),result.rows.reduce((n,r)=>n+(r.close?.totals.cashDropCents??0),0));result.rows.forEach((r,i)=>rows[i+2].push(r.close?.totals.cashDropCount??'',r.close?.totals.cashDropCents??''));}
  reply.header('X-Consignment-Day-Digest',result.digest);reply.header('Content-Disposition',`attachment; filename="consignment-drawer-day-${date}.csv"`);return reply.type('text/csv; charset=utf-8').send(rows.map(r=>r.join(',')).join('\r\n')+'\r\n');
 }
 app.get(path,opts,(request,reply)=>run(request,reply,false));app.get(path+'.csv',opts,(request,reply)=>run(request,reply,true));
}
