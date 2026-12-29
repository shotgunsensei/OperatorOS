import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
const slug='permit-warranty',kind='construction_project_hold_review_v1';
const url='/v1/modules/permit-warranty/projects/:projectId/hold-review';
const uuid=z.string().uuid().transform(s=>s.toLowerCase()),path=z.object({projectId:uuid}).strict(),empty=z.object({}).strict();
const command=z.object({requestId:uuid,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/),expectedVersion:z.number().int().positive(),
 action:z.enum(['hold','resume']),reason:z.string().trim().min(4).max(750),confirmedUnchangedCommitments:z.literal(true)}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Scope={tenantId:string;projectId:string;actorId:string};
type Commitment={id:string;title:string;kind:string;status:string;version:number;due:string|null};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const within=(s:Scope)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),isNull(items.deletedAt));
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
class Rejected extends Error{constructor(readonly status:number,message:string){super(message);}}
const reject=(reply:FastifyReply,e:unknown)=>{if(!(e instanceof Rejected))throw e;return reply.code(e.status).send({error:e.message});};
const gone=()=>new Rejected(404,'Current project hold review unavailable.');
const stale=()=>new Rejected(409,'Project or recorded commitments changed. Review the current work.');
const scope=(r:FastifyRequest,projectId:string):Scope=>{const actor=r as unknown as {user:{id:string};tenantContext:{tenantId:string}};return {tenantId:actor.tenantContext.tenantId,actorId:actor.user.id,projectId};};
async function readProject(tx:Tx,s:Scope){
 const [job]=await tx.select().from(items).where(and(within(s),eq(items.itemType,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);
 if(!job)throw gone();return job;
}
async function review(tx:Tx,s:Scope){
 const job=await readProject(tx,s);
 if(!['active','on_hold'].includes(job.status))throw stale();
 const result=await tx.execute<Commitment>(sql`
  SELECT x.id,x.title,x.item_type AS kind,x.status,x.version,COALESCE(x.data->>'due',x.data->>'nextDate',x.data->>'startsAt',x.data->>'date') AS due
  FROM module_workflow_items x WHERE x.tenant_id=${s.tenantId} AND x.module_slug=${slug} AND x.deleted_at IS NULL AND
   ((x.data->>'projectId'=${s.projectId} AND (
      (x.item_type='industry_v1:permit' AND x.status IN ('pending','submitted','denied')) OR
      (x.item_type='industry_v1:crew_milestone' AND x.status IN ('scheduled','in_progress','blocked')) OR
      (x.item_type='construction_crew_dispatch_v1' AND x.status IN ('scheduled','acknowledged','blocked')) OR
      (x.item_type='industry_v1:closeout' AND x.status='open') OR
      (x.item_type='industry_v1:warranty' AND x.status IN ('reported','scheduled')) OR
      (x.item_type='construction_field_punch_v1' AND x.status IN ('open','ready','rework'))))
    OR (x.item_type='industry_v1:inspection' AND x.status='scheduled' AND EXISTS(
      SELECT 1 FROM module_workflow_items p WHERE p.id::text=x.data->>'permitId' AND p.tenant_id=x.tenant_id AND p.module_slug=x.module_slug
       AND p.item_type='industry_v1:permit' AND p.deleted_at IS NULL AND p.data->>'projectId'=${s.projectId})))
  ORDER BY x.item_type,x.id LIMIT 201`);
 if(result.rows.length>200)throw new Rejected(409,'This project exceeds the complete hold-review limit. Review its native commitments separately.');
 const current={id:job.id,title:job.title,status:job.status,version:job.version,targetDate:String(job.data.targetDate??''),commitments:result.rows};
 return {job,current,sha256:hash(JSON.stringify(current))};
}
function receipt(row:Row,s:Scope){
 const d=row.data;if(typeof d.payload!=='string'||hash(d.payload)!==d.sha256)throw stale();
 const value=JSON.parse(d.payload);
 if(value.projectId!==s.projectId||value.projectId!==d.projectId||value.actorId!==row.createdByUserId||value.requestId!==d.requestId||value.commitmentsChanged!==false)throw stale();
 return {id:row.id,recordedAt:row.createdAt.toISOString(),...value};
}
export function registerConstructionProjectHold(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess];
 const eligible=(r:FastifyRequest)=>manager(r)&&!(r as unknown as {tenantContext:{viaPlatformRole:boolean}}).tenantContext.viaPlatformRole;
 const noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 app.get(url,{onRequest:noStore,preHandler:read},async(r,reply)=>{
  if(!eligible(r))return reject(reply,gone());const p=path.safeParse(r.params);if(!p.success||!empty.safeParse(r.query).success)return reply.code(400).send({error:'Check the exact project.'});
  const s=scope(r,p.data.projectId);
  try{return await db.transaction(async tx=>{
   await lock(tx,s);const state=await review(tx,s);
   const previous=await tx.select().from(items).where(and(within(s),eq(items.itemType,kind),sql`${items.data}->>'projectId'=${s.projectId}`)).orderBy(sql`${items.createdAt} DESC`,items.id).limit(11);
   return {current:state.current,sha256:state.sha256,history:previous.slice(0,10).map(row=>receipt(row,s)),historyHasMore:previous.length>10};
  });}catch(e){return reject(reply,e);}
 });
 app.post(url,{onRequest:noStore,preHandler:write,bodyLimit:4096},async(r,reply)=>{
  if(!eligible(r))return reject(reply,gone());const p=path.safeParse(r.params),b=command.safeParse(r.body);
  if(!p.success||!b.success||!empty.safeParse(r.query).success)return reply.code(400).send({error:'Check the reviewed project action.'});
  const s=scope(r,p.data.projectId),c=b.data,inputSha256=hash(JSON.stringify({projectId:s.projectId,...c}));
  try{
   const result=await db.transaction(async tx=>{
    await lock(tx,s);await readProject(tx,s);
    const [prior]=await tx.select().from(items).where(and(within(s),eq(items.itemType,kind),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(1);
    if(prior){if(prior.createdByUserId!==s.actorId||prior.data.inputSha256!==inputSha256)throw stale();return {receipt:receipt(prior,s),replayed:true};}
    const state=await review(tx,s),before=state.job.status,after=c.action==='hold'?'on_hold':'active';
    if(state.job.version!==c.expectedVersion||state.sha256!==c.expectedSha256||before!==(c.action==='hold'?'active':'on_hold'))throw stale();
    const [changed]=await tx.update(items).set({status:after,version:state.job.version+1,updatedAt:new Date()})
     .where(and(within(s),eq(items.id,state.job.id),eq(items.version,state.job.version),eq(items.status,before))).returning();
    if(!changed)throw stale();
    const value={projectId:s.projectId,actorId:s.actorId,requestId:c.requestId,before,after,previousVersion:state.job.version,nextVersion:changed.version,
     reason:c.reason,reviewSha256:state.sha256,commitments:state.current.commitments,commitmentsChanged:false};
    const payload=JSON.stringify(value);
    const [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,status:'recorded',title:'Reviewed internal project '+c.action,createdByUserId:s.actorId,
     data:{projectId:s.projectId,requestId:c.requestId,payload,sha256:hash(payload),inputSha256}}).returning();
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:'industry_v1:project',entityId:s.projectId,
     action:'permit_project_'+c.action+'_reviewed',metadata:{version:changed.version,receiptId:saved.id}});
    return {receipt:receipt(saved,s),replayed:false};
   });
   return reply.code(result.replayed?200:201).send(result);
  }catch(e){return reject(reply,e);}
 });
}
