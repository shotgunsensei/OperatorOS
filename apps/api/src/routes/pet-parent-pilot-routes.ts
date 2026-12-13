import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,asc,eq,gt,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,tenants,users} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {registerPetParentBookingRequests} from './pet-parent-booking-request-routes.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';

const slug='pet-service-manager';
const type='pet_parent_pilot_v1';
const managerPath='/v1/modules/'+slug+'/pet-parent-pilot/grants';
const parentPath='/v1/pet-parent-pilot';
const consentVersion='read_one_released_visit_v1';
const empty=z.object({}).strict();
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const version=z.number().int().positive().max(2147483646);
const grantInput=z.object({userId:uuid,householdId:uuid,visitId:uuid,visitVersion:version,confirmedIdentity:z.literal(true)}).strict();
const revokeInput=z.object({expectedVersion:version}).strict();
const consentInput=z.object({consent:z.literal(consentVersion)}).strict();
const outcomes=new Set(['as_planned','adapted','ended_early']);
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Authenticated=FastifyRequest&{user:{id:string};authSession?:{sessionType:string};tenantContext?:TenantContext;tenantModuleAccessLevel?:string};
class PilotError extends Error{
  constructor(readonly status:number,message:string){super(message);}
}
const hidden=()=>new PilotError(404,'Pet parent pilot access not found.');
const changed=()=>new PilotError(409,'The selected pilot grant or report changed.');
const asAuth=(req:FastifyRequest)=>req as Authenticated;
const noStore=async(_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const hash=(data:ParentVisitReport)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
type ParentVisitReport={pet:string;date:string;outcome:string;summary:string};
const lock=async(tx:Tx,userId:string)=>await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'pet-parent-pilot:'+userId}, 0))`);
function manager(req:Authenticated){
  const ctx=req.tenantContext;
  return req.authSession?.sessionType==='platform'&&ctx&&!ctx.viaPlatformRole&&ctx.membershipRole&&
    (req.tenantModuleAccessLevel==='manager'||(req.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(ctx.membershipRole)));
}
function respond(req:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the pilot request format.'});
  if(error instanceof PilotError)return reply.code(error.status).send({error:error.message});
  req.log.error('Pet parent pilot could not verify its scope');
  return reply.code(503).send({error:'The Pet parent pilot could not confirm access.'});
}
async function assertExternal(tx:Tx,tenantId:string,userId:string){
  const [target]=await tx.select({id:users.id,status:users.status,role:users.role,platformRole:users.platformRole}).from(users)
    .where(eq(users.id,userId)).limit(1);
  if(!target||target.status!=='active'||target.role!=='user'||target.platformRole!=='user')throw hidden();
  const [membership]=await tx.select({userId:tenantUsers.userId}).from(tenantUsers)
    .where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,userId))).limit(1);
  const [tenant]=await tx.select({status:tenants.status}).from(tenants).where(eq(tenants.id,tenantId)).limit(1);
  if(membership||tenant?.status!=='active')throw hidden();
  const access=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(access.hasAccess)throw hidden();
}
async function releasedReport(tx:Tx,tenantId:string,householdId:string,visitId:string,visitVersion:number):Promise<ParentVisitReport>{
  const result=await tx.execute<{pet:string;date:string;outcome:string;summary:string}>(sql`
    select profile.title as pet, visit.data->>'date' as date,
      visit.data->>'careOutcome' as outcome,visit.data->>'ownerSummary' as summary
    from module_workflow_items visit
    join module_workflow_items profile on profile.id::text=visit.data->>'petId'
      and profile.tenant_id=visit.tenant_id and profile.module_slug=visit.module_slug
      and profile.item_type='industry_v1:pet_profile' and profile.deleted_at is null
    join module_workflow_items household on household.id::text=profile.data->>'householdId'
      and household.tenant_id=visit.tenant_id and household.module_slug=visit.module_slug
      and household.item_type='industry_v1:household' and household.deleted_at is null
    where visit.tenant_id=${tenantId} and visit.module_slug=${slug} and visit.item_type='industry_v1:service_booking'
      and visit.deleted_at is null and visit.status='completed' and visit.id=${visitId} and visit.version=${visitVersion}
      and household.id=${householdId}
    limit 1`);
  const row=result.rows[0];
  if(!row||!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||!outcomes.has(row.outcome)||
    typeof row.summary!=='string'||!row.summary.trim()||row.summary.length>1000)throw hidden();
  return {pet:row.pet.replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,160)||'Pet',date:row.date,outcome:row.outcome,summary:row.summary};
}
function grantScope(tenantId:string){
  return and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt));
}
async function currentGrant(tx:Tx,authenticatedUserId:string){
  const result=await tx.select().from(items).where(and(eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt),
    inArray(items.status,['offered','admitted']),sql`${items.data}->>'userId'=${authenticatedUserId}`)).limit(2);
  if(result.length!==1)throw hidden(); // Ambiguous or no active grant fails closed.
  const grant=result[0];
  await assertExternal(tx,grant.tenantId,authenticatedUserId);
  if(!uuid.safeParse(grant.data.householdId).success||!uuid.safeParse(grant.data.visitId).success||
    !version.safeParse(grant.data.visitVersion).success||typeof grant.data.reportFingerprint!=='string')
    throw hidden();
  const report=await releasedReport(tx,grant.tenantId,String(grant.data.householdId),String(grant.data.visitId),Number(grant.data.visitVersion));
  if(hash(report)!==grant.data.reportFingerprint)throw hidden();
  return {grant,report};
}

/** Off by default and intentionally absent from all production registrars. */
export function registerPetParentPilotRoutes(app:FastifyInstance,options:{syntheticPilot?:true}={}){
  if(options.syntheticPilot!==true)return;
  const management={onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:1024};
  const actorOnly={onRequest:noStore,preHandler:[authenticate],bodyLimit:256};
  registerPetParentBookingRequests(app,{management,actorOnly,assertManager:request=>{
    const actor=asAuth(request);
    if(!manager(actor))throw hidden();
    return {tenantId:actor.tenantContext!.tenantId,userId:actor.user.id};
  },assertParent:request=>{
    const actor=asAuth(request);
    if(actor.authSession?.sessionType!=='platform')throw hidden();
    return actor.user.id;
  },lock,currentGrant:async(tx,userId)=>{
    const {grant}=await currentGrant(tx,userId);
    if(grant.status!=='admitted'||grant.data.consentVersion!==consentVersion)throw hidden();
    return grant;
  },hidden,changed,respond});
  app.get(managerPath,management,async(request,reply)=>{
    try{
      const actor=asAuth(request);
      if(!manager(actor))throw hidden();
      const {after}=z.object({after:uuid.optional()}).strict().parse(request.query);
      const rows=await db.select({id:items.id,version:items.version,status:items.status,
        userId:sql<string>`${items.data}->>'userId'`,householdId:sql<string>`${items.data}->>'householdId'`,
        visitId:sql<string>`${items.data}->>'visitId'`}).from(items).where(and(grantScope(actor.tenantContext!.tenantId),
          after?gt(items.id,after):undefined)).orderBy(asc(items.id)).limit(101);
      const grants=rows.slice(0,100);
      return {grants,nextCursor:rows.length>100?grants.at(-1)?.id:null};
    }catch(error){return respond(request,reply,error);}
  });

  app.post(managerPath,management,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const actor=asAuth(request);
      if(!manager(actor))throw hidden();
      const input=grantInput.parse(request.body);
      const tenantId=actor.tenantContext!.tenantId;
      const result=await db.transaction(async tx=>{
        await lock(tx,input.userId);
        await assertExternal(tx,tenantId,input.userId);
        const report=await releasedReport(tx,tenantId,input.householdId,input.visitId,input.visitVersion);
        const [active]=await tx.select().from(items).where(and(eq(items.moduleSlug,slug),eq(items.itemType,type),isNull(items.deletedAt),
          inArray(items.status,['offered','admitted']),sql`${items.data}->>'userId'=${input.userId}`)).limit(1);
        if(active){
          if(active.tenantId!==tenantId||active.data.householdId!==input.householdId||active.data.visitId!==input.visitId||
            active.data.visitVersion!==input.visitVersion||active.data.reportFingerprint!==hash(report))throw changed();
          return {grant:active,replay:true};
        }
        const [grant]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:type,status:'offered',title:'Single-report parent pilot',
          createdByUserId:actor.user.id,data:{userId:input.userId,householdId:input.householdId,visitId:input.visitId,
            visitVersion:input.visitVersion,reportFingerprint:hash(report)}}).returning();
        await tx.insert(activityFeed).values({tenantId,userId:actor.user.id,action:'pet_parent_pilot_offered',entityType:type,entityId:grant.id,
          metadata:{moduleSlug:slug}});
        return {grant,replay:false};
      });
      return reply.code(result.replay?200:201).send({id:result.grant.id,version:result.grant.version,status:result.grant.status});
    }catch(error){return respond(request,reply,error);}
  });

  app.patch(managerPath+'/:id/revoke',management,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const actor=asAuth(request);
      if(!manager(actor))throw hidden();
      const {id}=z.object({id:uuid}).strict().parse(request.params);
      const {expectedVersion}=revokeInput.parse(request.body);
      const tenantId=actor.tenantContext!.tenantId;
      return await db.transaction(async tx=>{
        const [initial]=await tx.select().from(items).where(and(grantScope(tenantId),eq(items.id,id))).limit(1);
        if(!initial||typeof initial.data.userId!=='string')throw hidden();
        await lock(tx,initial.data.userId);
        const [current]=await tx.select().from(items).where(and(grantScope(tenantId),eq(items.id,id))).limit(1);
        if(!current)throw hidden();
        if(current.status==='revoked')return {id,version:current.version,status:current.status};
        if(current.version!==expectedVersion)throw changed();
        const [updated]=await tx.update(items).set({status:'revoked',version:current.version+1,updatedAt:new Date()})
          .where(and(grantScope(tenantId),eq(items.id,id),eq(items.version,expectedVersion)))
          .returning({id:items.id,version:items.version,status:items.status});
        if(!updated)throw changed();
        await tx.insert(activityFeed).values({tenantId,userId:actor.user.id,action:'pet_parent_pilot_revoked',entityType:type,entityId:id,
          metadata:{moduleSlug:slug}});
        return updated;
      });
    }catch(error){return respond(request,reply,error);}
  });

  app.get(parentPath+'/access',actorOnly,async(request,reply)=>{
    try{
      const actor=asAuth(request);
      if(actor.authSession?.sessionType!=='platform')throw hidden();
      empty.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.user.id);
        const {grant}=await currentGrant(tx,actor.user.id);
        return {stage:grant.status==='admitted'?'ready':'consent_required'};
      });
    }catch(error){return respond(request,reply,error);}
  });

  app.post(parentPath+'/admit',actorOnly,async(request,reply)=>{
    try{
      const actor=asAuth(request);
      if(actor.authSession?.sessionType!=='platform')throw hidden();
      empty.parse(request.query);consentInput.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.user.id);
        const {grant}=await currentGrant(tx,actor.user.id);
        if(grant.status==='admitted')return {stage:'ready'};
        const [updated]=await tx.update(items).set({status:'admitted',version:grant.version+1,updatedAt:new Date(),
          data:{...grant.data,consentVersion,acceptedAt:new Date().toISOString()}})
          .where(and(grantScope(grant.tenantId),eq(items.id,grant.id),eq(items.version,grant.version))).returning({id:items.id});
        if(!updated)throw changed();
        await tx.insert(activityFeed).values({tenantId:grant.tenantId,userId:actor.user.id,action:'pet_parent_pilot_admitted',entityType:type,
          entityId:grant.id,metadata:{moduleSlug:slug,consentVersion}});
        return {stage:'ready'};
      });
    }catch(error){return respond(request,reply,error);}
  });

  app.get(parentPath+'/report',actorOnly,async(request,reply)=>{
    try{
      const actor=asAuth(request);
      if(actor.authSession?.sessionType!=='platform')throw hidden();
      empty.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.user.id);
        const {grant,report}=await currentGrant(tx,actor.user.id);
        if(grant.status!=='admitted'||grant.data.consentVersion!==consentVersion)throw hidden();
        return {report};
      });
    }catch(error){return respond(request,reply,error);}
  });
}
