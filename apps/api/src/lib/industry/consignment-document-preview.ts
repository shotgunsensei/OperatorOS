import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql,asc} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentPeriod,validateClosedSaleAdjustment} from './consignment.js';
import {proveConsignmentRollForward} from './consignment-roll-forward.js';

export const CONSIGNOR_PREVIEW_MAX=500,CONSIGNOR_PREVIEW_PAGE_SIZE=25;
const slug='consignment',max=CONSIGNOR_PREVIEW_MAX,pageSize=CONSIGNOR_PREVIEW_PAGE_SIZE,sourceLimit=10_000;
type Data=Record<string,unknown>;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const exact=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v);
const label=(raw:unknown,length:number):string|null=>{
  if(typeof raw!=='string')return null;
  const text=raw.replace(/[\x00-\x1f\x7f]/g,' ').replace(/\s+/g,' ').trim();
  // These are the existing display fields, not free-text notes. Suppress
  // obvious contact-shaped labels rather than trying to derive a contact.
  if(!text||/@|https?:|www\.|(?:\+?\d[ ().-]*){7}/i.test(text))return null;
  return text.slice(0,length);
};
export function consignorPreviewArchive(data:Data){
  const {month,periodStart,periodThrough,sourceDigest,openingCents,salePayableCents,recordedPaidCents,
    recordedReturnCents,adjustmentCents,closingCents}=data;
  if(typeof month!=='string'||!/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)||
    periodStart!==month+'-01'||!hash(sourceDigest))return null;
  const [year,m]=month.split('-').map(Number);
  if(periodThrough!==new Date(Date.UTC(year,m,0)).toISOString().slice(0,10)||
    !exact(openingCents)||!exact(salePayableCents)||!exact(recordedPaidCents)||!exact(recordedReturnCents)||
    !exact(adjustmentCents)||!exact(closingCents)||salePayableCents<0||recordedPaidCents<0||recordedReturnCents<0||
    BigInt(openingCents)+BigInt(salePayableCents)-BigInt(recordedPaidCents)-BigInt(recordedReturnCents)+BigInt(adjustmentCents)!==BigInt(closingCents))return null;
  return {month,periodStart,periodThrough,name:label(data.consignorTitle,72)??'Consignor',
    openingCents,salePayableCents,recordedPaidCents,recordedReturnCents,adjustmentCents,closingCents};
}
export function consignorPreviewStock(row:{title:string;status:string;data:Data}){
  const {askingPriceCents}=row.data;
  if(!['received','on_floor','held'].includes(row.status)||!exact(askingPriceCents)||askingPriceCents<1||askingPriceCents>99_999_999)return null;
  return {label:label(row.title,72)??'Stock item',sku:label(row.data.sku,48),stage:row.status==='received'?'Received' as const:'On floor' as const,
    askingCents:askingPriceCents};
}
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function readConsignorArchive(tx:Tx,tenantId:string,statementId:string,version:number){
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
      const [original]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:period_statement'),
        eq(items.status,'closed'),eq(items.id,statementId))).limit(1);
      if(!original)return {ok:false as const,status:404,error:'Closed statement unavailable.'};
      const today=new Date().toISOString().slice(0,10);
      const doc=consignorPreviewArchive(original.data),consignorId=original.data.consignorId;
      if(original.version!==version||!doc||!id(consignorId)||doc.periodThrough>=today)
        return {ok:false as const,status:409,error:'The exact original historical statement is incomplete or changed.'};
      const [consignor]=await tx.select({id:items.id,version:items.version}).from(items).where(and(...lane,eq(items.itemType,'industry_v1:consignor'),
        eq(items.status,'active'),eq(items.id,consignorId))).limit(1);
      if(!consignor)return {ok:false as const,status:409,error:'The original consignor association is unavailable.'};
      // Verify the original source before showing or preparing any historical
      // amount. A well-shaped digest and arithmetic alone are not evidence.
      const closed=[...lane,eq(items.itemType,'industry_v1:period_statement'),eq(items.status,'closed')];
      const party=sql`${items.data}->>'consignorId' = ${consignor.id}`;
      const changed=()=>({ok:false as const,status:409,error:'The retained archived statement or correction source could not be verified. No document was prepared.'});
      const sameMonth=await tx.select({id:items.id}).from(items).where(and(...closed,party,
        sql`${items.data}->>'month' = ${doc.month}`)).limit(2);
      if(sameMonth.length!==1||sameMonth[0].id!==original.id)return changed();
      const priorMonth=new Date(Date.parse(doc.periodStart)-86_400_000).toISOString().slice(0,7);
      const prior=await tx.select({id:items.id,closingCents:sql<unknown>`${items.data}->'closingCents'`}).from(items)
        .where(and(...closed,party,sql`${items.data}->>'month' = ${priorMonth}`)).limit(2);
      if(prior.length>1)return changed();
      const ledger=await tx.select({id:items.id,status:items.status,data:items.data}).from(items)
        .where(and(...lane,party,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['sold','settled','sale_returned']),
          sql`${items.data}->>'saleDate' <= ${doc.periodThrough}`)).limit(sourceLimit+1);
      const adjustments=await tx.select({id:items.id,status:items.status,version:items.version,data:items.data}).from(items)
        .where(and(...lane,party,eq(items.itemType,'industry_v1:period_adjustment'),
          sql`${items.data}->>'effectiveOn' <= ${doc.periodThrough}`)).limit(sourceLimit+1);
      if(ledger.length+adjustments.length>sourceLimit)return changed();
      const originIds=[...new Set(adjustments.map(a=>a.data.statementId))];
      if(!originIds.every(id))return changed();
      const origins=originIds.length?await tx.select({id:items.id,data:items.data}).from(items)
        .where(and(...closed,party,inArray(items.id,originIds.map(String)))):[];
      const sales=new Map(ledger.map(row=>[row.id,row])),originals=new Map(origins.map(row=>[row.id,row]));
      const refs=new Set<string>(),adjusted=new Set<string>();
      for(const correction of adjustments){
        const row=correction.data,sale=sales.get(String(row.saleId)),origin=originals.get(String(row.statementId));
        const ref=typeof row.reference==='string'?row.reference.trim().toLowerCase():'';
        if(correction.status!=='recorded'||correction.version!==1||!sale||!origin||!consignorPreviewArchive(origin.data)||
          !ref||refs.has(ref)||adjusted.has(sale.id)||typeof row.effectiveOn!=='string'||
          !/^(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])-01$/.test(row.effectiveOn)||
          row.effectiveOn<consignmentPeriod(String(origin.data.month)).nextStart)return changed();
        try{if(validateClosedSaleAdjustment(row,origin.data,sale.data,today)!==row.originalShareCents)return changed();}
        catch{return changed();}
        refs.add(ref);adjusted.add(sale.id);
      }
      const verified=proveConsignmentRollForward({tenantId,consignorId:consignor.id},original.data,ledger,adjustments,prior[0],0);
      if(!verified.verified)return changed();
      const archiveProof={verified:true as const,sourceDigest:original.data.sourceDigest,totalSources:verified.totalSources};
      return {ok:true as const,consignorId:consignor.id,consignorVersion:consignor.version,statementVersion:original.version,doc,archiveProof,today};
}
export async function readConsignorDocument(tx:Tx,tenantId:string,statementId:string,version:number,offset=0,snapshot?:string){
      const archived=await readConsignorArchive(tx,tenantId,statementId,version);
      if(!archived.ok)return archived;
      const {consignorId,consignorVersion,statementVersion,doc,archiveProof,today}=archived;
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
      const rows=await tx.select({id:items.id,title:items.title,status:items.status,version:items.version,data:items.data}).from(items)
        .where(and(...lane,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['received','on_floor','held']),
          sql`${items.data}->>'consignorId' = ${consignorId}`)).orderBy(asc(items.id)).limit(max+1);
      if(rows.length>max)return {ok:false as const,status:409,error:'Active inventory exceeds this preview limit. No partial document was prepared.'};
      const projected=rows.map(row=>({id:row.id,v:row.version,p:consignorPreviewStock(row)}));
      const proof=createHash('sha256').update(JSON.stringify({statementId,version:statementVersion,doc,archiveProof,consignorVersion,today,projected})).digest('hex');
      if(snapshot!==undefined&&snapshot!==proof)
        return {ok:false as const,status:409,error:'Active inventory changed. Reload the document instead of mixing snapshots.'};
      const visible=projected.flatMap(row=>row.p?[row.p]:[]);
      return {ok:true as const,consignorId,consignorVersion,allStockLines:visible,body:{scope:{statementId,version:statementVersion,offset},statement:doc,archiveProof,inventory:{asOf:today,knownActive:rows.length,
        omitted:rows.length-visible.length,lines:visible.slice(offset,offset+pageSize),nextOffset:visible.length>offset+pageSize?offset+pageSize:null,snapshot:proof}}};
}
export function registerConsignmentDocumentPreview(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/consignor-document-preview/:id',
    {preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const {tenantContext:ctx}=request as unknown as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string}};
    if(!hasManagerAccess(request)||ctx.viaPlatformRole||!['owner','admin','member'].includes(ctx.membershipRole??''))return reply.code(403).send({error:'The internal consignor document preview requires shop manager access.'});
    const {id:statementId}=request.params as {id:string};
    if(!id(statementId))return reply.code(404).send({error:'Closed statement unavailable.'});
    const query=(request.query??{}) as Record<string,unknown>,{version,snapshot}=query,rawOffset=query.offset??'0';
    if(Object.keys(query).some(k=>!['version','offset','snapshot'].includes(k))||typeof version!=='string'||!/^[1-9][0-9]{0,9}$/.test(version)||
      Number(version)>2147483647||typeof rawOffset!=='string'||!/^(?:0|[1-9][0-9]{0,2})$/.test(rawOffset)||Number(rawOffset)%pageSize!==0||
      Number(rawOffset)>=max||(snapshot!==undefined&&!hash(snapshot))||(Number(rawOffset)>0&&!snapshot))
      return reply.code(400).send({error:'Choose one original closed statement and exact inventory preview page.'});
    const offset=Number(rawOffset),{tenantId}=ctx;
    try{
    const result=await db.transaction(tx=>readConsignorDocument(tx,tenantId,statementId,Number(version),offset,snapshot as string|undefined),{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return result.body;
    }catch{
      request.log.error('Exact consignor document could not be verified');
      return reply.code(503).send({error:'The exact archived statement is unavailable. No document was prepared.'});
    }
  });
}
