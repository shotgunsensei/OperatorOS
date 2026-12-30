import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {constructionContract} from '../lib/industry/construction.js';
const slug='permit-warranty',kind='construction_issued_permit_condition_v1',event='construction_issued_permit_condition_event_v1';
const path='/v1/modules/'+slug+'/projects/:projectId/permits/:permitId/conditions';
const uuid=z.string().uuid(),version=z.number().int().positive(),text=(min:number,max:number)=>z.string().trim().min(min).max(max),date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
const params=z.object({projectId:uuid,permitId:uuid}).strict(),base=z.object({requestId:uuid,expectedPermitVersion:version}),existing=base.extend({conditionId:uuid,expectedVersion:version,expectedCloseoutVersion:version});
const command=z.discriminatedUnion('action',[
 base.extend({action:z.literal('create'),title:text(2,140),sourceReference:text(3,180),statedCondition:text(4,550),dueOn:date,internalInstruction:text(4,250),confirmedActualCondition:z.literal(true)}).strict(),
 existing.extend({action:z.literal('record'),observedOn:date,evidenceReference:text(3,180),note:text(4,400),confirmedActualEvidence:z.literal(true)}).strict(),
 existing.extend({action:z.literal('review'),decision:z.enum(['accept','return']),note:text(4,350),confirmedInternalOnly:z.literal(true)}).strict()
]);
type Command=z.infer<typeof command>;type Row=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Scope={tenantId:string;actorId:string;projectId:string;permitId:string};
const tenant=(s:Scope,k:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const local=(s:Scope,k:string)=>and(tenant(s,k),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'permitId'=${s.permitId}`);
const closeout=(s:Scope,id:string)=>and(tenant(s,'industry_v1:closeout'),eq(items.id,id),sql`${items.data}->>'projectId'=${s.projectId}`);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),norm=(v:string)=>v.trim().toLowerCase(),today=()=>new Date().toISOString().slice(0,10);
class Refused extends Error{}
async function managerScope(tx:Tx,s:Scope){const q=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(q.rows.length!==1||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw new Refused('Current project manager unavailable.');
 const [job]=await tx.select().from(items).where(and(tenant(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1),[permit]=await tx.select().from(items).where(and(tenant(s,'industry_v1:permit'),eq(items.id,s.permitId),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);if(!job||!permit)throw new Refused('Current issued permit unavailable.');return {job,permit};}
function sourceHash(r:Row){return hash({title:r.title,projectId:r.data.projectId,permitId:r.data.permitId,permitVersion:r.data.permitVersion,sourceReference:r.data.sourceReference,statedCondition:r.data.statedCondition,dueOn:r.data.dueOn,internalInstruction:r.data.internalInstruction,closeoutId:r.data.closeoutId});}
function receipt(r:Row,s:Scope){const raw=r.data.payload;if(typeof raw!=='string'||createHash('sha256').update(raw).digest('hex')!==r.data.sha256||r.version!==1)throw new Refused('Stored condition history invalid.');const f=JSON.parse(raw);if(f.projectId!==s.projectId||f.permitId!==s.permitId||f.actorId!==r.createdByUserId||f.requestId!==r.data.requestId||f.conditionId!==r.data.conditionId||f.command?.action!==r.status)throw new Refused('Stored condition history invalid.');return {id:r.id,at:r.createdAt.toISOString(),...f,requestId:f.actorId===s.actorId?f.requestId:null,command:{...f.command,requestId:f.actorId===s.actorId?f.requestId:null}};}
async function context(tx:Tx,s:Scope){const {job,permit}=await managerScope(tx,s),rows=await tx.select().from(items).where(local(s,kind)).orderBy(items.createdAt,items.id).limit(61),events=await tx.select().from(items).where(local(s,event)).orderBy(items.createdAt,items.id).limit(241);if(rows.length>60||events.length>240)throw new Refused('Permit condition history limit reached.');
 const conditions=[];for(const r of rows){if(sourceHash(r)!==r.data.sourceSha256||typeof r.data.closeoutId!=='string')throw new Refused('Stored permit condition source invalid.');const [native]=await tx.select().from(items).where(closeout(s,r.data.closeoutId)).limit(1);if(!native)throw new Refused('Linked native turnover requirement unavailable.');conditions.push({row:r,native,history:events.filter(e=>e.data.conditionId===r.id).map(e=>receipt(e,s))});}
 return {job,permit,conditions,events};}
function view(s:Scope,b:Awaited<ReturnType<typeof context>>){return {projectId:s.projectId,permitId:s.permitId,permitVersion:b.permit.version,canCreate:b.job.status==='active'&&b.permit.status==='issued',conditions:b.conditions.map(({row:r,native,history})=>({id:r.id,title:r.title,version:r.version,status:r.status,sourceReference:r.data.sourceReference,statedCondition:r.data.statedCondition,dueOn:r.data.dueOn,internalInstruction:r.data.internalInstruction,recordedEvidence:r.data.evidenceReference??null,observedOn:r.data.observedOn??null,recordNote:r.data.recordNote??null,reviewNote:r.data.reviewNote??null,closeoutId:native.id,closeoutVersion:native.version,closeoutStatus:native.status,canRecord:b.permit.version===r.data.permitVersion&&b.permit.status==='issued'&&native.status==='open'&&['open','returned'].includes(r.status),canReview:b.permit.version===r.data.permitVersion&&b.permit.status==='issued'&&native.status==='open'&&r.status==='recorded'&&r.data.recordedBy!==s.actorId,history}))};}
async function save(tx:Tx,s:Scope,c:Command){
 const b=await context(tx,s),binding=hash(c),prior=b.events.find(e=>e.data.requestId===c.requestId);if(prior){if(prior.createdByUserId!==s.actorId||prior.data.binding!==binding)throw new Refused('Original condition action changed.');return view(s,b);}
 if(b.permit.version!==c.expectedPermitVersion||b.permit.status!=='issued'||b.events.length>=240)throw new Refused('Current issued permit or condition history changed.');
 let row:Row,native:Row;
 if(c.action==='create'){
  if(b.job.status!=='active'||c.dueOn<today()||b.conditions.length>=60||b.conditions.some(e=>norm(String(e.row.data.sourceReference))===norm(c.sourceReference)&&norm(String(e.row.data.statedCondition))===norm(c.statedCondition)))throw new Refused('Use a distinct actual issued condition and a current internal due date on an active project.');
  const contract=constructionContract.closeout,data=contract.parse({projectId:s.projectId,due:c.dueOn,signedBy:'',note:'Internal permit condition follow-through: '+c.internalInstruction});contract.validateState({status:'open',data},undefined);
  [native]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:'industry_v1:closeout',title:'Permit condition: '+c.title,status:'open',createdByUserId:s.actorId,data}).returning();
  const fields={projectId:s.projectId,permitId:s.permitId,permitVersion:b.permit.version,sourceReference:c.sourceReference,statedCondition:c.statedCondition,dueOn:c.dueOn,internalInstruction:c.internalInstruction,closeoutId:native.id};
  const sourceSha256=hash({title:c.title,...fields});[row]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,title:c.title,status:'open',createdByUserId:s.actorId,data:{...fields,sourceSha256}}).returning();
  await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:native.itemType,entityId:native.id,action:'permit-warranty_industry_created',metadata:{moduleSlug:slug,status:'open'}});
 }else{
  const x=b.conditions.find(e=>e.row.id===c.conditionId);if(!x||x.row.version!==c.expectedVersion||x.native.version!==c.expectedCloseoutVersion||x.native.status!=='open'||x.row.data.permitVersion!==b.permit.version)throw new Refused('The exact condition or linked open native requirement changed.');const old=x.row;native=x.native;let status=old.status,data={...old.data};
  if(c.action==='record'&&['open','returned'].includes(status)){if(c.observedOn>today()||status==='returned'&&norm(String(old.data.evidenceReference))===norm(c.evidenceReference))throw new Refused('Record actual evidence and a distinct corrected reference when returned.');status='recorded';data={...data,recordedBy:s.actorId,evidenceReference:c.evidenceReference,observedOn:c.observedOn,recordNote:c.note};}
  else if(c.action==='review'&&status==='recorded'&&old.data.recordedBy!==s.actorId){
   status=c.decision==='accept'?'reviewed':'returned';data={...data,reviewedBy:s.actorId,reviewNote:c.note};
   if(c.decision==='accept'){const memo=[String(native.data.note??''),'Internal condition evidence reviewed: '+old.id+' (not authority acceptance).'].filter(Boolean).join('\\n');if(memo.length>550)throw new Refused('Native note limit exceeded; original evidence retained.');const contract=constructionContract.closeout,nd=contract.parse({...native.data,note:memo});contract.validateState({status:'open',data:nd},{status:'open',data:native.data});
    const [changed]=await tx.update(items).set({data:nd,version:native.version+1,updatedAt:new Date()}).where(and(closeout(s,native.id),eq(items.version,native.version),eq(items.status,'open'))).returning();if(!changed)throw new Refused('Current native requirement changed.');native=changed;
    await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:native.itemType,entityId:native.id,action:'permit-warranty_industry_updated',metadata:{moduleSlug:slug,status:'open'}});
   }
  }else throw new Refused('This condition is not available for that internal action.');
  [row]=await tx.update(items).set({status,data,version:old.version+1,updatedAt:new Date()}).where(and(local(s,kind),eq(items.id,old.id),eq(items.version,old.version),eq(items.status,old.status))).returning();if(!row)throw new Refused('Current condition changed.');
 }
 const f={projectId:s.projectId,permitId:s.permitId,actorId:s.actorId,conditionId:row.id,requestId:c.requestId,version:row.version,status:row.status,closeoutId:native.id,closeoutVersion:native.version,command:c},payload=JSON.stringify(f);
 const [r]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:event,status:c.action,title:'Internal issued permit condition action',createdByUserId:s.actorId,data:{projectId:s.projectId,permitId:s.permitId,conditionId:row.id,requestId:c.requestId,binding,payload,sha256:createHash('sha256').update(payload).digest('hex')}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:row.id,action:'permit_issued_condition_'+c.action,metadata:{projectId:s.projectId,permitId:s.permitId,eventId:r.id}});return view(s,await context(tx,s));}
export function registerConstructionPermitConditions(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess],noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 for(const method of ['GET','POST'] as const)app.route({method,url:path,onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:8192}:{}),handler:async(r,reply)=>{
  const a=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}},p=params.safeParse(r.params),c=method==='POST'?command.safeParse(r.body):undefined;if(!manager(r)||a.tenantContext.viaPlatformRole)return reply.code(404).send({error:'Internal issued permit conditions unavailable.'});if(!p.success||c?.success===false||!z.object({}).strict().safeParse(r.query).success)return reply.code(400).send({error:'Check exact actual permit condition action.'});
  const s={...p.data,tenantId:a.tenantContext.tenantId,actorId:a.user.id};try{return await db.transaction(async tx=>{await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);return c?.success?await save(tx,s,c.data):view(s,await context(tx,s));});}catch(e){if(e instanceof Refused)return reply.code(409).send({error:e.message});throw e;}
 }});
}
