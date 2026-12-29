import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';

const slug='permit-warranty',type='construction_callback_triage_v1';
const url='/v1/modules/permit-warranty/projects/:projectId/warranty/:claimId/triage';
const id=z.string().uuid().transform(v=>v.toLowerCase());
const path=z.object({projectId:id,claimId:id}).strict(),empty=z.object({}).strict();
const base=z.object({requestId:id,expectedClaimVersion:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),previousId:id.nullable(),
  reason:z.string().trim().min(6).max(400)});
const command=z.discriminatedUnion('action',[
  base.extend({action:z.literal('take'),priority:z.enum(['routine','prompt','urgent']),nextStep:z.enum(['inspect_site','review_documents','clarify_report','review_dispatch'])}).strict(),
  base.extend({action:z.literal('complete'),previousId:id}).strict(),
  base.extend({action:z.literal('return'),previousId:id}).strict(),
]);
type Command=z.infer<typeof command>;
type Scope={tenantId:string;projectId:string;claimId:string;actorId:string};
type Row=typeof items.$inferSelect;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Entry={row:Row;input:Command};
export class Refusal extends Error{constructor(readonly status:403|404|409,message:string){super(message);}}
const conflict=(message:string)=>new Refusal(409,message);
const missing=()=>new Refusal(404,'Job, callback or triage not found.');
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const binding=(s:Scope,actorId:string,input:Command)=>JSON.stringify({tenantId:s.tenantId,projectId:s.projectId,claimId:s.claimId,actorId,input});
function show(e:Entry,actorId:string){
  const {requestId:_,expectedClaimVersion,...fields}=e.input;
  return {id:e.row.id,claimVersion:expectedClaimVersion,...fields,recordedAt:e.row.createdAt.toISOString(),recordedByMe:e.row.createdByUserId===actorId};
}
/** Private logical items are not generic industry_v1 records and are never exposed by that registry. */
function verifiedHistory(rows:Row[],scope:Scope){
  if(rows.length>100)throw conflict('The immutable triage history exceeds its supported limit.');
  const entries:Entry[]=[],requests=new Set<string>(),heads=new Map<number,Entry>();
  for(const row of rows){
    const stored=row.data.payload,sha=row.data.sha256;
    if(typeof stored!=='string'||typeof sha!=='string'||digest(stored)!==sha||!row.createdByUserId)throw conflict('The saved triage history could not be verified.');
    let payload;try{payload=JSON.parse(stored);}catch{throw conflict('The saved triage history could not be verified.');}
    const input=command.safeParse(payload.input);
    if(!input.success||stored!==binding(scope,row.createdByUserId,input.data)||row.status!==input.data.action||requests.has(input.data.requestId))
      throw conflict('The saved triage history could not be verified.');
    entries.push({row,input:input.data});requests.add(input.data.requestId);
  }
  // Follow immutable predecessor IDs, not timestamps (concurrent transactions
  // may have equal or earlier clocks before waiting on the tenant lock).
  const ordered:Entry[]=[];
  const versions=[...new Set(entries.map(e=>e.input.expectedClaimVersion))].sort((a,b)=>a-b);
  for(const version of versions){
    const group=entries.filter(e=>e.input.expectedClaimVersion===version);
    let prior:Entry|undefined;
    while(true){
      const next=group.filter(e=>e.input.previousId===(prior?.row.id??null));
      if(!next.length)break;
      if(next.length!==1||ordered.includes(next[0]))throw conflict('The saved triage transition could not be verified.');
      const entry=next[0],c=entry.input;
      const valid=c.action==='take'?(!prior||prior.input.action==='return'):
        c.action==='complete'?prior?.input.action==='take'&&prior.row.createdByUserId===entry.row.createdByUserId:
        !!prior&&['take','complete'].includes(prior.input.action)&&prior.row.createdByUserId!==entry.row.createdByUserId;
      if(!valid)throw conflict('The saved triage transition could not be verified.');
      ordered.push(entry);prior=entry;
    }
    if(!prior||group.some(e=>!ordered.includes(e)))throw conflict('The saved triage transition could not be verified.');
    heads.set(version,prior);
  }
  return {entries:ordered,heads};
}
// Reuse the original immutable triage history validator for the separate
// native dispatch action; no triage write or coverage decision is performed.
export async function completedTriageForDispatch(tx:Tx,s:Scope,claimVersion:number){
 const local=and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt),sql`${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'claimId'=${s.claimId}`);
 const rows=await tx.select().from(items).where(local).limit(101),{entries,heads}=verifiedHistory(rows,s),done=heads.get(claimVersion);
 if(!done||done.input.action!=='complete')return null;const take=entries.find(e=>e.row.id===done.input.previousId);
 if(!take||take.input.action!=='take'||!['inspect_site','review_dispatch'].includes(take.input.nextStep))return null;
 return {id:done.row.id,sha256:String(done.row.data.sha256),claimVersion,reviewerId:done.row.createdByUserId,priority:take.input.priority,nextStep:take.input.nextStep,finding:done.input.reason};
}
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
async function triage(s:Scope,body?:Command){
  return db.transaction(async tx=>{await lock(tx,s.tenantId);return triageLocked(tx,s,body);});
}
async function triageLocked(tx:Tx,s:Scope,body?:Command){
    const local=and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
    const [job]=await tx.select({id:items.id}).from(items).where(and(local,eq(items.id,s.projectId),eq(items.itemType,'industry_v1:project'))).limit(1);
    const [claim]=await tx.select({id:items.id,version:items.version,status:items.status}).from(items).where(and(local,eq(items.id,s.claimId),
      eq(items.itemType,'industry_v1:warranty'),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);
    if(!job||!claim)throw missing();
    const rows=await tx.select().from(items).where(and(local,eq(items.itemType,type),sql`${items.data}->>'projectId'=${s.projectId} AND ${items.data}->>'claimId'=${s.claimId}`))
      .orderBy(items.createdAt,items.id).limit(101);
    const {entries,heads}=verifiedHistory(rows,s);
    const current=claim.status==='reported'?heads.get(claim.version):undefined;
    const canTake=claim.status==='reported'&&(!current||current.input.action==='return');
    const canComplete=!!current&&current.input.action==='take'&&current.row.createdByUserId===s.actorId;
    const canReturn=!!current&&['take','complete'].includes(current.input.action)&&current.row.createdByUserId!==s.actorId;
    if(!body)return {status:200,body:{claimId:claim.id,claimVersion:claim.version,coverage:'undecided',dispatchRecorded:false,
      state:claim.status!=='reported'?'historical':!current?'untriaged':current.input.action==='take'?'in_review':current.input.action==='complete'?'triaged':'returned',
      current:current?show(current,s.actorId):null,history:entries.map(e=>show(e,s.actorId)),canTake,canComplete,canReturn}};
    if(claim.status!=='reported'||claim.version!==body.expectedClaimVersion)throw conflict('The reported callback version changed. Reopen the current job.');
    const canonical=binding(s,s.actorId,body);
    const replay=entries.find(e=>e.input.requestId===body.requestId);
    if(replay){
      if(replay.row.createdByUserId!==s.actorId||replay.row.data.payload!==canonical)throw conflict('This triage request already recorded different evidence.');
      return {status:200,body:{receipt:show(replay,s.actorId),replayed:true}};
    }
    if(body.previousId!==(current?.row.id??null))throw conflict('The exact triage head changed. Reload the callback.');
    if(body.action==='take'&&!canTake)throw conflict('A current manager already owns this review.');
    if(body.action==='complete'&&!canComplete)throw new Refusal(403,'Only the manager who took responsibility may complete this triage.');
    if(body.action==='return'&&!canReturn)throw new Refusal(403,'An independent manager must return the current triage.');
    if(rows.length>=100)throw conflict('This callback reached its immutable triage history limit.');
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:type,
      title:'Internal callback triage',status:body.action,createdByUserId:s.actorId,data:{projectId:s.projectId,claimId:s.claimId,payload:canonical,sha256:digest(canonical)}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:type,entityId:saved.id,
      action:'permit_callback_triage_'+body.action,metadata:{projectId:s.projectId,claimId:s.claimId,claimVersion:claim.version}});
    return {status:201,body:{receipt:show({row:saved,input:body},s.actorId),replayed:false}};
}

async function dailyTriage(tenantId:string,actorId:string){
 return db.transaction(async tx=>{
  await lock(tx,tenantId);
  const candidates=await tx.execute<{projectId:string;projectTitle:string;claimId:string;claimTitle:string;reported:string;due:string}>(sql`
   SELECT p.id AS "projectId",p.title AS "projectTitle",c.id AS "claimId",c.title AS "claimTitle",c.data->>'reported' AS reported,c.data->>'due' AS due
   FROM module_workflow_items c JOIN module_workflow_items p ON p.id::text=c.data->>'projectId' AND p.tenant_id=c.tenant_id
    AND p.module_slug=c.module_slug AND p.item_type='industry_v1:project' AND p.deleted_at IS NULL
   WHERE c.tenant_id=${tenantId} AND c.module_slug=${slug} AND c.item_type='industry_v1:warranty' AND c.status='reported' AND c.deleted_at IS NULL
   ORDER BY c.data->>'due',c.id LIMIT 201`);
  const work=[];let unverified=0;
  for(const r of candidates.rows.slice(0,200)){
   try{
    const {body}=await triageLocked(tx,{tenantId,actorId,projectId:r.projectId,claimId:r.claimId});
    if(!('state' in body)||body.state==='historical')continue;
    work.push({...r,claimVersion:body.claimVersion,state:body.state,previousId:body.current?.id??null,
      canTake:body.canTake,canComplete:body.canComplete,canReturn:body.canReturn});
   }catch(e){if(!(e instanceof Refusal))throw e;unverified++;}
  }
  return {work,truncated:candidates.rows.length>200,unverified};
 });
}
const batchCommand=z.object({items:z.array(path.extend({command}).strict()).min(2).max(20)}).strict();
async function triageBatch(tenantId:string,actorId:string,batch:z.infer<typeof batchCommand>){
 if(new Set(batch.items.map(r=>r.claimId)).size!==batch.items.length||new Set(batch.items.map(r=>r.command.requestId)).size!==batch.items.length)
  throw conflict('Choose distinct exact callbacks and request identities.');
 return db.transaction(async tx=>{
  await lock(tx,tenantId);const receipts=[];
  for(const r of batch.items){
   const {body}=await triageLocked(tx,{tenantId,actorId,projectId:r.projectId,claimId:r.claimId},r.command);
   if(!('receipt' in body)||!body.receipt)throw conflict('Exact callback triage receipt unavailable.');
   receipts.push({projectId:r.projectId,claimId:r.claimId,requestId:r.command.requestId,...body});
  }
  if(receipts.some(r=>r.replayed)&&!receipts.every(r=>r.replayed))throw conflict('Recover the original reviewed selection separately; do not mix saved and new decisions.');
  return {receipts,replayed:receipts.every(r=>r.replayed)};
 });
}

export function registerConstructionCallbackTriage(app:FastifyInstance,manager:(r:unknown)=>boolean){
  const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
  const noStore=async (_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const reject=(reply:FastifyReply,status:number,error:string)=>reply.code(status).send({code:'PERMIT_CALLBACK_TRIAGE_REJECTED',error});
  const dailyUrl='/v1/modules/'+slug+'/callback-triage-work';
  const actorScope=(r:FastifyRequest)=>r as FastifyRequest&{tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
  app.get(dailyUrl,{onRequest:noStore,preHandler:read},async(r,reply)=>{
   const {tenantContext,user}=actorScope(r);if(!manager(r)||tenantContext.viaPlatformRole)return reject(reply,404,'Callback triage work not available.');
   if(!empty.safeParse(r.query).success)return reject(reply,400,'Check the exact callback triage request.');
   try{return await dailyTriage(tenantContext.tenantId,user.id);}catch(e){if(e instanceof Refusal)return reject(reply,e.status,e.message);return reject(reply,500,'Current callback triage work unavailable.');}
  });
  app.post(dailyUrl+'/batch',{onRequest:noStore,preHandler:write,bodyLimit:32768},async(r,reply)=>{
   const {tenantContext,user}=actorScope(r);if(!manager(r)||tenantContext.viaPlatformRole)return reject(reply,403,'A Permit manager must record internal triage.');
   const parsed=batchCommand.safeParse(r.body);if(!parsed.success||!empty.safeParse(r.query).success)return reject(reply,400,'Check the exact callback triage request.');
   try{const result=await triageBatch(tenantContext.tenantId,user.id,parsed.data);return reply.code(result.replayed?200:201).send(result);}
   catch(e){if(e instanceof Refusal)return reject(reply,e.status,e.message);return reject(reply,500,'The exact callback triage batch could not be verified.');}
  });
  for(const method of ['GET','POST'] as const)app.route({method,url,onRequest:noStore,preHandler:method==='POST'?write:read,
    ...(method==='POST'?{bodyLimit:2048}:{}),handler:async(r,reply)=>{
      if(!manager(r))return reject(reply,method==='POST'?403:404,method==='POST'?'A Permit manager must record internal triage.':'Job, callback or triage not found.');
      const parsed=path.safeParse(r.params),body=method==='POST'?command.safeParse(r.body):undefined;
      if(!parsed.success||!empty.safeParse(r.query).success||body?.success===false)return reject(reply,400,'Check the exact callback triage request.');
      const {tenantContext:{tenantId},user:{id:actorId}}=r as FastifyRequest&{tenantContext:{tenantId:string};user:{id:string}};
      try{const result=await triage({...parsed.data,tenantId,actorId},body?.data);return reply.code(result.status).send(result.body);}
      catch(error){if(error instanceof Refusal)return reject(reply,error.status,error.message);return reject(reply,500,'The exact callback triage could not be verified.');}
    }});
}
