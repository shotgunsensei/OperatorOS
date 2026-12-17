import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,desc,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';

const slug='permit-warranty',evidenceType='construction_callback_match_evidence_v1',linkType='construction_callback_match_link_v1';
const url='/v1/modules/'+slug+'/projects/:projectId/warranty-duplicate-review';
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),params=z.object({projectId:uuid}).strict(),linkPath=params.extend({linkId:uuid}),empty=z.object({}).strict();
const sha=z.string().regex(/^[a-f0-9]{64}$/),note=z.string().trim().min(6).max(750);
const evidenceBody=z.object({requestId:uuid,callbackId:uuid,expectedVersion:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  reference:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{2,95}$/),previousEvidenceId:uuid.nullable(),confirmed:z.literal(true)}).strict();
const linkBody=z.object({requestId:uuid,canonicalId:uuid,duplicateId:uuid,canonicalSha256:sha,duplicateSha256:sha,
  previousLinkId:uuid.nullable(),note,confirmed:z.literal(true)}).strict().refine(c=>c.canonicalId!==c.duplicateId);
const withdrawBody=z.object({requestId:uuid,note}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string};
type Evidence={kind:'evidence';callbackId:string;callbackVersion:number;reported:string;reference:string;matchKey:string;
  previousEvidenceId:string|null;projectId:string;actorId:string};
type Link={kind:'link'|'withdrawal';projectId:string;actorId:string;canonicalId:string;duplicateId:string;canonicalSha256:string;duplicateSha256:string;
  previousLinkId:string|null;note:string;reference?:string;reported?:string};
type Presented<T>=T&{id:string;sha256:string;recordedAt:string};
const canonical=(s:string)=>s.toUpperCase(); // Preserve all punctuation; only case is ignored.
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const bytesHash=(v:string)=>createHash('sha256').update(v).digest('hex');
class Conflict extends Error{}
const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_CALLBACK_MATCH_REJECTED',error});
const missing=(reply:FastifyReply)=>reject(reply,404,'Job, callback or review not found.');
const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const base=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
function view<T extends Evidence|Link>(r:Row):Presented<T>{
  const {payload,sha256}=r.data;
  if(typeof payload!=='string'||typeof sha256!=='string'||bytesHash(payload)!==sha256)throw new Conflict('A saved duplicate-review record could not be verified.');
  const data=JSON.parse(payload);
  if(data?.projectId!==r.data.projectId||data?.actorId!==r.createdByUserId)throw new Conflict('A saved duplicate-review record could not be verified.');
  return {...data,id:r.id,sha256,recordedAt:r.createdAt.toISOString()};
}
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
function isDay(v:unknown):v is string{
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false;
  const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;
}
async function context(tx:Tx,s:Scope){
  const [job]=await tx.select({id:items.id}).from(items).where(and(base(s),eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
  if(!job)return null;
  const scoped=and(base(s),sql`${items.data}->>'projectId'=${s.projectId}`);
  const callbacks=await tx.select({id:items.id,title:items.title,version:items.version,status:items.status,reported:sql<string>`${items.data}->>'reported'`})
    .from(items).where(and(scoped,eq(items.itemType,'industry_v1:warranty'))).orderBy(items.id).limit(101);
  if(callbacks.length>100)throw new Conflict('This job exceeds the exact callback review limit.');
  const rows=await tx.select().from(items).where(and(scoped,inArray(items.itemType,[evidenceType,linkType])))
    .orderBy(desc(items.createdAt),desc(items.id)).limit(301);
  if(rows.length>300)throw new Conflict('This job exceeds the duplicate-review history limit.');
  const evidenceList=rows.filter(r=>r.itemType===evidenceType).map(r=>view<Evidence>(r));
  const linkList=rows.filter(r=>r.itemType===linkType).map(r=>view<Link>(r));
  const activeEvidence=new Map<string,Presented<Evidence>>();
  const inScope=new Map(callbacks.filter(c=>isDay(c.reported)).map(c=>[c.id,c]));
  for(const c of inScope.values()){
    const newest=evidenceList.find(e=>e.callbackId===c.id);
    if(newest&&c.version===newest.callbackVersion&&c.reported===newest.reported)activeEvidence.set(c.id,newest);
  }
  const latestLinks=new Map<string,Presented<Link>>();
  for(const l of linkList)if(!latestLinks.has(l.duplicateId))latestLinks.set(l.duplicateId,l);
  const isActive=(l:Presented<Link>)=>l.kind==='link'&&latestLinks.get(l.duplicateId)?.id===l.id&&
    activeEvidence.get(l.canonicalId)?.sha256===l.canonicalSha256&&activeEvidence.get(l.duplicateId)?.sha256===l.duplicateSha256;
  return {rows,inScope,evidenceList,linkList,activeEvidence,latestLinks,isActive};
}
async function write(tx:Tx,s:Scope,type:string,requestId:string,inputSha256:string,data:Evidence|Link){
  const payload=JSON.stringify(data);
  const [record]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,status:'recorded',
    title:'Private warranty '+(data.kind==='evidence'?'callback intake evidence':'callback match review'),createdByUserId:s.actorId,
    data:{projectId:s.projectId,requestId,inputSha256,payload,sha256:bytesHash(payload)}}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:record.id,
    action:'permit_warranty_duplicate_'+data.kind,metadata:{projectId:s.projectId}});
  return record;
}
function retry(rows:Row[],s:Scope,requestId:string,inputSha256:string){
  const r=rows.find(r=>r.data.requestId===requestId);
  if(r&&(r.createdByUserId!==s.actorId||r.data.inputSha256!==inputSha256))throw new Conflict('This request was already used for different reviewed details.');
  return r;
}
export function registerConstructionWarrantyDuplicateRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],mutate=[...read,requireTenantModuleWriteAccess];
  function actor(r:FastifyRequest,projectId:string):Scope{
    const q=r as unknown as {tenantContext:{tenantId:string};user:{id:string}};
    return {tenantId:q.tenantContext.tenantId,actorId:q.user.id,projectId};
  }
  app.get(url,{onRequest:noStore,preHandler:read},async(r,reply)=>{
    if(!manager(r))return missing(reply);
    const p=params.safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return reject(reply,400,'Check the duplicate-review request.');
    const s=actor(r,p.data.projectId);
    try{
      const data=await db.transaction(async tx=>{
        await lock(tx,s);
        const c=await context(tx,s);if(!c)return null;
        const callbacks=[...c.inScope.values()].map(v=>({...v,evidence:c.activeEvidence.get(v.id)??null,
          previousEvidenceId:c.evidenceList.find(e=>e.callbackId===v.id)?.id??null}));
        const grouped=new Map<string,typeof callbacks>();
        for(const row of callbacks)if(row.evidence){
          const key=row.reported+':'+row.evidence.matchKey;
          grouped.set(key,[...(grouped.get(key)??[]),row]);
        }
        return {callbacks,candidates:[...grouped.entries()].filter(([,rows])=>rows.length>1).map(([key,rows])=>({
          id:hash(key),reported:rows[0].reported,reference:rows[0].evidence!.reference,
          callbacks:rows.map(row=>({id:row.id,title:row.title,version:row.version,status:row.status,evidence:row.evidence})),
        })),links:c.linkList.map(link=>({...link,current:c.isActive(link),isLatest:c.latestLinks.get(link.duplicateId)?.id===link.id}))};
      });
      return data?reply.send(data):missing(reply);
    }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
  });
  app.post(url+'/evidence',{onRequest:noStore,preHandler:mutate,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return reject(reply,403,'Only a Permit manager can record duplicate-review intake evidence.');
    const p=params.safeParse(r.params),b=evidenceBody.safeParse(r.body);
    if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(reply,400,'Choose the exact callback and its actual intake reference.');
    const s=actor(r,p.data.projectId),input=b.data,inputSha256=hash({action:'evidence',input});
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,s);const c=await context(tx,s);if(!c)return null;
        const pair=c.inScope.get(input.callbackId);if(!pair)return null;
        const replay=retry(c.rows,s,input.requestId,inputSha256);if(replay)return {evidence:view<Evidence>(replay),replayed:true};
        const previous=c.evidenceList.find(e=>e.callbackId===input.callbackId),matchKey=canonical(input.reference);
        if(pair.version!==input.expectedVersion||(previous?.id??null)!==input.previousEvidenceId)
          throw new Conflict('The exact callback or its evidence changed. Reload before recording this reference.');
        if(previous?.callbackVersion===pair.version&&previous?.matchKey===matchKey)
          throw new Conflict('This exact intake reference is already recorded for this callback.');
        if(c.rows.length>=300)throw new Conflict('The job reached its duplicate-review history limit.');
        const row=await write(tx,s,evidenceType,input.requestId,inputSha256,{kind:'evidence',projectId:s.projectId,actorId:s.actorId,
          callbackId:pair.id,callbackVersion:pair.version,reported:pair.reported,reference:input.reference,matchKey,previousEvidenceId:input.previousEvidenceId});
        return {evidence:view<Evidence>(row),replayed:false};
      });
      return result?reply.code(result.replayed?200:201).send(result):missing(reply);
    }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
  });
  app.post(url+'/links',{onRequest:noStore,preHandler:mutate,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return reject(reply,403,'Only a Permit manager can link reviewed duplicate callbacks.');
    const p=params.safeParse(r.params),b=linkBody.safeParse(r.body);
    if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(reply,400,'Choose two distinct callbacks and review both exact intake references.');
    const s=actor(r,p.data.projectId),input=b.data,inputSha256=hash({action:'link',input});
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,s);const c=await context(tx,s);if(!c)return null;
        if(!c.inScope.has(input.canonicalId)||!c.inScope.has(input.duplicateId))return null;
        const replay=retry(c.rows,s,input.requestId,inputSha256);if(replay)return {link:view<Link>(replay),replayed:true};
        const canonical=c.activeEvidence.get(input.canonicalId),repeated=c.activeEvidence.get(input.duplicateId);
        if(!canonical||!repeated||canonical.reported!==repeated.reported||canonical.matchKey!==repeated.matchKey||
          canonical.sha256!==input.canonicalSha256||repeated.sha256!==input.duplicateSha256)
          throw new Conflict('Both current callback versions must match the exact recorded intake reference and reported day.');
        const previous=c.latestLinks.get(input.duplicateId);
        if((previous?.id??null)!==input.previousLinkId||previous&&c.isActive(previous))
          throw new Conflict('Withdraw or re-review the current exact link first.');
        if([...c.latestLinks.values()].filter(c.isActive).some(l=>l.duplicateId===input.canonicalId||l.canonicalId===input.duplicateId))
          throw new Conflict('Do not link through another duplicate. Choose the original callback directly.');
        if(c.rows.length>=300)throw new Conflict('The job reached its duplicate-review history limit.');
        const row=await write(tx,s,linkType,input.requestId,inputSha256,{kind:'link',projectId:s.projectId,actorId:s.actorId,
          canonicalId:input.canonicalId,duplicateId:input.duplicateId,canonicalSha256:canonical.sha256,duplicateSha256:repeated.sha256,
          previousLinkId:input.previousLinkId,note:input.note,reference:canonical.reference,reported:canonical.reported});
        return {link:view<Link>(row),replayed:false};
      });
      return result?reply.code(result.replayed?200:201).send(result):missing(reply);
    }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
  });
  app.post(url+'/links/:linkId/withdraw',{onRequest:noStore,preHandler:mutate,bodyLimit:4096},async(r,reply)=>{
    if(!manager(r))return reject(reply,403,'Only a Permit manager can withdraw an internal callback link.');
    const p=linkPath.safeParse(r.params),b=withdrawBody.safeParse(r.body);
    if(!p.success||!b.success||!empty.safeParse(r.query).success)return reject(reply,400,'Enter an internal withdrawal reason.');
    const s=actor(r,p.data.projectId),inputSha256=hash({action:'withdraw',linkId:p.data.linkId,input:b.data});
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,s);const c=await context(tx,s);if(!c)return null;
        const original=c.linkList.find(l=>l.id===p.data.linkId&&l.kind==='link');
        if(!original)return null;
        const replay=retry(c.rows,s,b.data.requestId,inputSha256);if(replay)return {link:view<Link>(replay),replayed:true};
        if(c.latestLinks.get(original.duplicateId)?.id!==original.id)throw new Conflict('The link already changed. Reload review history.');
        if(c.rows.length>=300)throw new Conflict('The job reached its duplicate-review history limit.');
        const row=await write(tx,s,linkType,b.data.requestId,inputSha256,{kind:'withdrawal',projectId:s.projectId,actorId:s.actorId,
          canonicalId:original.canonicalId,duplicateId:original.duplicateId,canonicalSha256:original.canonicalSha256,
          duplicateSha256:original.duplicateSha256,previousLinkId:original.id,note:b.data.note});
        return {link:view<Link>(row),replayed:false};
      });
      return result?reply.code(result.replayed?200:201).send(result):missing(reply);
    }catch(e){if(e instanceof Conflict)return reject(reply,409,e.message);throw e;}
  });
}
