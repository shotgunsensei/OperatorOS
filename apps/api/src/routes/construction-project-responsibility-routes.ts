import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
const slug='permit-warranty',kind='construction_project_responsibility_v1',path='/v1/modules/'+slug+'/projects/:projectId/responsibility',daily='/v1/modules/'+slug+'/project-responsibility-work';
const uuid=z.string().uuid(),base=z.object({requestId:uuid,expectedProjectVersion:z.number().int().positive(),previousId:uuid.nullable(),note:z.string().trim().min(4).max(400)});
const command=z.discriminatedUnion('action',[
 base.extend({action:z.literal('take'),confirmedInternalOnly:z.literal(true)}).strict(),
 base.extend({action:z.literal('recover'),expectedOwnerId:uuid,confirmedInternalOnly:z.literal(true)}).strict(),
 base.extend({action:z.literal('offer'),recipientId:uuid,confirmedInternalOnly:z.literal(true)}).strict(),
 base.extend({action:z.literal('respond'),decision:z.enum(['accept','decline']),confirmedInternalOnly:z.literal(true)}).strict(),
 base.extend({action:z.literal('withdraw')}).strict()
]);
type Command=z.infer<typeof command>;type Row=typeof items.$inferSelect;type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Scope={tenantId:string;actorId:string;projectId:string};
const tenant=(s:Pick<Scope,'tenantId'>,k:string)=>and(eq(items.tenantId,s.tenantId),eq(items.moduleSlug,slug),eq(items.itemType,k),isNull(items.deletedAt));
const local=(s:Scope)=>and(tenant(s,kind),sql`${items.data}->>'projectId'=${s.projectId}`);
const lock=(tx:Tx,s:Pick<Scope,'tenantId'>)=>tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenantId+':'+slug},0))`);
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
class Refused extends Error{}
async function managerMember(tx:Tx,s:Pick<Scope,'tenantId'>,userId:string){
 const q=await tx.execute<{role:string;name:string;membershipId:string}>(sql`SELECT roster.role,u.name,roster.id AS "membershipId" FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.user_id=${userId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF roster,u`);
 if(q.rows.length!==1)return null;const access=await resolveTenantModuleAccess(userId,s.tenantId,slug,{requireTenantGrants:true});if(!access.hasAccess||access.viaPlatformRole||!(access.accessLevel==='manager'||access.accessLevel==='user'&&['owner','admin'].includes(q.rows[0].role)))return null;return q.rows[0];
}
const person=z.object({id:uuid,membershipId:uuid,name:z.string().min(1).max(240)}).strict();
type Person=z.infer<typeof person>;
const facts=z.object({projectId:uuid,actor:person,recipient:person.nullable(),command}).strict();
function history(rows:Row[],s:Scope){
 if(rows.length>60)throw new Refused('Project responsibility history limit reached.');
 const all=rows.map(r=>{let f;try{f=facts.parse(JSON.parse(String(r.data.payload)));}catch{throw new Refused('Stored responsibility history is invalid.');}if(hash(f)!==r.data.sha256||r.version!==1||r.createdByUserId!==f.actor.id||f.projectId!==s.projectId||r.data.requestId!==f.command.requestId||r.status!==f.command.action)throw new Refused('Stored responsibility history is invalid.');return {id:r.id,at:r.createdAt.toISOString(),f};});
 const chain:typeof all=[];while(chain.length<all.length){const next=all.filter(e=>e.f.command.previousId===(chain.at(-1)?.id??null));if(next.length!==1||chain.includes(next[0]))throw new Refused('Stored responsibility sequence is invalid.');chain.push(next[0]);}
 if(new Set(chain.map(e=>e.f.command.requestId)).size!==chain.length)throw new Refused('Stored responsibility request duplicated.');
 let owner:Person|null=null,offer:Person|null=null;
 const same=(p:Person|null,q:Person)=>p?.id===q.id&&p.membershipId===q.membershipId;
 for(const e of chain){const {actor,recipient,command:c}=e.f;
  if(c.action==='take'){if(owner||offer||recipient)throw new Refused('Stored responsibility history is invalid.');owner=actor;}
  else if(c.action==='recover'){if(!owner||owner.id!==c.expectedOwnerId||same(owner,actor)||recipient)throw new Refused('Stored responsibility recovery is invalid.');owner=actor;offer=null;}
  else if(c.action==='offer'){if(!same(owner,actor)||offer||!recipient||recipient.id!==c.recipientId||recipient.id===actor.id)throw new Refused('Stored responsibility offer invalid.');offer=recipient;}
  else if(c.action==='respond'){if(!same(offer,actor)||recipient)throw new Refused('Stored responsibility response invalid.');if(c.decision==='accept')owner=actor;offer=null;}
  else{if(!same(owner,actor)||!offer||recipient)throw new Refused('Stored responsibility withdrawal invalid.');offer=null;}
 }
 return {chain,owner,offer};
}
async function context(tx:Tx,s:Scope,withRoster=false){
 const actor=await managerMember(tx,s,s.actorId);if(!actor)throw new Refused('Current project manager scope unavailable.');const [project]=await tx.select().from(items).where(and(tenant(s,'industry_v1:project'),eq(items.id,s.projectId))).limit(1);if(!project)throw new Refused('Current project unavailable.');
 const h=history(await tx.select().from(items).where(local(s)).limit(61),s),ownerMember=h.owner?await managerMember(tx,s,h.owner.id):null,offerMember=h.offer?await managerMember(tx,s,h.offer.id):null;
 const ownerCurrent=!!ownerMember&&ownerMember.membershipId===h.owner?.membershipId,offerCurrent=!!offerMember&&offerMember.membershipId===h.offer?.membershipId,own=ownerCurrent&&h.owner?.id===s.actorId,offered=offerCurrent&&h.offer?.id===s.actorId;
 const candidates:Person[]=[];
 if(withRoster&&own&&!h.offer){const q=await tx.execute<{id:string}>(sql`SELECT roster.user_id AS id FROM tenant_users roster JOIN users u ON u.id=roster.user_id WHERE roster.tenant_id=${s.tenantId} AND roster.role IN ('owner','admin','member') AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' AND roster.user_id<>${s.actorId} ORDER BY u.name,u.id LIMIT 101`);if(q.rows.length>100)throw new Refused('Current manager roster exceeds supported review limit.');for(const r of q.rows){const m=await managerMember(tx,s,r.id);if(m)candidates.push({id:r.id,membershipId:m.membershipId,name:m.name});}}
 return {project,actor:{id:s.actorId,membershipId:actor.membershipId,name:actor.name},...h,ownerCurrent,offerCurrent,candidates,canTake:!h.owner,canRecover:!!h.owner&&!ownerCurrent,canOffer:!!own&&!h.offer,canRespond:!!offered&&ownerCurrent,canWithdraw:!!own&&!!h.offer};
}
function view(s:Scope,b:Awaited<ReturnType<typeof context>>){return {projectId:s.projectId,projectVersion:b.project.version,projectTitle:b.project.title,nativeLead:b.project.data.owner,owner:b.owner,offer:b.offer,ownerCurrent:b.ownerCurrent,offerCurrent:b.offerCurrent,candidates:b.candidates,canTake:b.canTake,canRecover:b.canRecover,canOffer:b.canOffer,canRespond:b.canRespond,canWithdraw:b.canWithdraw,history:b.chain.map(e=>({id:e.id,at:e.at,own:e.f.actor.id===s.actorId,actorName:e.f.actor.name,recipientName:e.f.recipient?.name??null,command:{...e.f.command,requestId:e.f.actor.id===s.actorId?e.f.command.requestId:null}}))};}
async function save(tx:Tx,s:Scope,c:Command){const b=await context(tx,s,true),prior=b.chain.find(e=>e.f.command.requestId===c.requestId);if(prior){if(prior.f.actor.id!==s.actorId||prior.f.actor.membershipId!==b.actor.membershipId||hash(prior.f.command)!==hash(c))throw new Refused('Original responsibility action changed.');return view(s,b);}
 if(b.project.version!==c.expectedProjectVersion||c.previousId!==(b.chain.at(-1)?.id??null)||b.chain.length>=60||!(c.action==='take'?b.canTake:c.action==='recover'?b.canRecover:c.action==='offer'?b.canOffer:c.action==='respond'?b.canRespond:b.canWithdraw))throw new Refused('Current project or internal responsibility action changed.');
 let recipient:Person|null=null;if(c.action==='offer'){recipient=b.candidates.find(r=>r.id===c.recipientId)??null;if(!recipient)throw new Refused('Choose an exact current eligible manager.');}if(c.action==='recover'&&b.owner?.id!==c.expectedOwnerId)throw new Refused('The original unavailable manager changed.');
 const f={projectId:s.projectId,actor:b.actor,recipient,command:c},[r]=await tx.insert(items).values({tenantId:s.tenantId,moduleSlug:slug,itemType:kind,status:c.action,title:'Internal project responsibility action',createdByUserId:s.actorId,data:{projectId:s.projectId,requestId:c.requestId,payload:JSON.stringify(f),sha256:hash(f)}}).returning({id:items.id});
 await tx.insert(activityFeed).values({tenantId:s.tenantId,userId:s.actorId,entityType:kind,entityId:r.id,action:'permit_project_responsibility_'+c.action,metadata:{projectId:s.projectId}});return view(s,await context(tx,s,true));}
export function registerConstructionProjectResponsibility(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const read=[requireTenantMember,requireTenantModuleAccess(slug)],write=[...read,requireTenantModuleWriteAccess],noStore=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const actor=(r:FastifyRequest)=>r as FastifyRequest&{tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string}},valid=(r:FastifyRequest)=>manager(r)&&!actor(r).tenantContext.viaPlatformRole;
 app.get(daily,{onRequest:noStore,preHandler:read},async(r,reply)=>{
  if(!valid(r))return reply.code(404).send({error:'Project responsibility work unavailable.'});if(!z.object({}).strict().safeParse(r.query).success)return reply.code(400).send({error:'Check project responsibility request.'});const a=actor(r),root={tenantId:a.tenantContext.tenantId,actorId:a.user.id};
  try{return await db.transaction(async tx=>{await lock(tx,root);if(!await managerMember(tx,root,root.actorId))throw new Refused('Current project manager scope unavailable.');
   const projects=await tx.select({id:items.id}).from(items).where(tenant(root,'industry_v1:project')).orderBy(items.title,items.id).limit(101),rows=[];let withheld=0;
   for(const p of projects.slice(0,100))try{const s={...root,projectId:p.id},b=await context(tx,s);rows.push({projectId:p.id,title:b.project.title,targetDate:b.project.data.targetDate,status:b.project.status,ownerName:b.ownerCurrent?b.owner?.name??null:null,stage:b.canTake?'unassigned':b.canRecover?'manager_unavailable':b.canRespond?'awaiting_my_response':b.owner?.id===root.actorId?'my_responsibility':'other_manager'});}catch(e){if(!(e instanceof Refused))throw e;withheld++;}
   return {rows,truncated:projects.length>100,withheld};});}catch(e){if(e instanceof Refused)return reply.code(409).send({error:e.message});throw e;}
 });
 for(const method of ['GET','POST'] as const)app.route({method,url:path,onRequest:noStore,preHandler:method==='GET'?read:write,...(method==='POST'?{bodyLimit:4096}:{}),handler:async(r,reply)=>{
  if(!valid(r))return reply.code(404).send({error:'Project responsibility unavailable.'});const a=actor(r),p=z.object({projectId:uuid}).strict().safeParse(r.params),c=method==='POST'?command.safeParse(r.body):undefined;if(!p.success||c?.success===false||!z.object({}).strict().safeParse(r.query).success)return reply.code(400).send({error:'Check internal project responsibility action.'});
  const s={tenantId:a.tenantContext.tenantId,actorId:a.user.id,projectId:p.data.projectId};try{return await db.transaction(async tx=>{await lock(tx,s);return c?.success?await save(tx,s,c.data):view(s,await context(tx,s,true));});}catch(e){if(e instanceof Refused)return reply.code(409).send({error:e.message});throw e;}
 }});
}
