import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,desc,eq,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed,moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { activeChurchNewcomerOwner,newcomerScope } from '../lib/industry/church-newcomer-intake.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/newcomer-followups';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const id=z.string().uuid();
const keys=z.object({id});
const mutation=z.object({action:z.enum(['acknowledge','complete']),expectedVersion:z.number().int().positive().max(2_147_483_646)}).strict();
const reassign=z.object({expectedVersion:z.number().int().positive().max(2_147_483_646),expectedOwnerUserId:id,nextOwnerUserId:id,
  requestId:id,reason:z.enum(['owner-unavailable','staffing-change']),confirmed:z.literal(true)}).strict();
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No newcomer follow-up is available to this account.');
const stale=()=>new Refusal(409,'This intake or follow-up changed. Refresh before taking another action.');
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required internal follow-up action fields.'});
  throw e;
}
async function member(tx:Tx,actor:Actor) {
  if(!await activeChurchNewcomerOwner(tx,actor.tenantId,{id:actor.userId}))throw missing();
}
const scope=(actor:Actor)=>[...newcomerScope(actor.tenantId),
  sql`(${items.data} ->> 'ownerUserId') = ${actor.userId}`];
function task(row:typeof items.$inferSelect) {
  return {id:row.id,reference:row.data.reference,alias:row.data.contact==='opted-out'?null:row.data.alias,status:row.status,version:row.version,visitDate:row.data.visitDate,due:row.data.due,contact:row.data.contact,
    acknowledgedAt:row.data.acknowledgedAt||null,completedAt:row.data.completedAt||null};
}
export async function registerChurchNewcomerFollowupRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const access=async(request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Organization newcomer follow-ups are unavailable.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,access],bodyLimit:4096};

  app.post(base+'/owner-lookup',{...opts,bodyLimit:1024,
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]},async(request,reply)=>{
    try{
      const context=(request as {tenantContext?:{viaPlatformRole?:boolean}}).tenantContext;
      if(!context||context.viaPlatformRole||!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager must verify the internal owner.');
      const {email}=z.object({email:z.string().trim().max(254).email().transform(value=>value.toLowerCase())}).strict().parse(request.body);
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await member(tx,actor);
        const found=await activeChurchNewcomerOwner(tx,actor.tenantId,{email});
        if(!found)throw new Refusal(404,'No exact active internal account was found for this organization.');
        return {id:found.id,name:found.name.includes('@')?'Verified organization member':found.name};
      });
    }catch(e){return fail(reply,e);}
  });

  app.get(base,opts,async(request,reply)=>{
    try {
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await member(tx,actor);
        const rows=await tx.select().from(items).where(and(...scope(actor))).orderBy(desc(items.createdAt),desc(items.id)).limit(200);
        return {tasks:rows.map(task)};
      });
    } catch(e){return fail(reply,e);}
  });

  app.post(base+'/:id/reassign',{...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]},async(request,reply)=>{
    try{
      const context=(request as {tenantContext?:{viaPlatformRole?:boolean}}).tenantContext;
      if(!context||context.viaPlatformRole||!hasManagerAccess(request))throw new Refusal(403,'A Church Ops manager must review an internal reassignment.');
      const actor=auth(request),{id}=keys.parse(request.params),input=reassign.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const namespace=[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
          eq(items.itemType,'industry_v1:church_newcomer_reassignment'),isNull(items.deletedAt)];
        const [prior]=await tx.select().from(items).where(and(...namespace,eq(items.createdByUserId,actor.userId),
          sql`(${items.data} ->> 'requestId') = ${input.requestId}`)).limit(1);
        const receipt=(row:typeof items.$inferSelect)=>({id:row.id,fromVersion:row.data.expectedVersion,resultVersion:row.data.resultVersion,
          recordedAt:row.createdAt.toISOString()});
        if(prior){
          if(prior.data.intakeId!==id||Object.entries(input).some(([key,value])=>prior.data[key]!==value))throw stale();
          return {created:false,receipt:receipt(prior)};
        }
        const [row]=await tx.select().from(items).where(and(...newcomerScope(actor.tenantId),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        if(row.version!==input.expectedVersion||row.data.ownerUserId!==input.expectedOwnerUserId)throw stale();
        if(row.status!=='assigned'||row.data.alias||row.data.acknowledgedAt||row.data.completedAt)
          throw new Refusal(409,'Only an unopened intake with no alias can be reassigned here.');
        if(input.expectedOwnerUserId===input.nextOwnerUserId)
          throw new Refusal(409,'Choose a different verified internal account.');
        if(!await activeChurchNewcomerOwner(tx,actor.tenantId,{id:input.nextOwnerUserId}))throw missing();
        const [next]=await tx.update(items).set({version:row.version+1,updatedAt:new Date(),data:{...row.data,ownerUserId:input.nextOwnerUserId}})
          .where(and(...newcomerScope(actor.tenantId),eq(items.id,id),eq(items.version,row.version),eq(items.status,'assigned'))).returning();
        if(!next)throw stale();
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:church_newcomer_reassignment',title:'Private internal owner transfer',status:'recorded',
          data:{intakeId:id,...input,resultVersion:next.version}}).returning();
        return {created:true,receipt:receipt(saved)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });

  app.post(base+'/:id/action',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{id}=keys.parse(request.params),input=mutation.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [row]=await tx.select().from(items).where(and(...scope(actor),eq(items.id,id))).limit(1);
        if(!row)throw missing();
        const status=input.action==='acknowledge'?'acknowledged':'completed',from=input.action==='acknowledge'?'assigned':'acknowledged';
        if(row.status===status&&row.version===input.expectedVersion+1)return {task:task(row)};
        if(row.version!==input.expectedVersion||row.status!==from)throw stale();
        const now=new Date();
        const [saved]=await tx.update(items).set({status,version:row.version+1,updatedAt:now,data:{...row.data,
          [input.action==='acknowledge'?'acknowledgedAt':'completedAt']:now.toISOString(),
        }}).where(and(...scope(actor),eq(items.id,id))).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_newcomer_followup_'+status,
          entityType:saved.itemType,entityId:id,metadata:{moduleSlug:slug,status,version:saved.version}});
        return {task:task(saved)};
      });
    } catch(e){return fail(reply,e);}
  });
}
