import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {readFrozenCustodyTerms,freezeConsignmentCustodyTerms,parseConsignmentCustodyTerms} from './consignment-custody-terms.js';
const slug='consignment',uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v),bin=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z0-9][A-Z0-9_-]{0,11}(?:\/[A-Z0-9][A-Z0-9_-]{0,11}){0,3}$/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
export function registerConsignmentExpiryWorklist(app:FastifyInstance,manager:(r:unknown)=>boolean){
 app.get('/v1/modules/consignment/industry-operations/expiry-worklist',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(r,reply)=>{
  reply.header('Cache-Control','private, no-store');if(!manager(r))return reply.code(403).send({error:'Manager access required.'});const q=r.query as Record<string,unknown>,today=new Date().toISOString().slice(0,10),limit=new Date(Date.parse(today)+30*86400000).toISOString().slice(0,10);
  if(!q||Object.keys(q).length!==1||!day(q.through)||q.through<today||q.through>limit)return reply.code(400).send({error:'Choose a date through the next thirty UTC days.'});
  const through=q.through,tenant=(r as unknown as {tenantContext:{tenantId:string}}).tenantContext.tenantId;
  const result=await db.transaction(async tx=>{
   const evidenceLimit=500,lane=[eq(items.tenantId,tenant),eq(items.moduleSlug,slug),isNull(items.deletedAt)],stock=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:stock_item'),inArray(items.status,['received','on_floor']))).orderBy(items.id).limit(evidenceLimit+1);
   if(stock.length>evidenceLimit)return null;
   const ids=Array.from(new Set(stock.flatMap(s=>[s.data.consignorId,s.data.custodyTermsId,s.data.binTransferId].filter(uuid))));
   const evidence=ids.length?await tx.select().from(items).where(and(...lane,inArray(items.id,ids),inArray(items.itemType,['industry_v1:consignor','industry_v1:custody_terms','industry_v1:bin_transfer']))):[];
   const tags=Array.from(new Set(stock.flatMap(s=>typeof s.data.sku==='string'&&s.data.sku.trim()?[s.data.sku.trim().toUpperCase()]:[])));
   const allTags=tags.length?await tx.select({id:items.id,sku:sql<string>`upper(btrim(${items.data}->>'sku'))`}).from(items).where(and(...lane,inArray(items.itemType,['industry_v1:stock_item','industry_v1:owned_stock_item']),inArray(sql<string>`upper(btrim(${items.data}->>'sku'))`,tags))):[];
   const lines=[];let unresolved=0,outside=0;
   for(const s of stock){
    const sku=s.data.sku,party=evidence.find(p=>p.id===s.data.consignorId&&p.itemType==='industry_v1:consignor'),terms=evidence.find(p=>p.id===s.data.custodyTermsId&&p.itemType==='industry_v1:custody_terms'&&p.status==='recorded'&&p.version===1);
    try{
     if(typeof sku!=='string'||!sku.trim()||sku.length>48||allTags.filter(p=>p.sku===sku.trim().toUpperCase()).length!==1||!allTags.some(p=>p.id===s.id&&p.sku===sku.trim().toUpperCase())||!party||!terms||terms.data.consignorId!==party.id)throw Error();
     const approved=parseConsignmentCustodyTerms({...terms.data,reviewed:true});if(Object.keys(approved).length!==Object.keys(terms.data).length||Object.entries(approved).some(([key,value])=>terms.data[key]!==value))throw Error();
     const frozen=readFrozenCustodyTerms(terms.id,s.data.custodyTermsSnapshot);if(freezeConsignmentCustodyTerms(terms.id,terms.data,frozen.intakeOn)!==s.data.custodyTermsSnapshot||String(terms.data.effectiveOn)>frozen.intakeOn||frozen.intakeOn>today)throw Error();
     if(frozen.expiresOn>through){outside++;continue;}
     const move=evidence.find(p=>p.id===s.data.binTransferId&&p.itemType==='industry_v1:bin_transfer'&&p.version===1&&p.status==='recorded'),sourceBin=bin(s.data.binCode)?s.data.binCode:null,ready=frozen.expiresOn<=today&&!!sourceBin&&!!move&&move.data.stockId===s.id&&move.data.sku===sku&&move.data.destination===sourceBin;
     lines.push({id:s.id,version:s.version,sku,title:s.title,stage:s.status,consignorId:party.id,consignorTitle:party.title,consignorReference:String(party.data.reference??''),termsId:terms.id,expiresOn:frozen.expiresOn,minimumNoticeDays:frozen.minimumNoticeDays,bin:sourceBin,movementId:ready?move!.id:null,ready});
    }catch{unresolved++;}
   }
   lines.sort((a,b)=>a.expiresOn.localeCompare(b.expiresOn)||a.id.localeCompare(b.id));const body={asOf:today,through,eligibleCount:stock.length,unresolved,outside,lines};return {...body,digest:createHash('sha256').update(JSON.stringify([tenant,body])).digest('hex')};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  return result??reply.code(409).send({error:'More than 500 received/on-floor stock records. Use individual original custody review; no partial expiry list is asserted.'});
 });
}
