import type { FastifyInstance,FastifyReply } from 'fastify';
import { createHash,randomUUID } from 'node:crypto';
import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { churchVolunteerWindow } from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/volunteer-self/availability';
const receiptKind='church_volunteer_self_availability_receipt',blockKind='volunteer_blackout',replacementKind='church_volunteer_availability_replacement';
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
async function blocks(tx:Tx,a:Actor,link:Pick<Link,'volunteerId'>){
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
async function replacementUsed(tx:Tx,a:Actor,requestId:string){
  return (await tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,replacementKind),eq(items.createdByUserId,a.userId),eq(field('requestId'),requestId))).limit(1)).length>0;
}
function receipt(row:Row){return {id:row.id,action:row.data.action,blockId:row.data.blockId,blockVersion:row.data.blockVersion};}
async function evidence(tx:Tx,a:Actor,link:Link,values:Row['data']){
  const [row]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,
    itemType:'industry_v1:'+receiptKind,title:'Private volunteer availability receipt',status:'recorded',data:{...values,linkId:link.linkId}}).returning();
  return receipt(row);
}
async function dutyConflicts(tx:Tx,a:Actor,link:Pick<Link,'volunteerId'>,windows:{from:string;through:string}[]){
  const planned=tx.select({id:items.id}).from(items).where(and(...churchScope(a.tenantId,'service'),eq(items.status,'planned')));
  const coverage=await tx.select().from(items).where(and(...churchScope(a.tenantId,'coverage'),
    eq(field('volunteerId'),link.volunteerId),inArray(items.status,['assigned','confirmed']),
    sql`${field('serviceId')} in (select id::text from (${planned}) as planned)`)).limit(201);
  if(coverage.length>200)throw conflict('Ask a roster manager to review the open duty limit.');
  const ids=[...new Set(coverage.map(row=>String(row.data.serviceId)))];
  const services=ids.length?await tx.select().from(items).where(and(...churchScope(a.tenantId,'service'),inArray(items.id,ids))):[];
  const campusIds=[...new Set(services.flatMap(s=>typeof s.data.recurringCampusId==='string'?[s.data.recurringCampusId]:[]))];
  const campuses=campusIds.length?await tx.select().from(items).where(and(...churchScope(a.tenantId,'church_campus'),inArray(items.id,campusIds))):[];
  return coverage.flatMap(role=>{
    const service=services.find(candidate=>candidate.id===role.data.serviceId);
    if(!service)throw conflict('One assigned duty could not be verified.');
    const campus=campuses.find(row=>row.id===service.data.recurringCampusId);
    const timezone=typeof campus?.data.timeZone==='string'?campus.data.timeZone:undefined;
    if(service.data.recurringCampusId&&!timezone)throw conflict('An assigned duty has no verifiable campus clock.');
    const span=churchVolunteerWindow(service.data,timezone);
    if(!span)throw conflict('An assigned duty has no verifiable schedule window.');
    return windows.some(input=>span.from<=input.through&&span.through>=input.from)?[{id:role.id,version:role.version,title:role.title,
      service:service.title,serviceVersion:service.version,date:service.data.date,status:role.status}]:[];
  }).sort((a,b)=>a.id.localeCompare(b.id));
}
async function proposal(tx:Tx,a:Actor,link:Link,input:z.infer<typeof dates>){
  if(input.from>input.through||(Date.parse(input.through)-Date.parse(input.from))/86_400_000>=366)
    throw conflict('Choose an ordered date range of at most 366 inclusive dates.');
  const active=await blocks(tx,a,link);
  if(active.length>=100)throw conflict('This roster reached the active availability limit.');
  if(active.some(r=>String(r.data.from)<=input.through&&String(r.data.through)>=input.from))
    throw conflict('These dates overlap an active block. Review your recorded dates before adding another.');
  const conflicts=await dutyConflicts(tx,a,link,[input]);
  return {conflicts,digest:digest([a.tenantId,a.userId,link,input,conflicts])};
}

const batchKind='church_volunteer_availability_batch';
const batchDates=z.object({dates:z.array(date).min(2).max(12).refine(v=>new Set(v).size===v.length)}).strict();
const batchCommit=batchDates.extend({digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,confirmed:z.literal(true)}).strict();
async function exactLinked(tx:Tx,a:Actor){
 const link=await linked(tx,a);
 const members=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
  eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),
  eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
 const aliases=await tx.select().from(items).where(and(...churchScope(a.tenantId,'volunteer_identity_link'),eq(items.status,'active'),eq(field('volunteerId'),link.volunteerId))).limit(2);
 if(members.length!==1||aliases.length!==1||aliases[0].id!==link.linkId||aliases[0].data.membershipId!==members[0].id)throw missing();
 return {...link,membershipId:members[0].id};
}
async function batchReview(tx:Tx,a:Actor,link:Awaited<ReturnType<typeof exactLinked>>,input:z.infer<typeof batchDates>){
 const days=[...input.dates].sort(),today=new Date().toISOString().slice(0,10);
 if(days[0]<today||(Date.parse(days.at(-1)!)-Date.parse(days[0]))/86400000>=90)throw conflict('Select future dates over no more than 90 calendar days.');
 const active=await blocks(tx,a,link);if(active.length+days.length>100)throw conflict('This roster reached the active availability limit.');
 if(active.some(r=>days.some(day=>String(r.data.from)<=day&&String(r.data.through)>=day)))throw conflict('A selected day overlaps an existing active availability block.');
 const conflicts=await dutyConflicts(tx,a,link,days.map(day=>({from:day,through:day})));
 return {dates:days,conflicts,digest:digest([a.tenantId,a.userId,link,days,conflicts,active.map(r=>[r.id,r.version])])};
}
const batchStored=z.object({requestId:uuid,actorId:uuid,membershipId:uuid,linkId:uuid,linkVersion:version,digest:z.string(),dates:z.array(date).min(2).max(12),
 entries:z.array(z.object({date,blockId:uuid,blockVersion:version,receiptId:uuid}).strict()).min(2).max(12)}).strict();
async function findBatch(tx:Tx,a:Actor,requestId:string){
 const rows=await tx.select().from(items).where(and(...churchScope(a.tenantId,batchKind),eq(items.createdByUserId,a.userId),eq(field('requestId'),requestId))).limit(2);
 if(rows.length>1)throw conflict('This batch reference is ambiguous.');return rows[0];
}
async function batchReceipt(tx:Tx,a:Actor,link:Awaited<ReturnType<typeof exactLinked>>,row:Row){
 const d=batchStored.parse(JSON.parse(String(row.data.receipt)));
 if(d.actorId!==a.userId||d.membershipId!==link.membershipId||d.linkId!==link.linkId||d.linkVersion!==link.linkVersion)throw missing();
 const entries=[];
 for(const e of d.entries){
  const [native]=await tx.select().from(items).where(and(...churchScope(a.tenantId,blockKind),eq(items.id,e.blockId),eq(field('volunteerId'),link.volunteerId))).limit(1);
  if(!native||native.data.from!==e.date||native.data.through!==e.date)throw conflict('A native date block could not be verified.');
  entries.push({...e,currentVersion:native.version,currentStatus:native.status});
 }
 return {id:row.id,requestId:d.requestId,digest:d.digest,dates:d.dates,entries};
}
export async function registerChurchSelfAvailabilityRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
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
  // Coordinator may record an exact existing volunteer's reported recurring
  // unavailable dates. This never changes linked identities or duties.
  const managerBase='/v1/modules/'+slug+'/industry-operations/roster-availability';
  const managerOpts={...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  const managerKind='church_coordinator_availability_batch';
  const managerPlan=batchDates.extend({volunteerId:uuid,volunteerVersion:version}).strict();
  const managerConfirm=managerPlan.extend({digest:z.string().regex(/^[0-9a-f]{64}$/),requestId:uuid,confirmed:z.literal(true)}).strict();
  async function managerWho(req:unknown){const ctx=req as {authTokenFingerprint?:string;tenantContext:{status:string;membershipRole?:string}};
    if(!hasManagerAccess(req))throw new Refusal(403,'A Church Ops manager must record coordinator availability.');
    if(!ctx.authTokenFingerprint||ctx.tenantContext.status!=='active'||!['owner','admin','member'].includes(ctx.tenantContext.membershipRole??''))throw missing();
    return who(req);
  }
  async function managerMembership(tx:Tx,a:Actor){const members=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),
    inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
    if(members.length!==1)throw missing();return members[0].id;
  }
  async function managerReview(tx:Tx,a:Actor,input:z.infer<typeof managerPlan>,membershipId:string){
    const [roster]=await tx.select().from(items).where(and(...churchScope(a.tenantId,'volunteer'),eq(items.id,input.volunteerId),eq(items.status,'active'))).limit(1);
    if(!roster)throw missing();if(roster.version!==input.volunteerVersion)throw conflict('Review the current roster entry.');
    const days=[...input.dates].sort(),today=new Date().toISOString().slice(0,10);
    if(days[0]<today||(Date.parse(days.at(-1)!)-Date.parse(days[0]))/86400000>=90)throw conflict('Choose future dates within 90 calendar days.');
    const current=await blocks(tx,a,input);if(current.length+days.length>100||current.some(r=>days.some(d=>String(r.data.from)<=d&&String(r.data.through)>=d)))throw conflict('Selected dates overlap an existing availability block or the active limit.');
    const duties=await dutyConflicts(tx,a,input,days.map(d=>({from:d,through:d})));
    const basis={volunteerId:roster.id,volunteerVersion:roster.version,dates:days,conflicts:duties};
    return {...basis,digest:digest([a.tenantId,a.userId,membershipId,basis,current.map(r=>[r.id,r.version])])};
  }
  app.post(managerBase+'/review',managerOpts,async(req,reply)=>{try{
    const a=await managerWho(req),input=managerPlan.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);return managerReview(tx,a,input,await managerMembership(tx,a));});
  }catch(e){return fail(reply,e);}});
  app.post(managerBase+'/confirm',managerOpts,async(req,reply)=>{try{
    const a=await managerWho(req),p=managerConfirm.parse(req.body);
    return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const m=await managerMembership(tx,a),hash=digest(p);
      const known=await tx.select().from(items).where(and(...churchScope(a.tenantId,managerKind),eq(field('requestId'),p.requestId))).limit(2);
      if(known.length){if(known.length!==1||known[0].createdByUserId!==a.userId||known[0].data.membershipId!==m||known[0].data.hash!==hash)throw conflict('Exact coordinator request changed.');return JSON.parse(String(known[0].data.result));}
      const v=await managerReview(tx,a,p,m);if(v.digest!==p.digest)throw conflict('Roster, unavailable days or duties changed. Review again.');
      const rows=await tx.insert(items).values(v.dates.map(d=>({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+blockKind,createdByUserId:a.userId,title:'Volunteer unavailable',status:'blocked',data:{volunteerId:p.volunteerId,from:d,through:d}}))).returning();
      if(rows.length!==v.dates.length)throw conflict('Could not verify all coordinator dates.');
      const result={volunteerId:p.volunteerId,volunteerVersion:p.volunteerVersion,requestId:p.requestId,entries:rows.map(row=>({id:row.id,date:row.data.from,version:row.version}))};
      await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+managerKind,createdByUserId:a.userId,title:'Reviewed coordinator availability dates',status:'recorded',data:{requestId:p.requestId,membershipId:m,hash,result:JSON.stringify(result)}});
      return result;
    });
  }catch(e){return fail(reply,e);}});
  app.get(base,opts,async(request,reply)=>{
    try{
      const a=await who(request);
      return await db.transaction(async tx=>{
        await lock(tx,a.tenantId);const link=await linked(tx,a),active=await blocks(tx,a,link);
        const own=active.length?await tx.select({id:field('blockId'),data:items.data}).from(items).where(and(...churchScope(a.tenantId,receiptKind),
          eq(items.createdByUserId,a.userId),eq(field('linkId'),link.linkId),eq(field('action'),'block'),inArray(field('blockId'),active.map(row=>row.id)))):[];
        let exactMembership:string|null=null;
        if(own.some(r=>r.data.membershipId!==undefined)){try{exactMembership=(await exactLinked(tx,a)).membershipId;}catch(e){if(!(e instanceof Refusal))throw e;}}
        return {blocks:active.map(row=>({id:row.id,version:row.version,from:row.data.from,through:row.data.through,
          canWithdraw:own.some(entry=>entry.id===row.id&&(entry.data.membershipId===undefined||entry.data.membershipId===exactMembership)),
          canReplace:exactMembership!==null&&own.some(entry=>entry.id===row.id&&entry.data.membershipId===exactMembership)}))};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/review',opts,async(request,reply)=>{
    try{
      const a=await who(request),input=dates.parse(request.body);
      return await db.transaction(async tx=>{await lock(tx,a.tenantId);return await proposal(tx,a,await exactLinked(tx,a),input);});
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/block',opts,async(request,reply)=>{
    try{
      const a=await who(request),input=commit.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,a.tenantId);const link=await linked(tx,a);
        const prior=await previous(tx,a,link,input.requestId);
        if(prior){
          if(prior.data.membershipId!==undefined&&(await exactLinked(tx,a)).membershipId!==prior.data.membershipId)throw missing();
          if(prior.data.action==='block'&&prior.data.digest===input.digest&&prior.data.from===input.from&&prior.data.through===input.through)
            return {receipt:receipt(prior)};
          throw conflict('This request reference was already used for a different action.');
        }
        if(await replacementUsed(tx,a,input.requestId))throw conflict('This request belongs to another availability action.');
        const exact=await exactLinked(tx,a);const read=await proposal(tx,a,exact,{from:input.from,through:input.through});
        if(read.digest!==input.digest)throw conflict('Your assigned duties or exact roster link changed. Review the dates again.');
        const [row]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+blockKind,
          title:'Volunteer unavailable dates',status:'blocked',data:{volunteerId:link.volunteerId,from:input.from,through:input.through}}).returning();
        return reply.code(201).send({receipt:await evidence(tx,a,link,{action:'block',blockId:row.id,blockVersion:row.version,
          requestId:input.requestId,from:input.from,through:input.through,digest:input.digest,membershipId:exact.membershipId,linkVersion:exact.linkVersion})});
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
          if(prior.data.membershipId!==undefined&&(await exactLinked(tx,a)).membershipId!==prior.data.membershipId)throw missing();
          if(prior.data.action==='withdraw'&&prior.data.blockId===input.blockId&&prior.data.expectedVersion===input.expectedVersion)
            return {receipt:receipt(prior)};
          throw conflict('This request reference was already used for a different action.');
        }
        if(await replacementUsed(tx,a,input.requestId))throw conflict('This request belongs to another availability action.');
        const [origin]=await tx.select({id:items.id,data:items.data}).from(items).where(and(...churchScope(a.tenantId,receiptKind),
          eq(items.createdByUserId,a.userId),eq(field('linkId'),link.linkId),eq(field('blockId'),input.blockId),eq(field('action'),'block'))).limit(1);
        if(!origin)throw missing();
        if(origin.data.membershipId!==undefined&&(await exactLinked(tx,a)).membershipId!==origin.data.membershipId)throw missing();
        const [saved]=await tx.update(items).set({status:'withdrawn',version:input.expectedVersion+1,updatedAt:new Date()})
          .where(and(...churchScope(a.tenantId,blockKind),eq(items.id,input.blockId),eq(field('volunteerId'),link.volunteerId),
            eq(items.status,'blocked'),eq(items.version,input.expectedVersion))).returning({id:items.id,version:items.version});
        if(!saved)throw conflict('The exact availability block changed. Load your active dates again.');
        return {receipt:await evidence(tx,a,link,{action:'withdraw',blockId:saved.id,blockVersion:saved.version,
          expectedVersion:input.expectedVersion,requestId:input.requestId,...(origin.data.membershipId!==undefined?{membershipId:origin.data.membershipId}:{})})};
      });
    }catch(e){return fail(reply,e);}
  });
  function signedBatch(request:unknown){
   const r=request as {authTokenFingerprint?:string;tenantContext:{status:string;membershipRole?:string;viaPlatformRole?:boolean}};
   if(!r.authTokenFingerprint||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw missing();
  }
  // Cancel several previously reported private blocks together, e.g. when
  // the volunteer's recurring work shift changes. Preserve each block and
  // receipt; existing duties, roster authority and qualification are untouched.
  const withdrawBatchKind='church_volunteer_availability_withdrawal_batch';
  const withdrawBatch=z.object({requestId:uuid,confirmed:z.literal(true),entries:z.array(z.object({
    blockId:uuid,expectedVersion:version,from:date,through:date
  }).strict()).min(2).max(12)}).strict().refine(v=>new Set(v.entries.map(e=>e.blockId)).size===v.entries.length);
  app.post(base+'/withdraw-batch',{...opts,bodyLimit:8192},async(req,reply)=>{try{
    signedBatch(req);const a=await who(req),p=withdrawBatch.parse(req.body);
    return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const link=await exactLinked(tx,a);
      const entries=[...p.entries].sort((a,b)=>a.blockId.localeCompare(b.blockId)),hash=digest(entries);
      const prior=await tx.select().from(items).where(and(...churchScope(a.tenantId,withdrawBatchKind),
        eq(items.createdByUserId,a.userId),eq(field('requestId'),p.requestId))).limit(2);
      if(prior.length){
        if(prior.length!==1||prior[0].data.membershipId!==link.membershipId||prior[0].data.linkId!==link.linkId||prior[0].data.linkVersion!==link.linkVersion||prior[0].data.hash!==hash)throw conflict('Exact withdrawal batch reference changed.');
        return JSON.parse(String(prior[0].data.result));
      }
      if(await previous(tx,a,link,p.requestId)||await findBatch(tx,a,p.requestId)||await replacementUsed(tx,a,p.requestId))throw conflict('Request reference belongs to another availability action.');
      const active=await blocks(tx,a,link);
      for(const entry of entries){
        const origins=await tx.select().from(items).where(and(...churchScope(a.tenantId,receiptKind),eq(items.createdByUserId,a.userId),
          eq(field('linkId'),link.linkId),eq(field('blockId'),entry.blockId),eq(field('action'),'block'))).limit(2);
        if(origins.length!==1||origins[0].data.membershipId!==link.membershipId||origins[0].data.linkVersion!==undefined&&origins[0].data.linkVersion!==link.linkVersion)throw missing();
        if(!active.some(r=>r.id===entry.blockId&&r.version===entry.expectedVersion&&r.data.from===entry.from&&r.data.through===entry.through))throw conflict('An exact date block changed. Review your active dates again.');
      }
      const results=[];
      for(const entry of entries){
        const [saved]=await tx.update(items).set({status:'withdrawn',version:entry.expectedVersion+1,updatedAt:new Date()}).where(and(...churchScope(a.tenantId,blockKind),eq(items.id,entry.blockId),
          eq(field('volunteerId'),link.volunteerId),eq(items.version,entry.expectedVersion),eq(items.status,'blocked'))).returning({id:items.id,version:items.version});
        if(!saved)throw conflict('Exact date block changed.');
        const record=await evidence(tx,a,link,{action:'withdraw',blockId:saved.id,blockVersion:saved.version,expectedVersion:entry.expectedVersion,
          requestId:randomUUID(),membershipId:link.membershipId,linkVersion:link.linkVersion,batchRequestId:p.requestId});
        results.push({...entry,blockVersion:saved.version,receiptId:record.id});
      }
      const result={requestId:p.requestId,entries:results};
      await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+withdrawBatchKind,title:'Reviewed private availability withdrawal batch',status:'recorded',
        data:{requestId:p.requestId,membershipId:link.membershipId,linkId:link.linkId,linkVersion:link.linkVersion,hash,result:JSON.stringify(result)}});return result;
    });
  }catch(e){return fail(reply,e);}});
  app.post(base+'/batch/review',opts,async(request,reply)=>{try{
   signedBatch(request);const a=await who(request),input=batchDates.parse(request.body);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);return batchReview(tx,a,await exactLinked(tx,a),input);});
  }catch(e){return fail(reply,e);}});
  app.post(base+'/batch/confirm',opts,async(request,reply)=>{try{
   signedBatch(request);const a=await who(request),p=batchCommit.parse(request.body);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);const link=await exactLinked(tx,a),prior=await findBatch(tx,a,p.requestId);
    if(prior){const receipt=await batchReceipt(tx,a,link,prior);if(receipt.digest!==p.digest||receipt.dates.join()!==[...p.dates].sort().join())throw conflict('This exact batch reference already has a different outcome.');return {batch:receipt};}
    if(await previous(tx,a,link,p.requestId)||await replacementUsed(tx,a,p.requestId))throw conflict('This request reference belongs to another availability action.');
    const v=await batchReview(tx,a,link,{dates:p.dates});if(v.digest!==p.digest)throw conflict('The exact private calendar or duty evidence changed. Review your dates again.');
    const entries=[];for(const day of v.dates){
     const [native]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+blockKind,
      title:'Volunteer unavailable dates',status:'blocked',data:{volunteerId:link.volunteerId,from:day,through:day}}).returning();
     const record=await evidence(tx,a,link,{action:'block',blockId:native.id,blockVersion:native.version,requestId:randomUUID(),from:day,through:day,digest:p.digest,
      membershipId:link.membershipId,batchRequestId:p.requestId});
     entries.push({date:day,blockId:native.id,blockVersion:native.version,receiptId:record.id});
    }
    const stored=batchStored.parse({requestId:p.requestId,actorId:a.userId,membershipId:link.membershipId,linkId:link.linkId,linkVersion:link.linkVersion,digest:p.digest,dates:v.dates,entries});
    const [saved]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+batchKind,title:'Reviewed volunteer unavailable dates batch',status:'recorded',
      data:{requestId:p.requestId,receipt:JSON.stringify(stored)}}).returning();
    return {batch:await batchReceipt(tx,a,link,saved)};
   });
  }catch(e){return fail(reply,e);}});
  app.get(base+'/batch/receipt/:requestId',opts,async(request,reply)=>{try{
   signedBatch(request);const a=await who(request),{requestId}=z.object({requestId:uuid}).strict().parse(request.params);
   return await db.transaction(async tx=>{await lock(tx,a.tenantId);const link=await exactLinked(tx,a),found=await findBatch(tx,a,requestId);
    if(!found)throw missing();return {batch:await batchReceipt(tx,a,link,found)};});
  }catch(e){return fail(reply,e);}});

  // Reschedule an exact self-owned, membership-pinned availability record in
  // one native transaction. The original dates and receipt remain historical.
  const replacement=dates.extend({blockId:uuid,expectedVersion:version}).strict();
  const replacementCommand=replacement.extend({digest:z.string().regex(/^[a-f0-9]{64}$/),requestId:uuid,confirmed:z.literal(true)}).strict();
  async function reviewReplacement(tx:Tx,a:Actor,link:Awaited<ReturnType<typeof exactLinked>>,p:z.infer<typeof replacement>){
    const origins=await tx.select().from(items).where(and(...churchScope(a.tenantId,receiptKind),eq(items.createdByUserId,a.userId),eq(field('linkId'),link.linkId),
      eq(field('blockId'),p.blockId),eq(field('action'),'block'))).limit(2);
    if(origins.length!==1||origins[0].data.membershipId!==link.membershipId||origins[0].data.linkVersion!==undefined&&origins[0].data.linkVersion!==link.linkVersion)throw missing();
    const active=await blocks(tx,a,link),old=active.find(r=>r.id===p.blockId&&r.version===p.expectedVersion);
    if(!old)throw conflict('The exact block changed. Reload your saved dates.');
    if(p.from>p.through||(Date.parse(p.through)-Date.parse(p.from))/86400000>=366||p.from===old.data.from&&p.through===old.data.through)throw conflict('Choose a different ordered range of at most 366 inclusive dates.');
    if(active.some(r=>r.id!==old.id&&String(r.data.from)<=p.through&&String(r.data.through)>=p.from))throw conflict('The replacement overlaps another active block.');
    const conflicts=await dutyConflicts(tx,a,link,[p]);
    const facts={blockId:old.id,expectedVersion:old.version,oldFrom:String(old.data.from),oldThrough:String(old.data.through),from:p.from,through:p.through,conflicts};
    return {facts,digest:digest([a.tenantId,a.userId,link,origins[0].id,facts,active.map(r=>[r.id,r.version])])};
  }
  app.post(base+'/replace/review',opts,async(req,reply)=>{try{
    signedBatch(req);const a=await who(req),p=replacement.parse(req.body);
    return await db.transaction(async tx=>{await lock(tx,a.tenantId);return reviewReplacement(tx,a,await exactLinked(tx,a),p);});
  }catch(e){return fail(reply,e);}});
  app.post(base+'/replace/confirm',opts,async(req,reply)=>{try{
    signedBatch(req);const a=await who(req),p=replacementCommand.parse(req.body);
    return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const link=await exactLinked(tx,a),hash=digest(p);
      const prior=await tx.select().from(items).where(and(...churchScope(a.tenantId,replacementKind),eq(items.createdByUserId,a.userId),eq(field('requestId'),p.requestId))).limit(2);
      if(prior.length){if(prior.length!==1||prior[0].data.membershipId!==link.membershipId||prior[0].data.linkId!==link.linkId||prior[0].data.linkVersion!==link.linkVersion||prior[0].data.hash!==hash)throw conflict('Exact replacement reference changed.');return JSON.parse(String(prior[0].data.result));}
      if(await previous(tx,a,link,p.requestId)||await findBatch(tx,a,p.requestId))throw conflict('This request belongs to another availability action.');
      const expected=p.digest;
      const checked=await reviewReplacement(tx,a,link,{blockId:p.blockId,expectedVersion:p.expectedVersion,from:p.from,through:p.through});
      if(checked.digest!==expected)throw conflict('Your current dates or assigned duty evidence changed. Review again.');
      const [retired]=await tx.update(items).set({status:'withdrawn',version:p.expectedVersion+1,updatedAt:new Date()}).where(and(...churchScope(a.tenantId,blockKind),
        eq(items.id,p.blockId),eq(field('volunteerId'),link.volunteerId),eq(items.version,p.expectedVersion),eq(items.status,'blocked'))).returning({id:items.id,version:items.version});
      if(!retired)throw conflict('Exact original block changed.');
      const [native]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+blockKind,title:'Volunteer unavailable dates',status:'blocked',
        createdByUserId:a.userId,data:{volunteerId:link.volunteerId,from:p.from,through:p.through}}).returning({id:items.id,version:items.version});
      const record=await evidence(tx,a,link,{action:'block',blockId:native.id,blockVersion:native.version,requestId:randomUUID(),from:p.from,through:p.through,digest:p.digest,membershipId:link.membershipId,linkVersion:link.linkVersion});
      const result={requestId:p.requestId,oldBlockId:retired.id,oldVersion:retired.version,oldFrom:checked.facts.oldFrom,oldThrough:checked.facts.oldThrough,
        blockId:native.id,blockVersion:native.version,from:p.from,through:p.through,receiptId:record.id};
      await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:'industry_v1:'+replacementKind,title:'Reviewed private availability replacement',status:'recorded',createdByUserId:a.userId,
        data:{requestId:p.requestId,membershipId:link.membershipId,linkId:link.linkId,linkVersion:link.linkVersion,hash,result:JSON.stringify(result)}});
      return result;
    });
  }catch(e){return fail(reply,e);}});

}
