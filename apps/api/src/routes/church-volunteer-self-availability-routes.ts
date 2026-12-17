import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { and,eq,inArray,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers } from '../schema.js';
import { requireTenantMember } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { churchVolunteerWindow } from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/volunteer-self/availability';
const receiptKind='church_volunteer_self_availability_receipt',blockKind='volunteer_blackout';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const date=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(day=>{
  const at=new Date(day+'T00:00:00Z');return Number.isFinite(at.getTime())&&at.toISOString().slice(0,10)===day;
});
const dates=z.object({from:date,through:date}).strict();
const commit=dates.extend({digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,confirmed:z.literal(true)}).strict();
const drop=z.object({blockId:uuid,expectedVersion:version,requestId:uuid,confirmed:z.literal(true)}).strict();
type Actor={tenantId:string;userId:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof items.$inferSelect;
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No private availability is available to this account.');
const conflict=(message:string)=>new Refusal(409,message);
const field=(k:string)=>sql<string>`${items.data} ->> ${k}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug},0))`);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function linked(tx:Tx,a:Actor){
  const [membership]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,a.tenantId),
    eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']))).limit(1);
  if(!membership)throw missing();
  const links=await tx.select().from(items).where(and(...churchScope(a.tenantId,'volunteer_identity_link'),
    eq(items.status,'active'),eq(field('userId'),a.userId))).limit(2);
  if(links.length!==1||typeof links[0].data.volunteerId!=='string')throw missing();
  const volunteerId=links[0].data.volunteerId;
  const [roster]=await tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,'volunteer'),
    eq(items.id,volunteerId),eq(items.status,'active'))).limit(1);
  if(!roster)throw missing();
  return {linkId:links[0].id,linkVersion:links[0].version,volunteerId};
}
type Link=Awaited<ReturnType<typeof linked>>;
async function blocks(tx:Tx,a:Actor,link:Link){
  const active=await tx.select().from(items).where(and(...churchScope(a.tenantId,blockKind),eq(items.status,'blocked'),
    eq(field('volunteerId'),link.volunteerId))).limit(101);
  if(active.length>100)throw conflict('Ask a roster manager to review the availability history limit.');
  return active.sort((a,b)=>String(a.data.from).localeCompare(String(b.data.from))||a.id.localeCompare(b.id));
}
async function previous(tx:Tx,a:Actor,link:Link,requestId:string){
  const [row]=await tx.select().from(items).where(and(...churchScope(a.tenantId,receiptKind),eq(items.createdByUserId,a.userId),
    eq(field('linkId'),link.linkId),eq(field('requestId'),requestId))).limit(1);
  return row;
}
function receipt(row:Row){return {id:row.id,action:row.data.action,blockId:row.data.blockId,blockVersion:row.data.blockVersion};}
async function evidence(tx:Tx,a:Actor,link:Link,values:Row['data']){
  const [row]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,
    itemType:'industry_v1:'+receiptKind,title:'Private volunteer availability receipt',status:'recorded',data:{...values,linkId:link.linkId}}).returning();
  return receipt(row);
}
async function proposal(tx:Tx,a:Actor,link:Link,input:z.infer<typeof dates>){
  if(input.from>input.through||(Date.parse(input.through)-Date.parse(input.from))/86_400_000>=366)
    throw conflict('Choose an ordered date range of at most 366 inclusive dates.');
  const active=await blocks(tx,a,link);
  if(active.length>=100)throw conflict('This roster reached the active availability limit.');
  if(active.some(r=>String(r.data.from)<=input.through&&String(r.data.through)>=input.from))
    throw conflict('These dates overlap an active block. Review your recorded dates before adding another.');
  const planned=tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,'service'),eq(items.status,'planned')));
  const coverage=await tx.select().from(items).where(and(...churchScope(a.tenantId,'coverage'),
    eq(field('volunteerId'),link.volunteerId),inArray(items.status,['assigned','confirmed']),
    sql`${field('serviceId')} in (select id::text from (${planned}) as planned)`)).limit(201);
  if(coverage.length>200)throw conflict('Ask a roster manager to review the open duty limit.');
  const ids=[...new Set(coverage.map(row=>String(row.data.serviceId)))];
  const services=ids.length?await tx.select().from(items).where(and(...churchScope(a.tenantId,'service'),inArray(items.id,ids))):[];
  const campusIds=[...new Set(services.flatMap(s=>typeof s.data.recurringCampusId==='string'?[s.data.recurringCampusId]:[]))];
  const campuses=campusIds.length?await tx.select().from(items).where(and(...churchScope(a.tenantId,'church_campus'),inArray(items.id,campusIds))):[];
  const conflicts=coverage.flatMap(role=>{
    const service=services.find(candidate=>candidate.id===role.data.serviceId);
    if(!service)throw conflict('One assigned duty could not be verified.');
    const campus=campuses.find(row=>row.id===service.data.recurringCampusId);
    const timezone=typeof campus?.data.timeZone==='string'?campus.data.timeZone:undefined;
    if(service.data.recurringCampusId&&!timezone)throw conflict('An assigned duty has no verifiable campus clock.');
    const span=churchVolunteerWindow(service.data,timezone);
    if(!span)throw conflict('An assigned duty has no verifiable schedule window.');
    return span.from<=input.through&&span.through>=input.from?[{id:role.id,version:role.version,title:role.title,
      service:service.title,serviceVersion:service.version,date:service.data.date,status:role.status}]:[];
  }).sort((a,b)=>a.id.localeCompare(b.id));
  return {conflicts,digest:digest([a.tenantId,a.userId,link,input,conflicts])};
}
export async function registerChurchSelfAvailabilityRoutes(app:FastifyInstance){
  const opts={preHandler:[requireTenantMember],bodyLimit:4096,
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
  async function who(request:unknown){
    const {tenantContext,user,authSession}=request as {tenantContext:{tenantId:string;viaPlatformRole:boolean};
      user:{id:string};authSession?:{sessionType:string;moduleId?:string}};
    if(tenantContext.viaPlatformRole||!authSession||
      (authSession.sessionType==='module'&&authSession.moduleId!==slug)||!await tenantHasModuleEntitlement(tenantContext.tenantId,slug))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id};
  }
  function fail(reply:FastifyReply,error:unknown){
    if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
    if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact availability dates or decision.'});
    return reply.code(503).send({error:'Private availability could not be verified. Check your saved dates before retrying.'});
  }
  app.get(base,opts,async(request,reply)=>{
    try{
      const a=await who(request);
      return await db.transaction(async tx=>{
        await lock(tx,a.tenantId);const link=await linked(tx,a),active=await blocks(tx,a,link);
        const own=active.length?await tx.select({id:field('blockId')}).from(items).where(and(...churchScope(a.tenantId,receiptKind),
          eq(items.createdByUserId,a.userId),eq(field('linkId'),link.linkId),eq(field('action'),'block'),inArray(field('blockId'),active.map(row=>row.id)))):[];
        return {blocks:active.map(row=>({id:row.id,version:row.version,from:row.data.from,through:row.data.through,
          canWithdraw:own.some(entry=>entry.id===row.id)}))};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/review',opts,async(request,reply)=>{
    try{
      const a=await who(request),input=dates.parse(request.body);
      return await db.transaction(async tx=>{await lock(tx,a.tenantId);return await proposal(tx,a,await linked(tx,a),input);});
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/block',opts,async(request,reply)=>{
    try{
      const a=await who(request),input=commit.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,a.tenantId);const link=await linked(tx,a);
        const prior=await previous(tx,a,link,input.requestId);
        if(prior){
          if(prior.data.action==='block'&&prior.data.digest===input.digest&&prior.data.from===input.from&&prior.data.through===input.through)
            return {receipt:receipt(prior)};
          throw conflict('This request reference was already used for a different action.');
        }
        const read=await proposal(tx,a,link,{from:input.from,through:input.through});
        if(read.digest!==input.digest)throw conflict('Your assigned duties or exact roster link changed. Review the dates again.');
        const [row]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+blockKind,
          title:'Volunteer unavailable dates',status:'blocked',data:{volunteerId:link.volunteerId,from:input.from,through:input.through}}).returning();
        return reply.code(201).send({receipt:await evidence(tx,a,link,{action:'block',blockId:row.id,blockVersion:row.version,
          requestId:input.requestId,from:input.from,through:input.through,digest:input.digest})});
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/withdraw',opts,async(request,reply)=>{
    try{
      const a=await who(request),input=drop.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,a.tenantId);const link=await linked(tx,a);
        const prior=await previous(tx,a,link,input.requestId);
        if(prior){
          if(prior.data.action==='withdraw'&&prior.data.blockId===input.blockId&&prior.data.expectedVersion===input.expectedVersion)
            return {receipt:receipt(prior)};
          throw conflict('This request reference was already used for a different action.');
        }
        const [origin]=await tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,receiptKind),
          eq(items.createdByUserId,a.userId),eq(field('linkId'),link.linkId),eq(field('blockId'),input.blockId),eq(field('action'),'block'))).limit(1);
        if(!origin)throw missing();
        const [saved]=await tx.update(items).set({status:'withdrawn',version:input.expectedVersion+1,updatedAt:new Date()})
          .where(and(...churchScope(a.tenantId,blockKind),eq(items.id,input.blockId),eq(field('volunteerId'),link.volunteerId),
            eq(items.status,'blocked'),eq(items.version,input.expectedVersion))).returning({id:items.id,version:items.version});
        if(!saved)throw conflict('The exact availability block changed. Load your active dates again.');
        return {receipt:await evidence(tx,a,link,{action:'withdraw',blockId:saved.id,blockVersion:saved.version,
          expectedVersion:input.expectedVersion,requestId:input.requestId})};
      });
    }catch(e){return fail(reply,e);}
  });
}
