import type {FastifyInstance,FastifyReply} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {db} from '../db.js';
import {moduleWorkflowItems as items,tenantUsers,users} from '../schema.js';
import {requireTenantMember} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess,tenantHasModuleEntitlement} from '../lib/tenant-entitlements.js';
import {churchScope} from '../lib/industry/church-service-handoff.js';
import {activeBlockerTaskStatuses,blockerTaskKind} from '../lib/industry/church-readiness.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/my-work';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const field=(key:string)=>sql<string>`${items.data}->>${key}`;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const unavailable=()=>new Refusal(404,'No current scoped Church work is available.');
const tooMany=()=>new Refusal(409,'Too many current records to summarize safely. Open your existing scoped workspace directly.');
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug},0))`);
function countBounded<T>(rows:T[],max=200){if(rows.length>max)throw tooMany();return rows.length;}
async function exactVolunteer(tx:Tx,tenant:string,userId:string,membershipId:string){
 const links=await tx.select().from(items).where(and(...churchScope(tenant,'volunteer_identity_link'),eq(items.status,'active'),eq(field('userId'),userId))).limit(2);
 if(links.length!==1||links[0].data.membershipId!==membershipId)return null;
 const volunteer=String(links[0].data.volunteerId??'');
 const allLinks=await tx.select({id:items.id}).from(items).where(and(...churchScope(tenant,'volunteer_identity_link'),eq(items.status,'active'),eq(field('volunteerId'),volunteer))).limit(2);
 if(allLinks.length!==1||allLinks[0].id!==links[0].id)return null;
 // Compare through text to avoid interpreting corrupt stored ids.
 const rows=await tx.select({id:items.id}).from(items).where(and(...churchScope(tenant,'volunteer'),eq(items.status,'active'),sql`${items.id}::text=${volunteer}`)).limit(2);
 return rows.length===1?rows[0].id:null;
}
export function registerChurchMyWorkRoutes(app:FastifyInstance){
 app.get(base,{onRequest:async(_:unknown,r:FastifyReply)=>{r.header('Cache-Control','private, no-store');},preHandler:[requireTenantMember]},async(request,reply)=>{
  try{
   const r=request as unknown as {tenantContext?:{tenantId:string;status?:string;membershipRole?:string;viaPlatformRole?:boolean};user:{id:string};authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string}};
   const context=r.tenantContext;
   if(!context||context.status!=='active'||context.viaPlatformRole||!r.authTokenFingerprint||!['owner','admin','member'].includes(context.membershipRole??'')||
     !(r.authSession?.sessionType==='platform'||(r.authSession?.sessionType==='module'&&r.authSession.moduleId===slug))||
     !await tenantHasModuleEntitlement(context.tenantId,slug))throw unavailable();
   const tenant=context.tenantId,userId=r.user.id;
   return await db.transaction(async tx=>{
    await lock(tx,tenant);
    const memberships=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
      eq(tenantUsers.tenantId,tenant),eq(tenantUsers.userId,userId),inArray(tenantUsers.role,['owner','admin','member']),
      eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
    if(memberships.length!==1)throw unavailable();const membershipId=memberships[0].id;
    const access=await resolveTenantModuleAccess(userId,tenant,slug,{requireTenantGrants:true});
    const workspace=access.hasAccess&&!access.viaPlatformRole&&access.accessLevel!=='none';
    const canWork=workspace&&['user','manager'].includes(access.accessLevel);
    const lanes:Array<{key:string;total:number;attention:number}>=[];
    const volunteer=await exactVolunteer(tx,tenant,userId,membershipId);
    if(volunteer){
     const planned=tx.select({id:items.id}).from(items).where(and(...churchScope(tenant,'service'),eq(items.status,'planned')));
     const duties=await tx.select({status:items.status}).from(items).where(and(...churchScope(tenant,'coverage'),eq(field('volunteerId'),volunteer),
       inArray(items.status,['assigned','confirmed']),sql`${field('serviceId')} in (select id::text from (${planned}) as planned)`)).limit(201);
     lanes.push({key:'volunteer',total:countBounded(duties),attention:duties.filter(d=>d.status==='assigned').length});
    }
    const groups=await tx.select({id:items.id}).from(items).where(and(...churchScope(tenant,'church_small_group'),eq(items.status,'active'),eq(field('leaderUserId'),userId))).limit(101);
    if(groups.length){
     countBounded(groups,100);
     const meetings=await tx.select({id:items.id}).from(items).where(and(...churchScope(tenant,'church_group_meeting'),eq(items.status,'planned'),
       inArray(field('groupId'),groups.map(g=>g.id)))).limit(201);
     lanes.push({key:'groups',total:groups.length,attention:countBounded(meetings)});
    }
    for(const [kind,key] of [['church_service_followup','service-followups'],['church_newcomer_intake','newcomer-followups']] as const){
     const tasks=await tx.select({status:items.status}).from(items).where(and(...churchScope(tenant,kind),eq(field('ownerUserId'),userId),
       inArray(items.status,['assigned','acknowledged']))).limit(201);
     if(tasks.length)lanes.push({key,total:countBounded(tasks),attention:tasks.filter(t=>t.status==='assigned').length});
    }
    if(canWork){
     const tasks=await tx.select().from(items).where(and(...churchScope(tenant,blockerTaskKind),eq(field('ownerUserId'),userId),
       eq(field('ownerMembershipId'),membershipId),inArray(items.status,activeBlockerTaskStatuses))).limit(201);
     countBounded(tasks);
     let total=0,attention=0;
     for(const task of tasks){
      const [service]=await tx.select({version:items.version}).from(items).where(and(...churchScope(tenant,'service'),
        eq(items.status,'planned'),sql`${items.id}::text=${String(task.data.serviceId)}`)).limit(1);
      const [blocker]=await tx.select({version:items.version,data:items.data}).from(items).where(and(...churchScope(tenant,'service_blocker'),
        eq(items.status,'open'),sql`${items.id}::text=${String(task.data.blockerId)}`)).limit(1);
      if(!service||!blocker||String(blocker.data.serviceId)!==String(task.data.serviceId)||
        service.version!==task.data.serviceVersion||blocker.version!==task.data.blockerVersion)continue;
      total++;if(task.status!=='submitted')attention++;
     }
     if(total)lanes.push({key:'readiness',total,attention});
    }
    // Count-only current work summary, not a grant, account record or roster export.
    return {tenantId:tenant,lanes,workspaceAccess:workspace?access.accessLevel:'none',checkedAt:new Date().toISOString()};
   });
  }catch(e){
   if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
   return reply.code(503).send({error:'Your scoped work could not be verified. Open the existing workspace directly.'});
  }
 });
}
