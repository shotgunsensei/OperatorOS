import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,asc,eq,gt,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';

const slug='pet-service-manager';
const base='/v1/modules/'+slug;
const type='pet_owner_link_v1'; // Deliberately invisible to the generic industry registry and PATCH prefix.
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Scope={tenantId:string;role:string;membershipRole?:string;viaPlatformRole?:boolean};
class BoundaryError extends Error {
  constructor(readonly status:number,message:string){super(message);}
}
const notFound=()=>new BoundaryError(404,'Pet household access not found.');
const badState=(message:string)=>new BoundaryError(409,message);
const setup=z.object({memberId:z.string().uuid(),householdId:z.string().uuid()}).strict();
const patch=z.object({expectedVersion:z.number().int().positive(),status:z.literal('revoked')}).strict();
const scrub=(name:string)=>name.replace(/[\x00-\x1f\x7f]+/g,' ').trim().slice(0,160)||'Pet';

function context(request:FastifyRequest){
  return request as FastifyRequest&{tenantContext:Scope;tenantModuleAccessLevel?:string;user:{id:string};authSession?:{sessionType:string}};
}
function replyError(reply:FastifyReply,error:unknown){
  if(error instanceof BoundaryError)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the request format.'});
  throw error;
}
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,kind),isNull(items.deletedAt));
async function lock(tx:Tx,tenantId:string){
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
}
async function isExplicitlyIsolatedViewer(tx:Tx,tenantId:string,memberId:string){
  const [membership]=await tx.select({role:tenantUsers.role}).from(tenantUsers)
    .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,tenantId),eq(users.id,memberId),eq(users.status,'active'))).limit(1);
  if(membership?.role!=='viewer')return false;
  const decision=await resolveTenantModuleAccess(memberId,tenantId,slug);
  // A default viewer can inherit broad module reads. Require an existing explicit
  // deny; this API must never grant or change the member's central entitlements.
  return !decision.hasAccess&&decision.reason==='explicit_deny';
}
function manager(request:ReturnType<typeof context>){
  if(request.tenantContext.viaPlatformRole)return false;
  return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(request.tenantContext.role));
}

// Dormant: do not register in module-shell/index until a customer-only tenant
// identity has been separately approved. A viewer may retain other workspace
// surfaces even when explicitly denied generic Pet access. Tests mount only in a
// disposable Fastify instance beside the existing Pet registry.
export async function registerDormantPetHouseholdProjectionRoutes(app:FastifyInstance){
  const management=[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess];
  app.get(base+'/pet-household-links',{preHandler:management},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    try{
      const req=context(request);
      if(!manager(req))throw notFound();
      const query=z.object({after:z.string().uuid().optional()}).strict().parse(request.query);
      const rows=await db.select({id:items.id,status:items.status,version:items.version,
        memberId:sql<string>`${items.data}->>'memberId'`,householdId:sql<string>`${items.data}->>'householdId'`})
        .from(items).where(and(scope(req.tenantContext.tenantId,type),query.after?gt(items.id,query.after):undefined))
        .orderBy(asc(items.id)).limit(101);
      const links=rows.slice(0,100);
      return {links,nextCursor:rows.length>100?links.at(-1)?.id:null};
    }catch(error){return replyError(reply,error);}
  });

  app.post(base+'/pet-household-links',{preHandler:management,bodyLimit:1024},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    try{
      const req=context(request);
      if(!manager(req))throw notFound();
      const {memberId,householdId}=setup.parse(request.body);
      const {tenantId}=req.tenantContext;
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const [household]=await tx.select({id:items.id}).from(items).where(and(scope(tenantId,'industry_v1:household'),eq(items.id,householdId))).limit(1);
        if(!household||!await isExplicitlyIsolatedViewer(tx,tenantId,memberId))throw notFound();
        const [active]=await tx.select({id:items.id,data:items.data,version:items.version}).from(items)
          .where(and(scope(tenantId,type),eq(items.status,'active'),sql`${items.data}->>'memberId'=${memberId}`)).limit(1);
        if(active){
          if(active.data.householdId!==householdId)throw badState('Revoke the existing household link before binding this member again.');
          return {id:active.id,version:active.version,replay:true};
        }
        const [link]=await tx.insert(items).values({tenantId,moduleSlug:slug,itemType:type,status:'active',title:'Pet household access',
          createdByUserId:req.user.id,data:{memberId,householdId}}).returning({id:items.id,version:items.version});
        await tx.insert(activityFeed).values({tenantId,userId:req.user.id,action:'pet_household_link_created',entityType:type,entityId:link.id,
          metadata:{moduleSlug:slug}});
        return {...link,replay:false};
      });
      return reply.code(result.replay?200:201).send({id:result.id,version:result.version,status:'active'});
    }catch(error){return replyError(reply,error);}
  });

  app.patch(base+'/pet-household-links/:id',{preHandler:management,bodyLimit:1024},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    try{
      const req=context(request);
      if(!manager(req))throw notFound();
      const id=z.object({id:z.string().uuid()}).parse(request.params).id;
      const {expectedVersion}=patch.parse(request.body);
      const {tenantId}=req.tenantContext;
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const [link]=await tx.select().from(items).where(and(scope(tenantId,type),eq(items.id,id))).limit(1);
        if(!link)throw notFound();
        if(link.status==='revoked')return {id,version:link.version,status:link.status};
        if(link.version!==expectedVersion)throw badState('The household link changed. Refresh before revoking.');
        const [updated]=await tx.update(items).set({status:'revoked',version:link.version+1,updatedAt:new Date()})
          .where(and(scope(tenantId,type),eq(items.id,id),eq(items.version,expectedVersion),eq(items.status,'active')))
          .returning({id:items.id,version:items.version,status:items.status});
        if(!updated)throw badState('The household link changed. Refresh before revoking.');
        await tx.insert(activityFeed).values({tenantId,userId:req.user.id,action:'pet_household_link_revoked',entityType:type,entityId:id,
          metadata:{moduleSlug:slug}});
        return updated;
      });
      return result;
    }catch(error){return replyError(reply,error);}
  });

  app.get(base+'/my-pet-household',{preHandler:[requireTenantMember]},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    try{
      z.object({}).strict().parse(request.query);
      const req=context(request);
      const {tenantId}=req.tenantContext;
      if(req.authSession?.sessionType!=='platform'||req.tenantContext.role!=='viewer'||req.tenantContext.viaPlatformRole)throw notFound();
      return await db.transaction(async tx=>{
        await lock(tx,tenantId); // Revocation serializes with projections.
        if(!await isExplicitlyIsolatedViewer(tx,tenantId,req.user.id))throw notFound();
        const links=await tx.select({data:items.data}).from(items).where(and(scope(tenantId,type),eq(items.status,'active'),
          sql`${items.data}->>'memberId'=${req.user.id}`)).limit(2);
        if(links.length!==1||typeof links[0].data.householdId!=='string')throw notFound();
        const householdId=links[0].data.householdId;
        const [household]=await tx.select({id:items.id}).from(items).where(and(scope(tenantId,'industry_v1:household'),eq(items.id,householdId))).limit(1);
        if(!household)throw notFound();
        // Resolve the selected household internally, select only safe appointment
        // facts, and never return tenant, household, worker or record identifiers.
        const result=await tx.execute<{pet:string;date:string;time:string;status:string}>(sql`
          select profile.title as pet, visit.data->>'date' as date, visit.data->>'startTime' as time, visit.status
          from module_workflow_items visit
          join module_workflow_items profile on profile.id::text=visit.data->>'petId'
            and profile.tenant_id=visit.tenant_id and profile.module_slug=visit.module_slug
            and profile.item_type='industry_v1:pet_profile' and profile.deleted_at is null
          join module_workflow_items house on house.id::text=profile.data->>'householdId'
            and house.tenant_id=visit.tenant_id and house.module_slug=visit.module_slug
            and house.item_type='industry_v1:household' and house.deleted_at is null
          where visit.tenant_id=${tenantId} and visit.module_slug=${slug} and visit.item_type='industry_v1:service_booking'
            and visit.deleted_at is null and house.id::text=${householdId}
            and visit.status in ('booked','arrived','completed','cancelled','no_show')
          order by date desc,time desc,visit.id limit 100`);
        return {appointments:result.rows.filter(row=>/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&/^\d{2}:\d{2}$/.test(row.time))
          .map(row=>({pet:scrub(row.pet),date:row.date,localTime:row.time,status:row.status}))};
      });
    }catch(error){return replyError(reply,error);}
  });
}
