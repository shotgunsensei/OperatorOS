import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/small-groups';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const id=z.string().uuid(), version=z.number().int().positive().max(2_147_483_647);
const keys={groupId:id,meetingId:id,meetingVersion:version,requestId:id};
const command=z.discriminatedUnion('action',[
  z.object({...keys,action:z.literal('close')}).strict(),
  z.object({...keys,action:z.literal('mark'),memberId:id,state:z.enum(['present','absent'])}).strict(),
  z.object({...keys,action:z.literal('correct'),memberId:id,state:z.enum(['present','absent']),
    previousId:id,reason:z.string().trim().min(3).max(180)}).strict(),
]);
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const field=(key:'groupId'|'leaderUserId'|'meetingId'|'memberId'|'requestId')=>sql<string>`${items.data} ->> ${key}`;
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
  const [group]=await tx.select({id:items.id,title:items.title}).from(items).where(and(...scope(actor.tenantId,'church_small_group'),
    eq(items.id,groupId),eq(items.status,'active'),eq(field('leaderUserId'),actor.userId))).limit(1);
  if(!group)throw missing();
  return group;
}
async function groupRoster(tx:Tx,actor:Actor,groupId:string) {
  const assigned=await tx.select({id:items.id,data:items.data}).from(items).where(and(...scope(actor.tenantId,'church_small_group_member'),
    eq(items.status,'assigned'),eq(field('groupId'),groupId))).limit(201);
  if(assigned.length>200)throw conflict('This group has too many members for this view.');
  if(!assigned.length)return [];
  const people=await tx.select({id:items.id,name:items.title}).from(items).where(and(...scope(actor.tenantId,'volunteer'),
    eq(items.status,'active'),inArray(items.id,assigned.map(row=>String(row.data.volunteerId)))));
  return assigned.flatMap(row=>{const person=people.find(candidate=>candidate.id===row.data.volunteerId);
    return person?[{id:row.id,name:person.name}]:[];}).sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
}
export async function registerChurchSmallGroupRoutes(app:FastifyInstance) {
  const gate=async (request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
    if(!await tenantHasModuleEntitlement(auth(request).tenantId,slug))
      return reply.code(404).send({error:'Small group workspace is unavailable.'});
  };
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,gate],bodyLimit:4096};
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
        return {group,members,meetings};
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
        return {meeting:{id:meeting.id,version:meeting.version,title:meeting.title,date:meeting.data.date,time:meeting.data.time,status:meeting.status},
          members,history:rows.map(row=>({id:row.id,memberId:row.data.memberId,state:row.data.state,previousId:row.data.previousId,
            reason:row.data.reason,sequence:row.data.sequence,createdAt:row.createdAt}))};
      });
    } catch(e) {return fail(reply,e);}
  });
  app.post(base+'/record',opts,async(request,reply)=>{
    try {
      const actor=auth(request),input=command.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);await assignedGroup(tx,actor,input.groupId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_action_receipt'),
          eq(items.createdByUserId,actor.userId),eq(field('requestId'),input.requestId))).limit(1);
        if(prior) {
          if(Object.entries(input).some(([key,value])=>prior.data[key]!==value))throw conflict('This request reference was already used.');
          return {receiptId:prior.id,action:input.action};
        }
        const [meeting]=await tx.select().from(items).where(and(...scope(actor.tenantId,'church_group_meeting'),
          eq(items.id,input.meetingId),eq(field('groupId'),input.groupId))).limit(1);
        if(!meeting)throw missing();
        if(meeting.version!==input.meetingVersion)throw conflict('The meeting changed. Refresh the current record.');
        if(input.action==='close') {
          if(meeting.status!=='planned')throw conflict('This meeting has already been closed.');
          await tx.update(items).set({status:'closed',version:meeting.version+1,updatedAt:new Date()}).where(eq(items.id,meeting.id));
        } else {
          const roster=await groupRoster(tx,actor,input.groupId);
          if(!roster.some(row=>row.id===input.memberId))throw missing();
          if(input.action==='mark'&&meeting.status!=='planned')throw conflict('This meeting is closed. Use a reasoned correction for an existing entry.');
          const where=[...scope(actor.tenantId,'church_group_attendance'),eq(field('meetingId'),meeting.id)];
          const [latest]=await tx.select().from(items).where(and(...where,eq(field('memberId'),input.memberId)))
            .orderBy(desc(sql`(${items.data} ->> 'sequence')::integer`),desc(items.id)).limit(1);
          if(input.action==='mark'?!!latest:!latest||latest.id!==input.previousId||latest.data.state===input.state)
            throw conflict('Review the latest entry before marking or correcting attendance.');
          const [count]=await tx.select({total:sql<number>`count(*)::int`}).from(items).where(and(...where));
          if((count?.total??0)>=1000)throw conflict('This meeting is at its attendance audit limit.');
          await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:church_group_attendance',title:'Small group attendance evidence',status:'recorded',
            data:{groupId:input.groupId,meetingId:meeting.id,memberId:input.memberId,state:input.state,sequence:Number(latest?.data.sequence??0)+1,
              previousId:input.action==='correct'?input.previousId:null,reason:input.action==='correct'?input.reason:''}});
        }
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:church_group_action_receipt',title:'Small group action receipt',status:'recorded',data:input}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_small_group_'+input.action,
          entityType:meeting.itemType,entityId:meeting.id,metadata:{moduleSlug:slug}});
        return {receiptId:receipt.id,action:input.action};
      });
    } catch(e) {return fail(reply,e);}
  });
}
