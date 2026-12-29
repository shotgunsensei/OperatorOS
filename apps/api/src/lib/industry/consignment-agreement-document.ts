import {createHash} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../../schema.js';
import {requireTenantMember,requireTenantModuleAccess} from '../tenant-auth.js';
import {consignmentContract} from './consignment.js';
import {parseConsignmentCustodyTerms} from './consignment-custody-terms.js';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
const slug='consignment',agreement='industry_v1:consignor_agreement',custody='industry_v1:custody_terms',uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const day=(v:unknown):v is string=>typeof v==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function schedule(tx:Tx,tenantId:string,id:string,asOf:string,version:number){
 const lane=[eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt)];
 const [party]=await tx.select().from(items).where(and(...lane,eq(items.itemType,'industry_v1:consignor'),eq(items.id,id),eq(items.status,'active'))).limit(1);
 if(!party)return {status:404 as const};if(party.version!==version)return {status:409 as const};
 const rows=await tx.select().from(items).where(and(...lane,inArray(items.itemType,[agreement,custody]),sql`${items.data}->>'consignorId'=${id}`)).limit(101);
 if(rows.length>100)return {status:409 as const};
 try{
  const ref=consignmentContract.consignor.parse({reference:party.data.reference});if(ref.reference!==party.data.reference||typeof party.title!=='string'||!party.title.trim()||party.title.length>200)throw Error('SOURCE');
  const splitRows=rows.filter(r=>r.itemType===agreement),custodyRows=rows.filter(r=>r.itemType===custody);
  function verify(rows:Row[],kind:string){if(new Set(rows.map(r=>r.data.effectiveOn)).size!==rows.length)throw Error('SOURCE');for(const r of rows){if(r.status!=='recorded'||r.version!==1||!day(r.data.effectiveOn)||r.data.consignorId!==id)throw Error('SOURCE');const parsed=kind===agreement?consignmentContract.consignor_agreement.parse(r.data):parseConsignmentCustodyTerms({...r.data,reviewed:true});if(Object.keys(parsed).length!==Object.keys(r.data).length||!Object.entries(parsed).every(([k,v])=>r.data[k]===v))throw Error('SOURCE');}return rows.sort((a,b)=>String(a.data.effectiveOn).localeCompare(String(b.data.effectiveOn)));}
  const splits=verify(splitRows,agreement),terms=verify(custodyRows,custody),a=splits.filter(r=>String(r.data.effectiveOn)<=asOf).at(-1),c=terms.filter(r=>String(r.data.effectiveOn)<=asOf).at(-1);if(!a||!c)throw Error('SOURCE');
  for(const r of [a,c]){const events=await tx.select({id:activityFeed.id,metadata:activityFeed.metadata}).from(activityFeed).where(and(eq(activityFeed.tenantId,tenantId),eq(activityFeed.entityId,r.id),eq(activityFeed.entityType,r.itemType),eq(activityFeed.userId,r.createdByUserId),eq(activityFeed.action,r.itemType===agreement?'consignment_industry_created':'consignment_custody_terms_recorded'))).limit(2);if(events.length!==1||events[0].metadata?.moduleSlug!==slug||r.itemType===custody&&(events[0].metadata?.effectiveOn!==r.data.effectiveOn||events[0].metadata?.sourceReference!==r.data.sourceReference)||r.itemType===agreement&&events[0].metadata?.effectiveOn!==undefined&&(events[0].metadata?.effectiveOn!==r.data.effectiveOn||events[0].metadata?.consignorId!==id))throw Error('SOURCE');}
  const next=[...splits,...terms].map(r=>String(r.data.effectiveOn)).filter(d=>d>asOf).sort()[0]??null;
  const body={format:'consignment-recorded-terms-schedule-v1',consignorId:id,consignorVersion:version,consignorTitle:party.title,consignorReference:ref.reference,asOf,nextRecordedChangeOn:next,share:{id:a.id,version:a.version,effectiveOn:a.data.effectiveOn,consignorShareBps:a.data.consignorShareBps},custody:{id:c.id,version:c.version,effectiveOn:c.data.effectiveOn,saleWindowDays:c.data.saleWindowDays,minimumNoticeDays:c.data.minimumNoticeDays,donationAllowed:c.data.donationAllowed,sourceReference:c.data.sourceReference}};
  const digest=hash([tenantId,body,splits.map(r=>[r.id,r.version,r.data]),terms.map(r=>[r.id,r.version,r.data])]);return {status:200 as const,body:{...body,digest}};
 }catch{return {status:409 as const};}
}
/** Existing manager-only unsigned schedule for offline review, no external signature or new terms. */
export function registerConsignmentAgreementDocument(app:FastifyInstance,manager:(r:unknown)=>boolean){
 app.get('/v1/modules/consignment/industry-operations/agreement-document/:consignorId',{preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]},async(r,reply)=>{reply.header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff');if(!manager(r))return reply.code(403).send({error:'Existing manager access required.'});const {consignorId} = r.params as {consignorId:string},q=r.query as Record<string,unknown>;if(!uuid.test(consignorId)||!q||(!Object.hasOwn(q,'compareAsOf')?Object.keys(q).sort().join(',')!=='asOf,version':Object.keys(q).sort().join(',')!=='asOf,compareAsOf,version'||!day(q.compareAsOf)||!day(q.asOf)||q.compareAsOf<=q.asOf)||!day(q.asOf)||typeof q.version!=='string'||! /^[1-9]\d{0,9}$/.test(q.version)||Number(q.version)>2147483647)return reply.code(400).send({error:'Choose an exact consignor revision and UTC date.'});
 const {tenantId}=(r as unknown as {tenantContext:{tenantId:string}}).tenantContext;
 if(day(q.compareAsOf)){
  const result=await db.transaction(async tx=>{
   const current=await schedule(tx,tenantId,consignorId,String(q.asOf),Number(q.version)),later=await schedule(tx,tenantId,consignorId,String(q.compareAsOf),Number(q.version));
   if(current.status!==200||later.status!==200)return null;
   return {consignorId,consignorVersion:Number(q.version),current:current.body,later:later.body,comparisonDigest:hash([tenantId,consignorId,Number(q.version),current.body,later.body])};
  },{isolationLevel:'repeatable read',accessMode:'read only'});
  return result??reply.code(409).send({error:'Both dated terms must be verified from one current schedule. No comparison was prepared.'});
 }
 const result=await db.transaction(tx=>schedule(tx,tenantId,consignorId,String(q.asOf),Number(q.version)),{isolationLevel:'repeatable read',accessMode:'read only'});return result.status===200?result.body:reply.code(result.status).send({error:'Original recorded split or custody history unavailable or changed. No unsigned schedule was prepared.'});
 });
}
