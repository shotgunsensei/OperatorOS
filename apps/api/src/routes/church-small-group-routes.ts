import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext } from '../lib/tenant-auth.js';
import {enforceChurchSmallGroupCreate} from '../lib/industry/church-small-group-integrity.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/small-groups';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const id=z.string().uuid(), version=z.number().int().positive().max(2_147_483_647);
const keys={groupId:id,meetingId:id,meetingVersion:version,requestId:id};
const command=z.discriminatedUnion('action',[
  z.object({...keys,action:z.literal('close')}).strict(),
  z.object({...keys,action:z.literal('mark'),memberId:id,state:z.enum(['present','absent'])}).strict(),
  z.object({...keys,action:z.literal('late-mark'),memberId:id,state:z.enum(['present','absent']),reason:z.enum(['observed-outcome-omitted','subsequently-confirmed-outcome']),confirmed:z.literal(true)}).strict(),
  z.object({...keys,action:z.literal('correct'),memberId:id,state:z.enum(['present','absent']),
    previousId:id,reason:z.string().trim().min(3).max(180)}).strict(),
]);
const rollCall=z.object({...keys,confirmed:z.literal(true),entries:z.array(z.object({memberId:id,previousId:id.nullable(),
  state:z.enum(['present','absent','unmarked'])}).strict()).max(200)}).strict();
const rollCallKind='church_group_roll_call_close';
const unmarkedSnapshot=z.array(z.object({memberId:id,memberVersion:version,volunteerId:id,volunteerVersion:version}).strict()).max(200);
const rollCallDigest=(input:z.infer<typeof rollCall>)=>createHash('sha256').update(JSON.stringify({...input,entries:[...input.entries].sort((a,b)=>a.memberId.localeCompare(b.memberId))})).digest('hex');
const release=z.object({groupId:id,groupVersion:version,memberId:id,memberVersion:version,approvedRequestId:id,
  approvedRequestVersion:version,requestId:id,reason:z.enum(['member-request','assignment-ended']),confirmed:z.literal(true)}).strict();
const releaseKind='church_small_group_roster_release';
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const field=(key:'groupId'|'leaderUserId'|'meetingId'|'memberId'|'requestId'|'approvedMembershipId')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching assigned group record was found.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown) {
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the required small-group action fields.'});
  throw e;
}
async function member(tx:Tx,actor:Actor) {
  const [row]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1);
  if(!row)throw missing();
}
async function assignedGroup(tx:Tx,actor:Actor,groupId:string) {
  const [group]=await tx.select({id:items.id,title:items.title,version:items.version}).from(items).where(and(...scope(actor.tenantId,'church_small_group'),
    eq(items.id,groupId),eq(items.status,'active'),eq(field('leaderUserId'),actor.userId))).limit(1);
  if(!group)throw missing();
  return group;
}
async function groupRoster(tx:Tx,actor:Actor,groupId:string) {
  const assigned=await tx.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(...scope(actor.tenantId,'church_small_group_member'),
    eq(items.status,'assigned'),eq(field('groupId'),groupId))).limit(201);
  if(assigned.length>200)throw conflict('This group has too many members for this view.');
  if(!assigned.length)return [];
  const people=await tx.select({id:items.id,name:items.title,version:items.version}).from(items).where(and(...scope(actor.tenantId,'volunteer'),
    eq(items.status,'active'),inArray(items.id,assigned.map(row=>String(row.data.volunteerId)))));
  return assigned.flatMap(row=>{const person=people.find(candidate=>candidate.id===row.data.volunteerId);
    return person?[{id:row.id,name:person.name,memberVersion:row.version,volunteerId:person.id,volunteerVersion:person.version}]:[];}).sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
}
// A late observation is permitted only for an explicitly unmarked adult
// pinned to the original closed roll-call receipt. Legacy/simple closure
// cannot establish the original roster and never allows new historical marks.
async function lateObservationMembers(tx:Tx,actor:Actor,groupId:string,meeting:typeof items.$inferSelect,roster:Awaited<ReturnType<typeof groupRoster>>){
  if(meeting.status!=='closed')return [];
  const retained=await tx.select().from(items).where(and(...scope(actor.tenantId,rollCallKind),eq(items.status,'recorded'),
    eq(field('groupId'),groupId),eq(field('meetingId'),meeting.id),sql`${items.data}->>'resultVersion'=${String(meeting.version)}`)).limit(2);
  if(retained.length!==1||typeof retained[0].data.unmarkedSnapshot!=='string')return [];
  let parsed:ReturnType<typeof unmarkedSnapshot.safeParse>;
  try{parsed=unmarkedSnapshot.safeParse(JSON.parse(retained[0].data.unmarkedSnapshot));}catch{return [];}
  if(!parsed.success||new Set(parsed.data.map(r=>r.memberId)).size!==parsed.data.length||parsed.data.length!==retained[0].data.unmarked)return [];
  return roster.filter(row=>parsed.data.some(pin=>pin.memberId===row.id&&pin.memberVersion===row.memberVersion&&pin.volunteerId===row.volunteerId&&pin.volunteerVersion===row.volunteerVersion)).map(row=>row.id);
}
const publicRoster=(rows:Awaited<ReturnType<typeof groupRoster>>)=>rows.map(({id,name})=>({id,name}));
function released(row:typeof items.$inferSelect,leaderProof=false){
  return {id:row.id,memberId:row.data.memberId,formerMembershipVersion:row.data.memberVersion,
    releasedMembershipVersion:row.data.releasedMembershipVersion,releasedAt:row.createdAt,
    ...(leaderProof?{basis:{groupId:row.data.groupId,groupVersion:row.data.groupVersion,approvedRequestId:row.data.approvedRequestId,
      approvedRequestVersion:row.data.approvedRequestVersion,requestId:row.data.requestId,reason:row.data.reason}}:{})};
}
async function retainedReleaseHistory(tx:Tx,tenantId:string,groupId:string,meetingId:string){
  const known=await tx.select({id:items.id,memberId:field('memberId')}).from(items).where(and(...scope(tenantId,releaseKind),
    eq(field('groupId'),groupId),eq(items.status,'recorded'))).limit(401);
  if(known.length>400)throw conflict('Archived release history reached its review limit.');
  if(!known.length)return [];
  const rows=await tx.select().from(items).where(and(...scope(tenantId,'church_group_attendance'),eq(field('groupId'),groupId),
    eq(field('meetingId'),meetingId),inArray(field('memberId'),known.map(row=>row.memberId))))
    .orderBy(asc(field('memberId')),asc(sql`(${items.data} ->> 'sequence')::integer`),asc(items.id)).limit(1001);
  if(rows.length>1000)throw conflict('Archived released-member evidence reached its review limit.');
  return rows.map(row=>({id:row.id,memberId:row.data.memberId,state:row.data.state,
    sequence:row.data.sequence,previousId:row.data.previousId,recordedAt:row.createdAt}));
}

async function selfReleaseApproval(tx:Tx,actor:Actor,approvalId:string) {
  const [approval]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_small_group_join'),
    eq(items.id,approvalId),eq(items.createdByUserId,actor.userId),eq(items.status,'approved'))).limit(1);
  if(!approval||approval.data.adultAttested!==true)throw missing();
  const rosterId=id.safeParse(approval.data.approvedRosterId);
  if(!rosterId.success)throw missing();
  const links=await tx.select({id:items.id,data:items.data}).from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),
    eq(items.status,'active'),eq(sql<string>`${items.data} ->> 'userId'`,actor.userId))).limit(2);
  if(links.length!==1||links[0].data.volunteerId!==rosterId.data)throw missing();
  return approval;
}
async function selfReleaseGroup(tx:Tx,actor:Actor,groupId:string) {
  const [group]=await tx.select({id:items.id,version:items.version}).from(items).where(and(...scope(actor.tenantId,'church_small_group'),
    eq(items.id,groupId),eq(items.status,'active'))).limit(1);
  if(!group)throw missing();
  return group;
}

export async function registerChurchSmallGroupRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  const gate=async (request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Small group workspace is unavailable.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,gate],bodyLimit:4096};
  // Exact lookup only, no directory enumeration or account invitation.
  app.post(base+'/coordinator/leader-lookup',{...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:1024},async(request,reply)=>{
    try{
      const r=request as FastifyRequest & {authTokenFingerprint?:string;tenantContext?:TenantContext};
      if(!hasManagerAccess(request)||!r.authTokenFingerprint||!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw new Refusal(403,'Church manager access required.');
      const actor=auth(request),input=z.object({email:z.string().trim().email().max(254).transform(v=>v.toLowerCase())}).strict().parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const accounts=await tx.select({userId:users.id,membershipId:tenantUsers.id,name:users.name}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId))
          .where(and(eq(tenantUsers.tenantId,actor.tenantId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt),sql`lower(${users.email})=${input.email}`)).limit(2).for('share');
        if(accounts.length!==1)throw missing();
        const a=accounts[0];return {userId:a.userId,membershipId:a.membershipId,name:a.name.includes('@')?'Verified organization member':a.name};
      });
    }catch(e){return fail(reply,e);}
  });
  // Manager's existing adult roster assignment authority, batched atomically
  // for the exact group. No account link, join approval, access grant or message.
  const rosterPlan=z.object({groupId:id,groupVersion:version,people:z.array(z.object({volunteerId:id,version}).strict()).min(2).max(12),adultRosterReviewed:z.literal(true)}).strict().refine(p=>new Set(p.people.map(r=>r.volunteerId)).size===p.people.length);
  const rosterConfirm=z.object({plan:rosterPlan,digest:z.string().regex(/^[0-9a-f]{64}$/),requestId:id,confirmed:z.literal(true)}).strict();
  const rosterBatchKind='church_small_group_roster_batch';
  function rosterActor(req:unknown){
    const r=req as FastifyRequest & {authTokenFingerprint?:string;tenantContext?:TenantContext};
    if(!hasManagerAccess(req)||!r.authTokenFingerprint||!r.tenantContext||r.tenantContext.viaPlatformRole||r.tenantContext.status!=='active'||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw new Refusal(403,'Church manager access required.');
    return auth(req);
  }
  async function rosterMembership(tx:Tx,a:Actor){
    const m=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),
      inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
    if(m.length!==1)throw missing();return m[0].id;
  }
  async function rosterReview(tx:Tx,a:Actor,plan:z.infer<typeof rosterPlan>,membershipId:string){
    const [group]=await tx.select().from(items).where(and(...scope(a.tenantId,'church_small_group'),eq(items.id,plan.groupId),eq(items.status,'active'))).limit(1);
    if(!group)throw missing();if(group.version!==plan.groupVersion)throw conflict('The exact group changed.');
    const rows=await tx.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(...scope(a.tenantId,'church_small_group_member'),eq(field('groupId'),group.id),eq(items.status,'assigned'))).orderBy(items.id).limit(201);
    if(rows.length+plan.people.length>200)throw conflict('This group is at its roster review limit.');
    const people=[];
    for(const selected of plan.people){
      const [person]=await tx.select().from(items).where(and(...scope(a.tenantId,'volunteer'),eq(items.id,selected.volunteerId),eq(items.status,'active'),eq(items.version,selected.version))).limit(1);
      if(!person)throw missing();
      await enforceChurchSmallGroupCreate({tx,tenantId:a.tenantId,slug,kind:'church_small_group_member',next:{status:'assigned',data:{groupId:group.id,volunteerId:person.id}},badState:conflict,notFound:missing});
      people.push({volunteerId:person.id,version:person.version,name:person.title});
    }
    const facts={groupId:group.id,groupVersion:group.version,title:group.title,people,currentMembers:rows.length};
    return {facts,digest:createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,membershipId,plan,facts,rows.map(row=>[row.id,row.version,row.data.volunteerId])])).digest('hex')};
  }
  const managerOpts={...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:8192};
  app.post(base+'/coordinator/roster-batch/review',managerOpts,async(req,reply)=>{try{
    const a=rosterActor(req),plan=rosterPlan.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);const membershipId=await rosterMembership(tx,a);return rosterReview(tx,a,plan,membershipId);});
  }catch(e){return fail(reply,e);}});
  app.post(base+'/coordinator/roster-batch/confirm',managerOpts,async(req,reply)=>{try{
    const a=rosterActor(req),input=rosterConfirm.parse(req.body);
    return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const membershipId=await rosterMembership(tx,a);
      const commandHash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const prior=await tx.select().from(items).where(and(...scope(a.tenantId,rosterBatchKind),eq(field('requestId'),input.requestId))).limit(2);
      if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==a.userId||prior[0].data.membershipId!==membershipId||prior[0].data.commandHash!==commandHash)throw conflict('Existing request reference could not be verified.');return JSON.parse(String(prior[0].data.result));}
      const checked=await rosterReview(tx,a,input.plan,membershipId);if(checked.digest!==input.digest)throw conflict('Current roster changed; review the exact selection again.');
      const rows=await tx.insert(items).values(checked.facts.people.map(person=>({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:church_small_group_member',title:'Group roster assignment',status:'assigned',createdByUserId:a.userId,data:{groupId:input.plan.groupId,volunteerId:person.volunteerId}}))).returning();
      if(rows.length!==input.plan.people.length)throw conflict('Exact batch not confirmed.');
      const result={requestId:input.requestId,groupId:input.plan.groupId,groupVersion:input.plan.groupVersion,assignments:rows.map(row=>({id:row.id,volunteerId:row.data.volunteerId,version:row.version}))};
      await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+rosterBatchKind,title:'Reviewed adult group roster batch',status:'recorded',createdByUserId:a.userId,data:{requestId:input.requestId,groupId:input.plan.groupId,membershipId,commandHash,result:JSON.stringify(result)}});
      await tx.insert(activityFeed).values(rows.map(row=>({tenantId:a.tenantId,userId:a.userId,action:'church_small_group_roster_assignment_created',entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,groupId:input.plan.groupId}})));
      return result;
    });
  }catch(e){return fail(reply,e);}});
  // Close several existing roster assignments after an exact coordinator review.
  // Existing attendance, member approvals, identity, and group leader are untouched.
  const endPlan=z.object({groupId:id,groupVersion:version,members:z.array(z.object({memberId:id,version}).strict()).min(2).max(12),
    reason:z.enum(['assignment-ended','member-request','roster-correction']),confirmedAdultRoster:z.literal(true)}).strict().refine(p=>new Set(p.members.map(r=>r.memberId)).size===p.members.length);
  const endConfirm=z.object({plan:endPlan,digest:z.string().regex(/^[0-9a-f]{64}$/),requestId:id,confirmed:z.literal(true)}).strict();
  const endKind='church_small_group_roster_end_batch';
  async function endReview(tx:Tx,a:Actor,plan:z.infer<typeof endPlan>,membershipId:string){
    const [group]=await tx.select().from(items).where(and(...scope(a.tenantId,'church_small_group'),eq(items.id,plan.groupId),eq(items.status,'active'))).limit(1);
    if(!group)throw missing();if(group.version!==plan.groupVersion)throw conflict('The exact group changed.');
    const rows=await tx.select().from(items).where(and(...scope(a.tenantId,'church_small_group_member'),eq(field('groupId'),group.id),eq(items.status,'assigned'))).orderBy(items.id).limit(201);
    if(rows.length>200)throw conflict('This group exceeds its exact roster review limit.');
    const selected=[];
    for(const choice of plan.members){
      const row=rows.find(r=>r.id===choice.memberId&&r.version===choice.version);if(!row)throw conflict('A selected assignment changed.');
      const [person]=await tx.select({title:items.title}).from(items).where(and(...scope(a.tenantId,'volunteer'),eq(items.id,String(row.data.volunteerId)))).limit(1);
      selected.push({memberId:row.id,version:row.version,name:person?.title??'Former roster entry'});
    }
    const facts={groupId:group.id,groupVersion:group.version,title:group.title,members:selected,currentMembers:rows.length,remainingMembers:rows.length-selected.length};
    return {facts,digest:createHash('sha256').update(JSON.stringify([a.tenantId,a.userId,membershipId,plan,facts,rows.map(row=>[row.id,row.version,row.data.volunteerId])])).digest('hex')};
  }
  app.post(base+'/coordinator/roster-end/review',managerOpts,async(req,reply)=>{try{
    const a=rosterActor(req),plan=endPlan.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);const membershipId=await rosterMembership(tx,a);return endReview(tx,a,plan,membershipId);});
  }catch(e){return fail(reply,e);}});
  app.post(base+'/coordinator/roster-end/confirm',managerOpts,async(req,reply)=>{try{
    const a=rosterActor(req),input=endConfirm.parse(req.body);
    return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const membershipId=await rosterMembership(tx,a),commandHash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const prior=await tx.select().from(items).where(and(...scope(a.tenantId,endKind),eq(field('requestId'),input.requestId))).limit(2);
      if(prior.length){if(prior.length!==1||prior[0].createdByUserId!==a.userId||prior[0].data.membershipId!==membershipId||prior[0].data.commandHash!==commandHash)throw conflict('Original roster review reference unavailable.');return JSON.parse(String(prior[0].data.result));}
      const checked=await endReview(tx,a,input.plan,membershipId);if(checked.digest!==input.digest)throw conflict('Current group roster changed; review again.');
      const ended=[];
      for(const row of checked.facts.members){
        const [saved]=await tx.update(items).set({status:'removed',version:row.version+1,updatedAt:new Date()}).where(and(...scope(a.tenantId,'church_small_group_member'),eq(field('groupId'),input.plan.groupId),eq(items.id,row.memberId),eq(items.version,row.version),eq(items.status,'assigned'))).returning();
        if(!saved)throw conflict('Exact assignment changed; no partial removal.');ended.push({memberId:saved.id,version:saved.version});
      }
      const result={requestId:input.requestId,groupId:input.plan.groupId,groupVersion:input.plan.groupVersion,ended,remainingMembers:checked.facts.remainingMembers};
      await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+endKind,title:'Reviewed group roster assignment closure',status:'recorded',createdByUserId:a.userId,data:{requestId:input.requestId,groupId:input.plan.groupId,membershipId,commandHash,result:JSON.stringify(result),reason:input.plan.reason}});
      await tx.insert(activityFeed).values(ended.map(row=>({tenantId:a.tenantId,userId:a.userId,action:'church_small_group_roster_assignment_ended',entityType:'industry_v1:church_small_group_member',entityId:row.memberId,metadata:{moduleSlug:slug,groupId:input.plan.groupId,reason:input.plan.reason}})));
      return result;
    });
  }catch(e){return fail(reply,e);}});
  app.get(base,opts,async(request,reply)=>{
    try {
      const actor=auth(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const groups=await tx.select({id:items.id,title:items.title}).from(items).where(and(
          ...scope(actor.tenantId,'church_small_group'),eq(items.status,'active'),eq(field('leaderUserId'),actor.userId),
        )).orderBy(asc(items.title),asc(items.id)).limit(101);
        if(groups.length>100)throw conflict('Too many assigned groups. Ask a coordinator to review them.');
        return {groups};
      });
    } catch(e) {return fail(reply,e);}
  });
  app.get(base+'/:groupId',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{groupId}=z.object({groupId:id}).parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);const group=await assignedGroup(tx,actor,groupId);
        const members=await groupRoster(tx,actor,groupId);
        const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_meeting'),
          eq(field('groupId'),groupId))).orderBy(desc(sql`${items.data} ->> 'date'`),desc(sql`${items.data} ->> 'time'`),desc(items.id)).limit(100);
        const meetings=rows.map(row=>({id:row.id,version:row.version,title:row.title,date:row.data.date,time:row.data.time,status:row.status}));
        return {group:{id:group.id,title:group.title},members:publicRoster(members),meetings};
      });
    } catch(e) {return fail(reply,e);}
  });
  app.get(base+'/:groupId/:meetingId',opts,async(request,reply)=>{
    try {
      const actor=auth(request),{groupId,meetingId}=z.object({groupId:id,meetingId:id}).parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);await assignedGroup(tx,actor,groupId);
        const [meeting]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_meeting'),
          eq(items.id,meetingId),eq(field('groupId'),groupId))).limit(1);
        if(!meeting)throw missing();
        const members=await groupRoster(tx,actor,groupId);
        const rows=members.length?await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_attendance'),
          eq(field('meetingId'),meetingId),inArray(field('memberId'),members.map(row=>row.id)))).orderBy(asc(field('memberId')),asc(sql`(${items.data} ->> 'sequence')::integer`),asc(items.id)).limit(1001):[];
        if(rows.length>1000)throw conflict('This meeting is over the attendance audit view limit.');
        const releasedHistory=meeting.status==='closed'?await retainedReleaseHistory(tx,actor.tenantId,groupId,meetingId):[];
        const lateObservationEligibleIds=(await lateObservationMembers(tx,actor,groupId,meeting,members)).filter(id=>!rows.some(r=>r.data.memberId===id));
        return {releasedHistory,lateObservationEligibleIds,meeting:{id:meeting.id,version:meeting.version,title:meeting.title,date:meeting.data.date,time:meeting.data.time,status:meeting.status},
          members:publicRoster(members),history:rows.map(row=>({id:row.id,memberId:row.data.memberId,state:row.data.state,previousId:row.data.previousId,
            reason:row.data.reason,sequence:row.data.sequence,createdAt:row.createdAt,...(row.data.lateObservation===true?{lateObservation:true}:{})}))};
      });
    } catch(e) {return fail(reply,e);}
  });
  app.get(base+'/:groupId/roster-release',opts,async(request,reply)=>{
    try{
      const actor=auth(request),{groupId}=z.object({groupId:id}).parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const group=await assignedGroup(tx,actor,groupId);
        const roster=await groupRoster(tx,actor,group.id);
        const assigned=roster.length?await tx.select({id:items.id,version:items.version,data:items.data}).from(items).where(and(
          ...scope(actor.tenantId,'church_small_group_member'),eq(field('groupId'),group.id),eq(items.status,'assigned'),inArray(items.id,roster.map(r=>r.id)))):[];
        const approved=assigned.length?await tx.select().from(items).where(and(...scope(actor.tenantId,'church_small_group_join'),
          eq(field('groupId'),group.id),eq(items.status,'approved'),inArray(field('approvedMembershipId'),assigned.map(r=>r.id)))).limit(401):[];
        if(approved.length>400)throw conflict('More approved membership evidence exists than this desk can verify.');
        const eligible=assigned.flatMap(row=>{
          const exact=approved.filter(request=>request.data.adultAttested===true&&request.data.approvedMembershipId===row.id&&
            request.data.approvedRosterId===row.data.volunteerId);
          const name=roster.find(item=>item.id===row.id)?.name;
          return exact.length===1&&name?[{id:row.id,version:row.version,name,approvedRequestId:exact[0].id,approvedRequestVersion:exact[0].version}]:[];
        }).sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
        return {groupId:group.id,groupVersion:group.version,eligible};
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/self-roster-release/:approvalId',opts,async(request,reply)=>{
    try{
      const actor=auth(request),{approvalId}=z.object({approvalId:id}).parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const approval=await selfReleaseApproval(tx,actor,approvalId);
        const group=await selfReleaseGroup(tx,actor,id.parse(approval.data.groupId));
        const [roster]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_small_group_member'),
          eq(field('groupId'),group.id),eq(items.id,id.parse(approval.data.approvedMembershipId)))).limit(1);
        if(!roster||roster.data.volunteerId!==approval.data.approvedRosterId)throw missing();
        if(roster.status==='removed'){
          const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,releaseKind),eq(field('groupId'),group.id),
            eq(field('memberId'),roster.id),eq(items.status,'recorded'),
            eq(sql<string>`${items.data} ->> 'approvedRequestId'`,approval.id))).limit(1);
          if(!prior)throw missing();
          return {receipt:released(prior)};
        }
        if(roster.status!=='assigned')throw missing();
        return {basis:{groupId:group.id,groupVersion:group.version,memberId:roster.id,memberVersion:roster.version,
          approvedRequestId:approval.id,approvedRequestVersion:approval.version}};
      });
    }catch(e){return fail(reply,e);}
  });
  for(const selfRelease of [false,true])app.post(base+(selfRelease?'/self-roster-release':'/roster-release'),opts,async(request,reply)=>{
    try{
      const actor=auth(request),input=release.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const own=selfRelease?await selfReleaseApproval(tx,actor,input.approvedRequestId):null;
        if(own&&(own.data.groupId!==input.groupId||own.data.approvedMembershipId!==input.memberId||input.reason!=='member-request'))throw missing();
        const group=selfRelease?await selfReleaseGroup(tx,actor,input.groupId):await assignedGroup(tx,actor,input.groupId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,releaseKind),
          eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(1);
        if(prior){
          if(Object.entries(input).some(([key,value])=>prior.data[key]!==value))throw conflict('This exact roster release reference was already used.');
          return {created:false,receipt:released(prior,!selfRelease)};
        }
        if(group.version!==input.groupVersion)throw conflict('The assigned group changed. Reload its exact roster.');
        const [roster]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_small_group_member'),
          eq(field('groupId'),group.id),eq(items.id,input.memberId))).limit(1);
        const [approval]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_small_group_join'),
          eq(field('groupId'),group.id),eq(items.id,input.approvedRequestId),eq(items.status,'approved'))).limit(1);
        if(!roster||!approval)throw missing();
        if(roster.status!=='assigned'||roster.version!==input.memberVersion||approval.version!==input.approvedRequestVersion||
          approval.data.approvedMembershipId!==roster.id||approval.data.approvedRosterId!==roster.data.volunteerId||approval.data.adultAttested!==true)
          throw conflict('The adult membership or exact approval changed. Review the current roster.');
        const [volunteer]=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'volunteer'),
          eq(items.id,String(roster.data.volunteerId)),eq(items.status,'active'))).limit(1);
        if(!volunteer)throw conflict('This roster entry is inactive. Ask a coordinator to review its membership.');
        const recent=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,releaseKind),eq(field('groupId'),group.id))).limit(400);
        if(recent.length>=400)throw conflict('This group reached the bounded release history limit.');
        const [saved]=await tx.update(items).set({status:'removed',version:roster.version+1,updatedAt:new Date()}).where(and(
          ...scope(actor.tenantId,'church_small_group_member'),eq(field('groupId'),group.id),eq(items.id,roster.id),
          eq(items.version,roster.version),eq(items.status,'assigned'))).returning({version:items.version});
        if(!saved)throw conflict('The exact membership changed before release.');
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+releaseKind,title:'Private adult small-group membership release',status:'recorded',
          data:{...input,releasedMembershipVersion:saved.version}}).returning();
        return {created:true,receipt:released(receipt,!selfRelease)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });
  // Finish the actual meeting roll call in one transaction, never deriving
  // attendance from intent or marking a silent/unobserved member absent.
  for(const closing of [true,false])app.post(base+(closing?'/close-roll-call':'/save-roll-call'),{...opts,bodyLimit:32768},async(request,reply)=>{
    try{
      const actor=auth(request),input=rollCall.parse(request.body),digest=rollCallDigest(input);
      const receiptKind=closing?rollCallKind:'church_group_roll_call_checkpoint';
      if(!closing&&(input.entries.length<2||input.entries.some(e=>e.previousId!==null||e.state==='unmarked')))throw conflict('Choose at least two new observed adult outcomes.');
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);await assignedGroup(tx,actor,input.groupId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,receiptKind),
          eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(1);
        const receipt=(row:typeof items.$inferSelect)=>({receiptId:row.id,groupId:row.data.groupId,meetingId:row.data.meetingId,
          requestId:row.data.requestId,meetingVersion:row.data.meetingVersion,resultVersion:row.data.resultVersion,
          present:row.data.present,absent:row.data.absent,unmarked:row.data.unmarked});
        if(prior){
          if(prior.data.digest!==digest)throw conflict('This exact roll call reference was already used.');
          return receipt(prior);
        }
        const [meeting]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_meeting'),
          eq(items.id,input.meetingId),eq(field('groupId'),input.groupId))).limit(1);
        if(!meeting)throw missing();
        if(meeting.status!=='planned'||meeting.version!==input.meetingVersion)throw conflict('The meeting changed. Review the current roll call.');
        const roster=await groupRoster(tx,actor,input.groupId),selected=new Map(input.entries.map(entry=>[entry.memberId,entry]));
        if(selected.size!==input.entries.length||input.entries.some(entry=>!roster.some(row=>row.id===entry.memberId))||closing&&(selected.size!==roster.length||roster.some(row=>!selected.has(row.id))))
          throw conflict('The current adult roster changed. Reload and review all entries.');
        const where=[...scope(actor.tenantId,'church_group_attendance'),eq(field('meetingId'),meeting.id),eq(field('groupId'),input.groupId)];
        const history=await tx.select().from(items).where(and(...where))
          .orderBy(desc(sql`(${items.data} ->> 'sequence')::integer`),desc(items.id)).limit(1001);
        if(history.length>1000)throw conflict('This meeting is over its attendance audit limit.');
        const latest=new Map<string,typeof items.$inferSelect>();
        for(const row of history){const memberId=String(row.data.memberId);if(!latest.has(memberId))latest.set(memberId,row);}
        const additions:typeof items.$inferInsert[]=[];
        const totals={present:0,absent:0,unmarked:0};
        for(const entry of input.entries){
          const priorMark=latest.get(entry.memberId);
          if((priorMark?.id??null)!==entry.previousId||priorMark&&priorMark.data.state!==entry.state)
            throw conflict('An attendance entry changed, or requires an individual reasoned correction. Reload.');
          totals[entry.state]++;
          if(!priorMark&&entry.state!=='unmarked')additions.push({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:church_group_attendance',title:'Small group attendance evidence',status:'recorded',
            data:{groupId:input.groupId,meetingId:meeting.id,memberId:entry.memberId,state:entry.state,sequence:1,previousId:null,reason:''}});
        }
        if(history.length+additions.length>1000)throw conflict('This meeting is at its attendance audit limit.');
        if(additions.length)await tx.insert(items).values(additions);
        const [closed]=closing?await tx.update(items).set({status:'closed',version:meeting.version+1,updatedAt:new Date()}).where(and(
          ...scope(actor.tenantId,'church_group_meeting'),eq(items.id,meeting.id),eq(items.version,meeting.version),eq(items.status,'planned'))).returning({version:items.version}):[{version:meeting.version}];
        if(!closed)throw conflict('The exact meeting changed before close.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+receiptKind,title:closing?'Small group roll call closure receipt':'Small group observed attendance checkpoint',status:'recorded',
          data:{groupId:input.groupId,meetingId:meeting.id,meetingVersion:meeting.version,resultVersion:closed.version,requestId:input.requestId,digest,...totals,...(closing?{unmarkedSnapshot:JSON.stringify(roster.filter(row=>selected.get(row.id)?.state==='unmarked').map(({id,memberVersion,volunteerId,volunteerVersion})=>({memberId:id,memberVersion,volunteerId,volunteerVersion})))}:{})}}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:closing?'church_small_group_close':'church_small_group_attendance_checkpoint',
          entityType:meeting.itemType,entityId:meeting.id,metadata:{moduleSlug:slug}});
        return receipt(saved);
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/record',opts,async(request,reply)=>{
    try {
      const actor=auth(request),input=command.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);await assignedGroup(tx,actor,input.groupId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_action_receipt'),
          eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(1);
        const result=(receiptId:string)=>({receiptId,action:input.action,...(input.action==='late-mark'?{groupId:input.groupId,meetingId:input.meetingId,meetingVersion:input.meetingVersion,requestId:input.requestId,memberId:input.memberId,state:input.state,reason:input.reason}:{})});
        if(prior) {
          if(Object.entries(input).some(([key,value])=>prior.data[key]!==value))throw conflict('This request reference was already used.');
          return result(prior.id);
        }
        const [meeting]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_meeting'),
          eq(items.id,input.meetingId),eq(field('groupId'),input.groupId))).limit(1);
        if(!meeting)throw missing();
        if(meeting.version!==input.meetingVersion)throw conflict('The meeting changed. Refresh the current record.');
        if(meeting.status==='cancelled')throw conflict('This meeting was cancelled. No attendance can be recorded or corrected.');
        if(input.action==='close') {
          if(meeting.status!=='planned')throw conflict('This meeting has already been closed.');
          await tx.update(items).set({status:'closed',version:meeting.version+1,updatedAt:new Date()}).where(eq(items.id,meeting.id));
        } else {
          const roster=await groupRoster(tx,actor,input.groupId);
          if(!roster.some(row=>row.id===input.memberId))throw missing();
          if(input.action==='mark'&&meeting.status!=='planned')throw conflict('This meeting is closed. Use a reasoned correction for an existing entry.');
          if(input.action==='late-mark'&&!(await lateObservationMembers(tx,actor,input.groupId,meeting,roster)).includes(input.memberId))throw conflict('This adult was not explicitly unmarked on the exact retained roll call or the roster changed.');
          const where=[...scope(actor.tenantId,'church_group_attendance'),eq(field('meetingId'),meeting.id)];
          const [latest]=await tx.select().from(items).where(and(...where,eq(field('memberId'),input.memberId)))
            .orderBy(desc(sql`(${items.data} ->> 'sequence')::integer`),desc(items.id)).limit(1);
          if(input.action==='mark'||input.action==='late-mark'?!!latest:!latest||latest.id!==input.previousId||latest.data.state===input.state)
            throw conflict('Review the latest entry before marking or correcting attendance.');
          const [count]=await tx.select({total:sql<number>`count(*)::int`}).from(items).where(and(...where));
          if((count?.total??0)>=1000)throw conflict('This meeting is at its attendance audit limit.');
          await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:church_group_attendance',title:'Small group attendance evidence',status:'recorded',
            data:{groupId:input.groupId,meetingId:meeting.id,memberId:input.memberId,state:input.state,sequence:Number(latest?.data.sequence??0)+1,
              previousId:input.action==='correct'?input.previousId:null,reason:input.action==='correct'||input.action==='late-mark'?input.reason:'',...(input.action==='late-mark'?{lateObservation:true}:{})}});
        }
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:church_group_action_receipt',title:'Small group action receipt',status:'recorded',data:input}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_small_group_'+input.action,
          entityType:meeting.itemType,entityId:meeting.id,metadata:{moduleSlug:slug}});
        return result(receipt.id);
      });
    } catch(e) {return fail(reply,e);}
  });
}
