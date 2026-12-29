import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
const slug='permit-warranty',kind='construction_warranty_contact_work_v1';
const path='/v1/modules/'+slug+'/projects/:projectId/warranty/:claimId/contact-work',daily='/v1/modules/'+slug+'/warranty-contact-work';
const uuid=z.string().uuid(),date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v;});
const source=z.object({projectId:uuid,claimId:uuid}).strict(),base=z.object({requestId:uuid,expectedClaimVersion:z.number().int().positive(),previousId:uuid.nullable()});
const text=(min:number,max:number)=>z.string().trim().min(min).max(max);
const command=z.discriminatedUnion('action',[
 base.extend({action:z.literal('plan'),nextOn:date,reason:text(4,300)}).strict(),
 base.extend({action:z.literal('record'),occurredOn:date,channel:z.enum(['phone','email','in_person','other']),outcome:z.enum(['connected','no_response','message_left','unable_to_contact','declined_contact']),reference:text(3,160),note:text(4,350),nextOn:date.nullable(),confirmedRecordedOnly:z.literal(true)}).strict(),
 base.extend({action:z.literal('finish'),reason:text(6,300),confirmedInternalOnly:z.literal(true)}).strict()
]);
type Command=z.infer<typeof command>;type Row=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;actorId:string;projectId:string;claimId:string};
const today=()=>new Date().toISOString().slice(0,10),hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),norm=(v:string)=>v.trim().toLowerCase();
const tenant=(s:Pick<Scope,'tenantId'>,k:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const local=(s:Scope)=>and(tenant(s,kind),sql`${items.data}->>'projectId'=${s.projectId}`,sql`${items.data}->>'claimId'=${s.claimId}`);
const lock=(tx:Tx,s:Pick<Scope,'tenantId'>)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
class Refused extends Error{}
async function verifyManager(tx:Tx,s:Pick<Scope,'tenantId'|'actorId'>){
 const q=await tx.execute<{role:string}>(sql`SELECT roster.role FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${s.actorId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 const access=await resolveTenantModuleAccess(s.actorId,s.tenantId,slug,{requireTenantGrants:true});if(q.rows.length!==1||!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))throw new Refused('Current manager scope unavailable.');
}
const facts=z.object({tenantId:uuid,projectId:uuid,claimId:uuid,actorId:uuid,command}).strict();
function history(rows:Row[],s:Scope){if(rows.length>50)throw new Refused('This callback reached its internal follow-up history limit.');const all=rows.map(r=>{
 let f;try{f=facts.parse(JSON.parse(String(r.data.payload)));}catch{throw new Refused('Stored contact history is invalid.');}
 if(hash(f)!==r.data.sha256||r.createdByUserId!==f.actorId||f.tenantId!==s.tenantId||f.projectId!==s.projectId||f.claimId!==s.claimId||r.data.requestId!==f.command.requestId||r.status!==f.command.action||r.version!==1)throw new Refused('Stored contact history is invalid.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw new Refused('Stored contact sequence is invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw new Refused('Stored contact requests are duplicated.');
 let nextOn:string|null=null;const references=new Set<string>();
 for(const e of chain){const c=e.f.command;if(c.action==='plan')nextOn=c.nextOn;else if(c.action==='record'){if(references.has(norm(c.reference))||c.occurredOn>e.at.slice(0,10)||c.nextOn!==null&&c.nextOn<c.occurredOn)throw new Refused('Stored contact observation is invalid.');references.add(norm(c.reference));nextOn=c.nextOn;}else{if(nextOn===null)throw new Refused('Stored contact closure is invalid.');nextOn=null;}}
 return {chain,nextOn,references};
}
async function context(tx:Tx,s:Scope){const [job]=await tx.select().from(items).where(and(tenant(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1),[claim]=await tx.select().from(items).where(and(tenant(s,'industry_v1:warranty'),eq(items.id,s.claimId),sql`${items.data}->>'projectId'=${s.projectId}`)).limit(1);if(!job||!claim)throw new Refused('Current callback unavailable.');
 const h=history(await tx.select().from(items).where(local(s)).limit(51),s);return {job,claim,...h};}
function view(s:Scope,b:Awaited<ReturnType<typeof context>>){return {projectId:s.projectId,claimId:s.claimId,claimVersion:b.claim.version,status:b.claim.status,canWrite:['reported','scheduled'].includes(b.claim.status),nextOn:b.nextOn,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actorId===s.actorId,command:{...e.f.command,requestId:e.f.actorId===s.actorId?e.f.command.requestId:null}}))};}
async function save(tx:Tx,s:Scope,c:Command){const b=await context(tx,s),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);
 if(prior){if(prior.f.actorId!==s.actorId||hash(prior.f.command)!==hash(c))throw new Refused('Original contact log action changed.');return view(s,b);}
 if(b.claim.version!==c.expectedClaimVersion||!['reported','scheduled'].includes(b.claim.status)||b.chain.length>=50||c.previousId!==(b.chain.at(-1)?.id??null))throw new Refused('The current claim or follow-up action changed.');
 if(c.action==='plan'&&c.nextOn<today())throw new Refused('Use a current or future internal follow-up date.');
 if(c.action==='record'){
  if(c.occurredOn>today()||c.occurredOn<String(b.claim.data.reported)||b.references.has(norm(c.reference))||c.nextOn!==null&&c.nextOn<today())throw new Refused('Record an actual contact attempt on or after the report date with a distinct reference and current follow-up.');
  if(['no_response','message_left','unable_to_contact'].includes(c.outcome)&&c.nextOn===null)throw new Refused('Record the next internal follow-up date when contact is still outstanding.');
 }else if(c.action==='finish'&&b.nextOn===null)throw new Refused('No internal contact follow-up is open.');
 const f={tenantId:s.tenantId,projectId:s.projectId,claimId:s.claimId,actorId:s.actorId,command:c},[saved]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,status:c.action,title:'Private callback contact follow-up',createdByUserId:s.actorId,data:{projectId:s.projectId,claimId:s.claimId,requestId:c.requestId,previousId:c.previousId,payload:JSON.stringify(f),sha256:hash(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:saved.id,action:'permit_warranty_contact_'+c.action,metadata:{projectId:s.projectId,claimId:s.claimId}});return view(s,await context(tx,s));}
export function registerConstructionWarrantyContactWork(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess],noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const actor=(r:FastifyRequest)=>r as FastifyRequest&{tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}};
 const valid=(r:FastifyRequest)=>manager(r)&&!actor(r).tenantContext.viaPlatformRole;
 app.get(daily,{onRequest:noStore,preHandler:read},async(r,reply)=>{if(!valid(r))return reply.code(404).send({error:'Internal contact follow-up unavailable.'});if(!z.object({}).strict().safeParse(r.query).success)return reply.code(400).send({error:'Check contact queue request.'});
  const a=actor(r),s={tenantId:a.tenantContext.tenantId,actorId:a.user.id};try{return await db.transaction(async tx=>{await lock(tx,s);await verifyManager(tx,s);
   const q=await tx.execute<{projectId:string;claimId:string}>(sql`SELECT DISTINCT e.data->>'projectId' AS "projectId",e.data->>'claimId' AS "claimId" FROM module_workflow_items e JOIN module_workflow_items c ON c.id::text=e.data->>'claimId' AND c.tenant_id=e.tenant_id AND c.module_slug=e.module_slug AND c.item_type='industry_v1:warranty' AND c.deleted_at IS NULL AND c.status IN ('reported','scheduled') AND c.data->>'projectId'=e.data->>'projectId' WHERE e.tenant_id=${s.tenantId} AND e.module_slug=${slug} AND e.item_type=${kind} AND e.deleted_at IS NULL ORDER BY "projectId","claimId" LIMIT 101`);
   const rows=[];let withheld=0;for(const x of q.rows.slice(0,100))try{const b=await context(tx,{...s,...x});if(b.nextOn)rows.push({projectId:x.projectId,projectTitle:b.job.title,claimId:x.claimId,claimTitle:b.claim.title,claimVersion:b.claim.version,nextOn:b.nextOn});}catch(e){if(!(e instanceof Refused))throw e;withheld++;}
   return {rows:rows.sort((a,b)=>a.nextOn.localeCompare(b.nextOn)||a.claimId.localeCompare(b.claimId)),truncated:q.rows.length>100,withheld};});}catch(e){if(e instanceof Refused)return reply.code(409).send({error:e.message});throw e;}});
 for(const method of ['GET','POST'] as const)app.route({method,url:path,onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
  if(!valid(r))return reply.code(404).send({error:'Internal contact follow-up unavailable.'});const p=source.safeParse(r.params),c=method==='POST'?command.safeParse(r.body):undefined;if(!p.success||c?.success===false||!z.object({}).strict().safeParse(r.query).success)return reply.code(400).send({error:'Check the actual contact follow-up action.'});
  const a=actor(r),s={tenantId:a.tenantContext.tenantId,actorId:a.user.id,...p.data};try{return await db.transaction(async tx=>{await lock(tx,s);await verifyManager(tx,s);return c?.success?await save(tx,s,c.data):view(s,await context(tx,s));});}catch(e){if(e instanceof Refused)return reply.code(409).send({error:e.message});throw e;}
 }});
}
