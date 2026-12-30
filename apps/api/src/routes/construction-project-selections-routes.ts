import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {constructionContract} from '../lib/industry/construction.js';
const slug='permit-warranty',kind='construction_project_selection_v1',eventType='construction_project_selection_event_v1';
const path='/v1/modules/'+slug+'/projects/:projectId/selections';
const uuid=z.string().uuid(),version=z.number().int().positive(),text=(min:number,max:number)=>z.string().trim().min(min).max(max),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
const base=z.object({requestId:uuid,expectedProjectVersion:version}),existing=base.extend({selectionId:uuid,expectedVersion:version});
const command=z.discriminatedUnion('action',[
 base.extend({action:z.literal('create'),title:text(2,140),area:text(2,140),dueOn:day,options:z.array(text(2,100)).min(2).max(8)}).strict(),
 existing.extend({action:z.literal('record'),selected:text(2,100),decidedOn:day,reference:text(3,160),receivedFrom:text(2,120),note:text(4,300),confirmedReceived:z.literal(true)}).strict(),
 existing.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:text(4,300)}).strict(),
 existing.extend({action:z.literal('plan'),title:text(2,160),crew:text(2,120),workArea:text(2,180),start:day,due:day,confirmedInternalPlan:z.literal(true)}).strict(),
 existing.extend({action:z.literal('withdraw'),note:text(4,300)}).strict()
]);
type Command=z.infer<typeof command>;
type Row=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;projectId:string;actorId:string};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const scope=(s:Scope,k:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const jobScope=(s:Scope,k:string)=>and(scope(s,k),sql`${items.data}->>'projectId'=${s.projectId}`);
const norm=(v:string)=>v.trim().toLowerCase(),today=()=>new Date().toISOString().slice(0,10);
class Refused extends Error{}
async function verifyManager(tx:Tx,s:Scope){
 const q=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 const m=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(q.rows.length!==1||!m.hasAccess||m.viaPlatformRole||!(m.accessLevel==='manager'||m.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw new Refused('Current project manager access unavailable.');
}
function receipt(r:Row,s:Scope){const raw=r.data.payload;if(typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==r.data.sha256||r.version!==1)throw new Refused('Stored selection history is inconsistent.');const f=JSON.parse(raw);
 if(f.projectId!==s.projectId||f.actorId!==r.createdByUserId||f.requestId!==r.data.requestId||f.selectionId!==r.data.selectionId||f.command?.action!==r.status)throw new Refused('Stored selection history is inconsistent.');return {id:r.id,at:r.createdAt.toISOString(),...f,requestId:f.actorId===s.actorId?f.requestId:null,command:{...f.command,requestId:f.actorId===s.actorId?f.requestId:null}};}
function expose(r:Row,s:Scope){const d=r.data;let options:string[];try{options=JSON.parse(String(d.options));}catch{throw new Refused('Stored selection options are inconsistent.');}
 if(!Array.isArray(options)||options.length<2||options.length>8||options.some(v=>typeof v!=='string')||d.optionsSha256!==hash(options)||new Set(options.map(norm)).size!==options.length)throw new Refused('Stored selection options are inconsistent.');
 return {id:r.id,title:r.title,version:r.version,status:r.status,area:d.area,dueOn:d.dueOn,options,selected:d.selected??null,reference:d.reference??null,receivedFrom:d.receivedFrom??null,decidedOn:d.decidedOn??null,note:d.note??null,reviewNote:d.reviewNote??null,milestoneId:d.milestoneId??null,canReview:r.status==='received'&&d.recordedBy!==s.actorId};
}
async function project(tx:Tx,s:Scope){const [job]=await tx.select().from(items).where(and(scope(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);if(!job)throw new Refused('Current project unavailable.');return job;}
const lock=(tx:Tx,s:Scope)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
async function read(tx:Tx,s:Scope){const evidenceLimit=500;const job=await project(tx,s),rows=await tx.select().from(items).where(jobScope(s,kind)).orderBy(items.createdAt,items.id).limit(101),events=await tx.select().from(items).where(jobScope(s,eventType)).orderBy(items.createdAt,items.id).limit(evidenceLimit+1);if(rows.length>100||events.length>evidenceLimit)throw new Refused('The project selection history limit was reached.');return {projectId:s.projectId,projectVersion:job.version,projectActive:job.status==='active',selections:rows.map(r=>({...expose(r,s),history:events.filter(e=>e.data.selectionId===r.id).map(e=>receipt(e,s))}))};}
async function write(tx:Tx,s:Scope,c:Command){
 const job=await project(tx,s),binding=hash(c),prior=await tx.select().from(items).where(and(scope(s,eventType),sql`${items.data}->>'requestId'=${c.requestId}`)).limit(2);
 if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==s.actorId||prior[0].data.projectId!==s.projectId||prior[0].data.binding!==binding)throw new Refused('Original project selection request changed.');return {receipt:receipt(prior[0],s),replayed:true};}
 if(job.version!==c.expectedProjectVersion||job.status!=='active')throw new Refused('The exact active project changed.');
 const events=await tx.select({id:items.id}).from(items).where(jobScope(s,eventType)).limit(500);if(events.length>=500)throw new Refused('The project selection history limit was reached.');
 let saved:Row,milestoneId:string|null=null;
 if(c.action==='create'){
  if(c.dueOn<today()||new Set(c.options.map(norm)).size!==c.options.length)throw new Refused('Choose distinct actual options and a current internal due date.');
  const rows=await tx.select().from(items).where(jobScope(s,kind)).limit(100);if(rows.length>=100||rows.some(r=>r.status!=='withdrawn'&&norm(r.title)===norm(c.title)&&norm(String(r.data.area))===norm(c.area)))throw new Refused('A current selection already uses this title and area, or the register is full.');
  [saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title:c.title,status:'open',createdByUserId:s.actorId,data:{projectId:s.projectId,area:c.area,dueOn:c.dueOn,options:JSON.stringify(c.options),optionsSha256:hash(c.options)}}).returning();
 }else{
  const [old]=await tx.select().from(items).where(and(jobScope(s,kind),eq(items.id,c.selectionId))).limit(1);
  if(!old||old.version!==c.expectedVersion)throw new Refused('The exact selection changed.');const v=expose(old,s);let status=old.status,data={...old.data};
  if(c.action==='record'&&['open','returned'].includes(status)){if(!v.options.includes(c.selected)||c.decidedOn>today()||status==='returned'&&norm(String(old.data.reference))===norm(c.reference))throw new Refused('Choose an actual listed option and a distinct received reference for a correction.');status='received';data={...data,selected:c.selected,decidedOn:c.decidedOn,reference:c.reference,receivedFrom:c.receivedFrom,note:c.note,recordedBy:s.actorId};}
  else if(c.action==='review'&&v.canReview){status=c.decision==='accept'?'reviewed':'returned';data={...data,reviewedBy:s.actorId,reviewNote:c.note};}
  else if(c.action==='plan'&&status==='reviewed'){
   if(c.start<today()||c.due<c.start||c.due>String(job.data.targetDate))throw new Refused('Choose an internal scheduled interval within the current project target.');
   const contract=constructionContract.crew_milestone;let native:ReturnType<typeof contract.parse>;try{native=contract.parse({projectId:s.projectId,crew:c.crew,workArea:c.workArea,start:c.start,due:c.due,blocker:'',completed:'',completionNote:'',proofRef:''});contract.validateState({status:'scheduled',data:native},undefined);}catch{throw new Refused('Check the actual planned crew milestone.');}
   const title=c.title+' — '+String(v.selected);if(title.length>160)throw new Refused('Use a shorter milestone title.');
   const [made]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:crew_milestone',title,status:'scheduled',data:native,createdByUserId:s.actorId}).returning();milestoneId=made.id;status='planned';data={...data,milestoneId};
   await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:made.itemType,entityId:made.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'scheduled'}});
  }else if(c.action==='withdraw'&&['open','returned','received'].includes(status)){status='withdrawn';data={...data,withdrawNote:c.note};}
  else throw new Refused('This selection is not available for that action.');
  [saved]=await tx.update(items).set({status,data,version:old.version+1,updatedAt:new Date()}).where(and(jobScope(s,kind),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,old.status))).returning();if(!saved)throw new Refused('The exact selection changed.');
 }
 const fact={projectId:s.projectId,actorId:s.actorId,requestId:c.requestId,selectionId:saved.id,version:saved.version,status:saved.status,milestoneId,command:c},payload=JSON.stringify(fact);
 const [event]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:eventType,status:c.action,title:'Internal selection action',createdByUserId:s.actorId,data:{projectId:s.projectId,selectionId:saved.id,requestId:c.requestId,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning();
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:saved.id,action:'permit_project_selection_'+c.action,metadata:{projectId:s.projectId,version:saved.version,eventId:event.id}});return {receipt:receipt(event,s),replayed:false};
}
export function registerConstructionProjectSelections(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const readAuth=[requireTenantMember,requireTenantModuleAccess(slug)],writeAuth=[...readAuth,requireTenantModuleWriteAccess],noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 for(const method of ['GET','POST'] as const)app.route({method,url:path,onRequest:noStore,preHandler:method==='GET'?readAuth:writeAuth,...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
  const a=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}},p=z.object({projectId:uuid}).strict().safeParse(r.params),c=method==='POST'?command.safeParse(r.body):undefined;
  if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Project selection desk unavailable.'});if(!p.success||c?.success===false||!z.object({}).strict().safeParse(r.query).success)return reply.code(400).send({error:'Check the actual project selection action.'});
  const s={tenantId:a.tenantContext.tenantId,actorId:a.user.id,projectId:p.data.projectId};try{return await db.transaction(async tx=>{await lock(tx,s);await verifyManager(tx,s);return c?.success?await write(tx,s,c.data):await read(tx,s);});}catch(e){if(e instanceof Refused)return reply.code(409).send({error:e.message});throw e;}
 }});
}
