import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {foodContract} from '../lib/industry/food.js';
const slug='food-truck-ops',base='/v1/modules/'+slug+'/industry-operations/crew-prep-brief/:stopId',kind='private_food_crew_prep_brief_v1';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const id=z.string().uuid(),version=z.number().int().min(1).max(2147483646),hash=z.string().regex(/^[a-f0-9]{64}$/);
const fields=z.object({stopVersion:version,previousRevision:z.number().int().min(0).max(2147483646),tasks:z.array(z.object({id,version}).strict()).min(1).max(12),extra:z.string().trim().max(400)}).strict();
const command=fields.extend({requestId:id,basis:hash,reviewed:z.literal(true)}).strict();
const receipt=z.object({stopId:id,requestId:id,actorId:id,membershipId:id,revision:version,basis:hash,inputHash:hash,instructions:z.string().min(1).max(1200)}).strict();
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope=(r:FastifyRequest)=>{const {tenantContext,user,authTokenFingerprint}=r as unknown as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string};authTokenFingerprint?:string};return {tenant:tenantContext.tenantId,actor:user.id,signed:!!authTokenFingerprint,platform:tenantContext.viaPlatformRole};};
type Scope=ReturnType<typeof scope>;
const privateRows=(s:Scope,type:string)=>[eq(items.tenantId,s.tenant),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+type),isNull(items.deletedAt)];
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const changed=()=>new Refusal(409,'The exact stop, source prep tasks or crew brief edition changed. Review current work again.');
const missing=()=>new Refusal(404,'The exact crew prep brief is unavailable.');
const refuse=(reply:FastifyReply,e:unknown)=>{if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});throw e;};
const oneLine=(v:unknown)=>String(v??'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim();
async function lockManager(tx:Tx,s:Scope){
 await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+s.tenant+':'+slug},0))`);
 const [m]=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,s.tenant),eq(tenantUsers.userId,s.actor),eq(users.status,'active'),isNull(users.deletedAt),inArray(tenantUsers.role,['owner','admin','member']))).limit(1).for('share');
 if(!m||!s.signed||s.platform)throw missing();const a=await resolveTenantModuleAccess(s.actor,s.tenant,slug,{requireTenantGrants:true});
 if(!a.hasAccess||a.viaPlatformRole||!['user','manager'].includes(a.accessLevel)||(a.accessLevel!=='manager'&&!['owner','admin'].includes(m.role)))throw missing();return m.id;
}
async function review(tx:Tx,s:Scope,stopId:string,input:z.infer<typeof fields>){
 if(new Set(input.tasks.map(t=>t.id)).size!==input.tasks.length)throw changed();
 const [stop]=await tx.select().from(items).where(and(...privateRows(s,'service_event'),eq(items.id,stopId))).limit(1);
 if(!stop)throw missing();if(!['planned','prepping','serving'].includes(stop.status)||stop.version!==input.stopVersion)throw changed();
 const [latest]=await tx.select({revision:sql<number>`coalesce(max((${items.data}->>'revision')::int),0)::int`}).from(items).where(and(...privateRows(s,'crew_brief'),sql`${items.data}->>'eventId'=${stopId}`));
 if(latest.revision!==input.previousRevision)throw changed();
 const rows=await tx.select().from(items).where(and(...privateRows(s,'prep_item'),sql`${items.data}->>'eventId'=${stopId}`,inArray(items.id,input.tasks.map(t=>t.id))));
 if(rows.length!==input.tasks.length)throw changed();
 const ordered=input.tasks.map(t=>{const r=rows.find(r=>r.id===t.id);if(!r||r.version!==t.version||!['pending','ready','blocked'].includes(r.status))throw changed();const data=foodContract.prep_item.parse(r.data);return {id:r.id,version:r.version,title:r.title,status:r.status,data};});
 const stopData=foodContract.service_event.parse(stop.data),labels={pending:'TO PREP',ready:'PACKED AND READY',blocked:'BLOCKED'} as const;
 const instructions=[oneLine(stop.title)+' | '+stopData.date+' '+stopData.startTime+' local | '+oneLine(stopData.location),'Crew lead: '+oneLine(stopData.lead),
  ...ordered.map(r=>labels[r.status as keyof typeof labels]+': '+oneLine(r.title)+' · '+r.data.quantity+' '+oneLine(r.data.unit)+' · '+oneLine(r.data.assignedTo)+(r.data.handoff?' · '+oneLine(r.data.handoff):'')),
  ...(input.extra?['Manager note: '+input.extra]:[])].join('\n');
 if(instructions.length>1200)throw new Refusal(400,'The exact crew brief would exceed 1200 characters. Select fewer tasks or shorten the extra note.');
 const revision=input.previousRevision+1,basis=digest({tenant:s.tenant,actor:s.actor,stopId,stopVersion:stop.version,stopStatus:stop.status,stopData,revision,ordered,extra:input.extra,instructions});
 return {tenantId:s.tenant,actorId:s.actor,stopId,stopVersion:stop.version,revision,basis,instructions};
}
async function retained(tx:Tx,s:Scope,stopId:string,requestId:string,membershipId:string){
 const saved=await tx.select().from(items).where(and(...privateRows(s,kind),sql`${items.data}->>'requestId'=${requestId}`)).limit(2);if(saved.length>1)throw changed();if(!saved[0])return null;
 const r=saved[0];if(r.createdByUserId!==s.actor||typeof r.data.payload!=='string')throw missing();
 let parsed:unknown;try{parsed=JSON.parse(r.data.payload);}catch{throw changed();}const fact=receipt.safeParse(parsed);if(!fact.success||digest(fact.data)!==r.data.digest)throw changed();
 if(fact.data.stopId!==stopId||fact.data.actorId!==s.actor||fact.data.membershipId!==membershipId||fact.data.requestId!==requestId)throw missing();
 const [brief]=await tx.select().from(items).where(and(...privateRows(s,'crew_brief'),eq(items.id,requestId))).limit(1);
 if(!brief||brief.createdByUserId!==s.actor||brief.status!=='published'||brief.version!==1||brief.data.eventId!==stopId||brief.data.revision!==fact.data.revision||brief.data.instructions!==fact.data.instructions)throw changed();
 const {membershipId:_,actorId:__,inputHash,...view}=fact.data;return {...view,tenantId:s.tenant,id:brief.id,inputHash,recordedAt:brief.createdAt.toISOString()};
}
export function registerFoodCrewPrepBriefRoutes(app:FastifyInstance,manager:(r:unknown)=>boolean){
 const preHandler=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],onRequest=async(_r:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
 const path=z.object({stopId:id}).strict(),exact=(r:FastifyRequest)=>manager(r)&&z.object({}).strict().safeParse(r.query).success;
 app.post(base+'/preview',{preHandler,onRequest,bodyLimit:16384},async(r,reply)=>{
  const p=path.safeParse(r.params),b=fields.safeParse(r.body);if(!p.success||!b.success||!exact(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{await lockManager(tx,s);return review(tx,s,p.data.stopId,b.data);});}catch(e){return refuse(reply,e);}
 });
 app.get(base+'/receipts/:requestId',{preHandler,onRequest},async(r,reply)=>{
  const p=path.extend({requestId:id}).safeParse(r.params);if(!p.success||!exact(r))return reply.code(404).send({error:missing().message});const s=scope(r);
  try{return await db.transaction(async tx=>{const m=await lockManager(tx,s),v=await retained(tx,s,p.data.stopId,p.data.requestId,m);if(!v)throw missing();return v;});}catch(e){return refuse(reply,e);}
 });
 app.post(base,{preHandler,onRequest,bodyLimit:16384},async(r,reply)=>{
  const p=path.safeParse(r.params),b=command.safeParse(r.body);if(!p.success||!b.success||!exact(r))return reply.code(404).send({error:missing().message});const s=scope(r),stopId=p.data.stopId,c=b.data;
  try{const result=await db.transaction(async tx=>{const membershipId=await lockManager(tx,s),inputHash=digest(c),prior=await retained(tx,s,stopId,c.requestId,membershipId);
   if(prior){if(prior.inputHash!==inputHash)throw changed();return {value:prior,replay:true};}
   const v=await review(tx,s,stopId,c);if(v.basis!==c.basis)throw changed();
   const data=foodContract.crew_brief.parse({eventId:stopId,revision:v.revision,instructions:v.instructions});
   const [brief]=await tx.insert(items).values({id:c.requestId,tenantId:s.tenant,createdByUserId:s.actor,moduleSlug:slug,itemType:'industry_v1:crew_brief',title:'Crew brief '+v.revision,status:'published',data}).onConflictDoNothing().returning({id:items.id});if(!brief)throw changed();
   const fact=receipt.parse({stopId,requestId:c.requestId,actorId:s.actor,membershipId,revision:v.revision,basis:v.basis,inputHash,instructions:v.instructions});
   await tx.insert(items).values({tenantId:s.tenant,createdByUserId:s.actor,moduleSlug:slug,itemType:'industry_v1:'+kind,title:'Crew prep brief receipt',status:'recorded',data:{requestId:c.requestId,payload:JSON.stringify(fact),digest:digest(fact)}});
   await tx.insert(activityFeed).values({tenantId:s.tenant,userId:s.actor,action:slug+'_industry_created',entityType:'industry_v1:crew_brief',entityId:brief.id,metadata:{moduleSlug:slug,status:'published',requestId:c.requestId}});
   const value=await retained(tx,s,stopId,c.requestId,membershipId);if(!value)throw changed();return {value,replay:false};
  });return reply.code(result.replay?200:201).send(result.value);}catch(e){return refuse(reply,e);}
 });
}
