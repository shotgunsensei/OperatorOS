import {consignmentCheckoutPricing} from '@operatoros/sdk/consignment-checkout-pricing';
import {readConsignmentCheckoutLines} from './consignment.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,desc,eq,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {computeConsignmentBlindClose} from './consignment-cash-shift.js';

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
// Legacy archives pin tender IDs and totals; future reviewed receipts additionally
// prove original listed prices, net lines and calculated tax before accepting them.
function reviewedSourceMatches(data:Data){
  if(data.pricingReview===undefined)return true;
  try{
    const refs=readConsignmentCheckoutLines(data.itemRefs), pricing=consignmentCheckoutPricing(refs,data.pricingReview);
    if(typeof data.receiptLines!=='string'||data.receiptLines.length>6000||pricing.taxCents!==data.externalTaxCents||pricing.proceedsCents!==data.proceedsCents||
      pricing.proceedsCents+(pricing.taxCents??0)!==data.recordedTenderCents)return false;
    const lines=JSON.parse(data.receiptLines);
    return Array.isArray(lines)&&lines.length===refs.length&&lines.length===data.itemCount&&new Set(lines.map(l=>l.id)).size===refs.length&&
      lines.every(l=>pricing.netLines.some(r=>r.id===l.id&&r.proceedsCents===l.proceedsCents&&r.askingCents===l.askingCents&&r.discountCents===l.discountCents));
  }catch{return false;}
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
    row.data.recordedOn!==archive.shiftOn||row.data.tenderMethod!=='cash'||!reviewedSourceMatches(row.data)))return fail('source_mismatch');
  const totals=computeConsignmentBlindClose(archive.openingCents,sources.map(row=>row.data.recordedTenderCents),archive.countedCents);
  if(!totals||Object.entries(totals).some(([k,v])=>close.data[k]!==v))return fail('source_mismatch');
  const ordered=[...sources].sort((a,b)=>a.id.localeCompare(b.id));
  const actual=createHash('sha256').update(JSON.stringify(ordered.map(r=>[r.id,r.data.recordedTenderCents]))).digest('hex');
  if(actual!==archive.receiptDigest)return fail('source_mismatch');
  return {...base,status:'verified' as const,lines:ordered.map(r=>({
    id:r.id,recordedOn:archive.shiftOn,tenderReference:reference(r.data.tenderReference),cents:Number(r.data.recordedTenderCents),
  }))};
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
