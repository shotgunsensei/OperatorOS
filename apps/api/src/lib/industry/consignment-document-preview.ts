import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql,asc} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';

const slug='consignment',max=500,pageSize=25;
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
export function registerConsignmentDocumentPreview(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  app.get('/v1/modules/consignment/industry-operations/consignor-document-preview/:id',
    {preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(!hasManagerAccess(request))return reply.code(403).send({error:'The internal consignor document preview requires manager access.'});
    const {id:statementId}=request.params as {id:string};
    if(!id(statementId))return reply.code(404).send({error:'Closed statement unavailable.'});
    const query=(request.query??{}) as Record<string,unknown>,{version,snapshot}=query,rawOffset=query.offset??'0';
    if(Object.keys(query).some(k=>!['version','offset','snapshot'].includes(k))||typeof version!=='string'||!/^[1-9][0-9]{0,9}$/.test(version)||
      Number(version)>2147483647||typeof rawOffset!=='string'||!/^(?:0|[1-9][0-9]{0,2})$/.test(rawOffset)||Number(rawOffset)%pageSize!==0||
      Number(rawOffset)>=max||(snapshot!==undefined&&!hash(snapshot))||(Number(rawOffset)>0&&!snapshot))
      return reply.code(400).send({error:'Choose one original closed statement and exact inventory preview page.'});
    const offset=Number(rawOffset),{tenantId}=(request as unknown as {tenantContext:{tenantId:string}}).tenantContext;
    const result=await db.transaction(async tx=>{
      const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
      const [original]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:period_statement'),
        eq(items.status,'closed'),eq(items.id,statementId))).limit(1);
      if(!original)return {ok:false as const,status:404,error:'Closed statement unavailable.'};
      const today=new Date().toISOString().slice(0,10);
      const doc=consignorPreviewArchive(original.data),consignorId=original.data.consignorId;
      if(original.version!==Number(version)||!doc||!id(consignorId)||doc.periodThrough>=today)
        return {ok:false as const,status:409,error:'The exact original historical statement is incomplete or changed.'};
      const [consignor]=await tx.select({id:items.id}).from(items).where(and(...lane,eq(items.itemType,'industry_v1:consignor'),
        eq(items.status,'active'),eq(items.id,consignorId))).limit(1);
      if(!consignor)return {ok:false as const,status:409,error:'The original consignor association is unavailable.'};
      const rows=await tx.select({id:items.id,title:items.title,status:items.status,version:items.version,data:items.data}).from(items)
        .where(and(...lane,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['received','on_floor','held']),
          sql`${items.data}->>'consignorId' = ${consignor.id}`)).orderBy(asc(items.id)).limit(max+1);
      if(rows.length>max)return {ok:false as const,status:409,error:'Active inventory exceeds this preview limit. No partial document was prepared.'};
      const projected=rows.map(row=>({id:row.id,v:row.version,p:consignorPreviewStock(row)}));
      const proof=createHash('sha256').update(JSON.stringify({statementId,version:original.version,doc,projected})).digest('hex');
      if(snapshot!==undefined&&snapshot!==proof)
        return {ok:false as const,status:409,error:'Active inventory changed. Reload the document instead of mixing snapshots.'};
      const visible=projected.flatMap(row=>row.p?[row.p]:[]);
      return {ok:true as const,body:{scope:{statementId:original.id,version:original.version,offset},statement:doc,inventory:{asOf:today,knownActive:rows.length,
        omitted:rows.length-visible.length,lines:visible.slice(offset,offset+pageSize),nextOffset:visible.length>offset+pageSize?offset+pageSize:null,snapshot:proof}}};
    },{isolationLevel:'repeatable read',accessMode:'read only'});
    if(!result.ok)return reply.code(result.status).send({error:result.error});
    return result.body;
  });
}
