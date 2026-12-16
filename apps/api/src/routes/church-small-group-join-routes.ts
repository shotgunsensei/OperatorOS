import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,asc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed,moduleWorkflowItems as items,tenantUsers } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/small-group-joins';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const groupPath=z.object({groupId:id});
const apply=z.object({groupId:id,groupVersion:version,adultAttested:z.literal(true)}).strict();
const decisionKeys={requestId:id,expectedVersion:version};
const action=z.discriminatedUnion('action',[
  z.object({...decisionKeys,action:z.literal('approve'),expectedRosterId:id,expectedGroupVersion:version}).strict(),
  z.object({...decisionKeys,action:z.literal('decline')}).strict(),
  z.object({...decisionKeys,action:z.literal('withdraw')}).strict(),
]);
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const field=(key:'groupId'|'leaderUserId'|'userId'|'volunteerId'|'joinRequests')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching small-group join request was found.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required adult join request or review fields.'});
  throw e;
}
async function isMember(tx:Tx,actor:Actor) {
  const [row]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1);
  return !!row;
}
async function membership(tx:Tx,actor:Actor) {
  if(!await isMember(tx,actor))throw missing();
}
async function group(tx:Tx,actor:Actor,groupId:string) {
  const [row]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_small_group'),eq(items.id,groupId),eq(items.status,'active'))).limit(1);
  if(!row)throw missing();
  return row;
}
async function approvedRoster(tx:Tx,actor:Actor,userId:string) {
  if(!await isMember(tx,{...actor,userId}))return null;
  const [link]=await tx.select({volunteerId:field('volunteerId')}).from(items).where(and(
    ...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),eq(field('userId'),userId),
  )).limit(1);
  if(!link)return null;
  const [roster]=await tx.select({id:items.id,name:items.title}).from(items).where(and(
    ...scope(actor.tenantId,'volunteer'),eq(items.id,link.volunteerId),eq(items.status,'active'),
  )).limit(1);
  return roster??null;
}
const joinScope=(actor:Actor)=>scope(actor.tenantId,'church_small_group_join');
async function recordAudit(tx:Tx,actor:Actor,requestId:string,event:string) {
  await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:event,
    entityType:'industry_v1:church_small_group_join',entityId:requestId,metadata:{moduleSlug:slug}});
}
export async function registerChurchSmallGroupJoinRoutes(app:FastifyInstance) {
  const access=async(request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Organization small-group requests are unavailable.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,access],bodyLimit:4096};

  app.get(base,opts,async(request,reply)=>{
    try {
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await membership(tx,actor);
        const groups=await tx.select({id:items.id,title:items.title,version:items.version}).from(items).where(and(
          ...scope(actor.tenantId,'church_small_group'),eq(items.status,'active'),eq(field('joinRequests'),'on'),
        )).orderBy(asc(items.title),asc(items.id)).limit(101);
        if(groups.length>100)throw conflict('Too many groups are open for requests. Ask a coordinator to review the group directory.');
        const requests=await tx.select({id:items.id,title:items.title,status:items.status,version:items.version,groupId:field('groupId')}).from(items)
          .where(and(...joinScope(actor),eq(items.createdByUserId,actor.userId))).orderBy(asc(items.createdAt),asc(items.id)).limit(201);
        if(requests.length>200)throw conflict('Request history exceeds the account view limit.');
        return {groups,requests};
      });
    } catch(e){return fail(reply,e);}
  });

  app.post(base+'/apply',opts,async(request,reply)=>{
    try {
      const actor=auth(request),input=apply.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await membership(tx,actor);
        const selected=await group(tx,actor,input.groupId);
        if(selected.data.joinRequests!=='on')throw missing();
        if(selected.data.leaderUserId===actor.userId)throw conflict('You already lead this group.');
        const [existing]=await tx.select().from(items).where(and(...joinScope(actor),eq(field('groupId'),selected.id),
          eq(items.createdByUserId,actor.userId),eq(items.status,'pending'))).limit(1);
        if(existing)return {requestId:existing.id,status:existing.status,version:existing.version};
        if(selected.version!==input.groupVersion)throw conflict('The group changed. Refresh before requesting to join.');
        const [limit]=await tx.select({count:sql<number>`count(*)::int`}).from(items).where(and(...joinScope(actor),
          eq(items.createdByUserId,actor.userId)));
        if((limit?.count??0)>=200)throw conflict('This account reached its request-history limit.');
        const [groupLimit]=await tx.select({count:sql<number>`count(*)::int`}).from(items).where(and(...joinScope(actor),
          eq(field('groupId'),selected.id),eq(items.status,'pending')));
        if((groupLimit?.count??0)>=200)throw conflict('This group has reached its open request limit.');
        const roster=await approvedRoster(tx,actor,actor.userId);
        if(roster){
          const [assigned]=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'church_small_group_member'),
            eq(items.status,'assigned'),eq(field('groupId'),selected.id),eq(field('volunteerId'),roster.id))).limit(1);
          if(assigned)throw conflict('Your roster entry is already assigned to this group.');
        }
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:church_small_group_join',title:selected.title,status:'pending',data:{groupId:selected.id,adultAttested:true}}).returning();
        await recordAudit(tx,actor,saved.id,'church_small_group_join_requested');
        return {requestId:saved.id,status:saved.status,version:saved.version};
      });
    } catch(e){return fail(reply,e);}
  });

  app.get(base+'/:groupId/leader',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{groupId}=groupPath.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await membership(tx,actor);
        const selected=await group(tx,actor,groupId);
        if(selected.data.leaderUserId!==actor.userId)throw missing();
        const rows=await tx.select().from(items).where(and(...joinScope(actor),eq(field('groupId'),selected.id),eq(items.status,'pending')))
          .orderBy(asc(items.createdAt),asc(items.id)).limit(200);
        const accounts=[...new Set(rows.flatMap(row=>row.createdByUserId?[row.createdByUserId]:[]))];
        const allowed=accounts.length?await tx.select({userId:tenantUsers.userId}).from(tenantUsers).where(and(
          eq(tenantUsers.tenantId,actor.tenantId),inArray(tenantUsers.role,['owner','admin','member']),inArray(tenantUsers.userId,accounts),
        )):[];
        const links=allowed.length?await tx.select({userId:field('userId'),volunteerId:field('volunteerId')}).from(items).where(and(
          ...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),inArray(field('userId'),allowed.map(row=>row.userId)),
        )):[];
        const roster=links.length?await tx.select({id:items.id,name:items.title}).from(items).where(and(
          ...scope(actor.tenantId,'volunteer'),eq(items.status,'active'),inArray(items.id,links.map(row=>row.volunteerId)),
        )):[];
        const requests=rows.map(row=>{
          const linked=links.find(link=>link.userId===row.createdByUserId);
          const person=roster.find(entry=>entry.id===linked?.volunteerId);
          return {id:row.id,version:row.version,accountId:row.createdByUserId,rosterName:person?.name??null,rosterId:person?.id??null,groupVersion:selected.version,
            canApprove:selected.data.joinRequests==='on'&&!!person};
        });
        return {requests};
      });
    } catch(e){return fail(reply,e);}
  });

  app.post(base+'/action',opts,async(request,reply)=>{
    try {
      const actor=auth(request),input=action.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await membership(tx,actor);
        const [row]=await tx.select().from(items).where(and(...joinScope(actor),eq(items.id,input.requestId))).limit(1);
        if(!row)throw missing();
        const own=input.action==='withdraw';
        if(own&&row.createdByUserId!==actor.userId)throw missing();
        const groupId=String(row.data.groupId);
        const selected=own?null:await group(tx,actor,groupId);
        if(!own&&selected?.data.leaderUserId!==actor.userId)throw missing();
        const target=input.action==='approve'?'approved':input.action==='decline'?'declined':'withdrawn';
        if(row.status===target&&row.version===input.expectedVersion+1&&row.data.decisionActor===actor.userId&&
          (input.action!=='approve'||row.data.approvedRosterId===input.expectedRosterId&&row.data.approvedGroupVersion===input.expectedGroupVersion))
          return {requestId:row.id,status:row.status,version:row.version};
        if(row.status!=='pending'||row.version!==input.expectedVersion)throw conflict('This request changed. Refresh before deciding.');
        let approvedMembershipId:string|null=null;
        if(input.action==='approve') {
          if(selected?.data.joinRequests!=='on')throw conflict('This group is no longer accepting approvals.');
          const roster=row.createdByUserId?await approvedRoster(tx,actor,row.createdByUserId):null;
          if(!roster)throw conflict('A coordinator must link this member to an exact active adult roster entry before approval.');
          if(roster.id!==input.expectedRosterId||selected.version!==input.expectedGroupVersion)
            throw conflict('The approved roster link or group changed. Reload the pending request before approving.');
          const [other]=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'church_small_group_member'),
            eq(items.status,'assigned'),eq(field('groupId'),groupId),eq(field('volunteerId'),roster.id))).limit(1);
          if(other)throw conflict('This roster entry is already assigned. Decline the duplicate request.');
          const [count]=await tx.select({total:sql<number>`count(*)::int`}).from(items).where(and(...scope(actor.tenantId,'church_small_group_member'),
            eq(items.status,'assigned'),eq(field('groupId'),groupId)));
          if((count?.total??0)>=200)throw conflict('This group reached its adult roster limit.');
          const [membership]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:church_small_group_member',title:'Group roster assignment',status:'assigned',data:{groupId,volunteerId:roster.id}}).returning({id:items.id});
          approvedMembershipId=membership.id;
        }
        const [saved]=await tx.update(items).set({status:target,version:row.version+1,updatedAt:new Date(),
          data:{...row.data,decisionActor:actor.userId,...(input.action==='approve'?{
            approvedRosterId:input.expectedRosterId,approvedGroupVersion:input.expectedGroupVersion,approvedMembershipId}: {})}}).where(eq(items.id,row.id)).returning();
        await recordAudit(tx,actor,row.id,'church_small_group_join_'+target);
        return {requestId:saved.id,status:saved.status,version:saved.version};
      });
    } catch(e){return fail(reply,e);}
  });
}
