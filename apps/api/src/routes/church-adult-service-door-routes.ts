import {createHash,randomUUID} from 'node:crypto';
import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,asc,desc,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { churchCivilClock } from '@operatoros/sdk/church-campus-civil';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import {tenantHasModuleEntitlement,resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/adult-service-door';
const deskKind='church_adult_service_door',presenceKind='church_adult_service_presence',receiptKind='church_adult_service_door_receipt';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
type Row=typeof items.$inferSelect;
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const params=z.object({serviceId:id});
const trace={requestId:id};
const command=z.discriminatedUnion('action',[
  z.object({...trace,action:z.literal('open'),serviceVersion:version,capacity:z.number().int().min(1).max(300)}).strict(),
  z.object({...trace,action:z.literal('admit'),deskId:id,deskVersion:version,rosterId:id,accountId:id,
    adultPresentVerified:z.literal(true)}).strict(),
  z.object({...trace,action:z.literal('depart'),deskId:id,deskVersion:version,presenceId:id,presenceVersion:version}).strict(),
  z.object({...trace,action:z.literal('close'),deskId:id,deskVersion:version}).strict(),
]);
const batchKind='church_adult_service_door_batch';
const batchCommon=z.object({requestId:id,deskId:id,deskVersion:version,confirmed:z.literal(true)}).strict();
const batchCommand=z.discriminatedUnion('action',[
 batchCommon.extend({action:z.literal('admit'),entries:z.array(z.object({rosterId:id,accountId:id,adultPresentVerified:z.literal(true)}).strict()).min(2).max(12)}),
 batchCommon.extend({action:z.literal('depart'),entries:z.array(z.object({presenceId:id,presenceVersion:version,rosterId:id,departureObserved:z.literal(true)}).strict()).min(2).max(12)}),
]);
const batchStored=z.object({requestId:id,deskId:id,deskVersion:version,resultVersion:version,serviceId:id,actorId:id,membershipId:id,
 action:z.enum(['admit','depart']),commandDigest:z.string().regex(/^[a-f0-9]{64}$/),entries:z.array(z.object({receiptId:id,rosterId:id,presenceId:id,presenceVersion:version}).strict()).min(2).max(12)}).strict();
const hashBatch=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const auth=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(actor:Actor,kind:string)=>[eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
  eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt)];
const field=(key:'serviceId'|'deskId'|'rosterId'|'accountId'|'userId'|'volunteerId'|'requestId')=>sql<string>`${items.data} ->> ${key}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No matching staffed service or adult check-in record was found.');
const conflict=(message:string)=>new Refusal(409,message);
function fail(reply:FastifyReply,e:unknown){
  if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
  if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact service, adult roster, operational capacity and verified action fields.'});
  throw e;
}
async function source(tx:Tx,actor:Actor,serviceId:string) {
  const [row]=await tx.select().from(items).where(and(...scope(actor,'service'),eq(items.id,serviceId))).limit(1);
  if(!row)throw missing();
  return row;
}
async function confirmServiceDate(tx:Tx,actor:Actor,service:Row) {
  const date=String(service.data.date),now=Date.now();
  if(service.data.recurringCampusId) {
    const [campus]=await tx.select().from(items).where(and(...scope(actor,'church_campus'),
      eq(items.id,String(service.data.recurringCampusId)))).limit(1);
    if(typeof campus?.data.timeZone!=='string')throw conflict('The service campus clock could not be verified.');
    if(churchCivilClock(now,campus.data.timeZone).date!==date)
      throw conflict('Adults can enter only on the scheduled local campus date.');
  } else if(date<new Date(now-86_400_000).toISOString().slice(0,10)||date>new Date(now+86_400_000).toISOString().slice(0,10)){
    throw conflict('This service is not near its scheduled date. Do not backdate or pre-record an attendance entry.');
  }
}
async function linkedAdults(tx:Tx,actor:Actor,accountId?:string) {
  const links=await tx.select({accountId:field('userId'),rosterId:field('volunteerId')}).from(items).where(and(
    ...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),accountId?eq(field('userId'),accountId):undefined,
  )).limit(1001);
  if(links.length>1000)throw conflict('The linked roster is too large for this desk. Review the organization roster first.');
  if(!links.length)return [];
  const valid=await tx.select({id:tenantUsers.userId}).from(tenantUsers)
    .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,actor.tenantId),
      inArray(tenantUsers.userId,links.map(row=>row.accountId)),inArray(tenantUsers.role,['owner','admin','member']),
      eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt))).for('share');
  if(!valid.length)return [];
  const roster=await tx.select({id:items.id,name:items.title}).from(items).where(and(...scope(actor,'volunteer'),
    eq(items.status,'active'),inArray(items.id,links.map(row=>row.rosterId))));
  return links.flatMap(link=>{
    const entry=roster.find(person=>person.id===link.rosterId);
    return entry&&valid.some(row=>row.id===link.accountId)?[{...link,name:entry.name}]:[];
  }).sort((a,b)=>a.name.localeCompare(b.name)||a.rosterId.localeCompare(b.rosterId));
}
function occupancy(tx:Tx,actor:Actor,deskId:string){
  return tx.select().from(items).where(and(...scope(actor,presenceKind),eq(field('deskId'),deskId),eq(items.status,'inside')))
    .orderBy(asc(items.createdAt),asc(items.id)).limit(301);
}
function projectDesk(row:Row) {
  return {id:row.id,status:row.status,version:row.version,capacity:row.data.capacity,capturedServiceVersion:row.data.serviceVersion};
}
function projectReceipt(row:Row) {
  return {id:row.id,action:row.data.action,resultVersion:row.data.resultVersion,rosterId:row.data.resultRosterId??null,
    presenceId:row.data.resultPresenceId??null,at:row.createdAt};
}

/** Manager-operated adult door workflow on planned Church services, separate from volunteer-role
 * attendance and free-event reservations. Not a public kiosk, seat inventory, or age verification. */
export async function registerChurchAdultServiceDoorRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown){if(!hasManagerAccess(request))throw missing();}
  app.get(base+'/:serviceId',opts,async(request,reply)=>{
    try {
      manager(request);
      const actor=auth(request),{serviceId}=params.parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const service=await source(tx,actor,serviceId);
        const [openDesk]=await tx.select().from(items).where(and(...scope(actor,deskKind),eq(field('serviceId'),serviceId),eq(items.status,'open'))).limit(1);
        const [latest]=openDesk?[]:await tx.select().from(items).where(and(...scope(actor,deskKind),eq(field('serviceId'),serviceId)))
          .orderBy(desc(items.createdAt),desc(items.id)).limit(1);
        const desk=openDesk??latest;
        const linked=openDesk?await linkedAdults(tx,actor):[];
        const inside=openDesk?await occupancy(tx,actor,openDesk.id):[];
        if(inside.length>300)throw conflict('The operational occupancy record requires a manager review.');
        const receipts=desk?await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(field('deskId'),desk.id)))
          .orderBy(desc(sql`(${items.data} ->> 'resultVersion')::integer`),desc(items.id)).limit(100):[];
        return {service:{id:service.id,date:service.data.date,time:service.data.time,version:service.version,status:service.status},
          desk:desk?projectDesk(desk):null,linked,inside:inside.map(row=>({id:row.id,version:row.version,rosterId:row.data.rosterId,
            title:linked.find(entry=>entry.rosterId===row.data.rosterId)?.name??'Previously verified adult entry'})),
          receipts:receipts.map(projectReceipt)};
      });
    }catch(e){return fail(reply,e);}
  });

  app.post(base+'/:serviceId',opts,async(request,reply)=>{
    try {
      manager(request);
      const actor=auth(request),{serviceId}=params.parse(request.params),input=command.parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const [prior]=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(items.createdByUserId,actor.userId),
          eq(field('requestId'),input.requestId))).limit(1);
        if(prior){
          if(prior.data.serviceId!==serviceId||Object.entries(input).some(([key,value])=>prior.data[key]!==value))
            throw conflict('This desk action reference was already used.');
          return {created:false,receipt:projectReceipt(prior)};
        }
        const service=await source(tx,actor,serviceId);
        const [live]=await tx.select().from(items).where(and(...scope(actor,deskKind),eq(field('serviceId'),serviceId),eq(items.status,'open'))).limit(1);
        let desk:Row,presence:Row|undefined;
        if(input.action==='open') {
          if(live)throw conflict('A staffed adult door is already open for this service.');
          if(service.status!=='planned'||service.version!==input.serviceVersion)
            throw conflict('Only the exact saved planned service can open an adult door.');
          [desk]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
            itemType:'industry_v1:'+deskKind,title:'Private staffed adult service door',status:'open',
            data:{serviceId,serviceVersion:service.version,capacity:input.capacity}}).returning();
        } else {
          if(!live||live.id!==input.deskId)throw missing();
          if(live.version!==input.deskVersion)throw conflict('The staffed door changed. Reload the current occupancy before trying again.');
          const room=await occupancy(tx,actor,live.id);
          if(room.length>300)throw conflict('The operational occupancy record requires a manager review.');
          if(input.action==='admit'){
            if(service.status!=='planned'||service.version!==live.data.serviceVersion)
              throw conflict('The service changed. Do not admit anyone to this old door session.');
            await confirmServiceDate(tx,actor,service);
            const [linked]=await linkedAdults(tx,actor,input.accountId);
            if(linked?.rosterId!==input.rosterId)throw missing();
            if(room.some(row=>row.data.accountId===input.accountId||row.data.rosterId===input.rosterId))
              throw conflict('This exact adult already has an open check-in.');
            if(room.length>=Number(live.data.capacity))throw conflict('The staffed operational capacity is full.');
            [presence]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
              itemType:'industry_v1:'+presenceKind,title:'Private staffed adult presence',status:'inside',
              data:{deskId:live.id,accountId:input.accountId,rosterId:input.rosterId}}).returning();
          } else if(input.action==='depart'){
            const exact=room.find(row=>row.id===input.presenceId&&row.version===input.presenceVersion);
            if(!exact)throw conflict('This exact adult presence changed. Reload before recording departure.');
            [presence]=await tx.update(items).set({status:'departed',version:exact.version+1,updatedAt:new Date()})
              .where(eq(items.id,exact.id)).returning();
          } else if(room.length)throw conflict('Record departures before closing this staffed door.');
          [desk]=await tx.update(items).set({status:input.action==='close'?'closed':'open',version:live.version+1,updatedAt:new Date()})
            .where(eq(items.id,live.id)).returning();
        }
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+receiptKind,title:'Private adult door action receipt',status:'recorded',
          data:{...input,serviceId,deskId:desk.id,resultVersion:desk.version,resultRosterId:presence?.data.rosterId??null,
            resultPresenceId:presence?.id??null}}).returning();
        return {created:true,receipt:projectReceipt(saved)};
      });
      return reply.code(result.created?201:200).send({receipt:result.receipt});
    }catch(e){return fail(reply,e);}
  });
 // Deliberately selected, personally observed adults only, never a blanket
 // roster check-in or inferred departure. Native receipt per exact person.
 async function batchActor(request:unknown,tx:Tx){
  manager(request);const r=request as {authTokenFingerprint?:string;tenantContext:{status:string;viaPlatformRole?:boolean;membershipRole?:string}};
  if(!r.authTokenFingerprint||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw missing();
  const actor=auth(request);
  const rows=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
    eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']),
    eq(users.status,'active'),isNull(users.deletedAt))).limit(2).for('share');
  if(rows.length!==1)throw missing();return {...actor,membershipId:rows[0].id};
 }
 async function batchReceipt(tx:Tx,actor:Actor&{membershipId:string},row:Row){
  const stored=batchStored.parse(JSON.parse(String(row.data.receipt)));
  if(stored.actorId!==actor.userId||stored.membershipId!==actor.membershipId)throw missing();
  for(const entry of stored.entries){
   const [record]=await tx.select().from(items).where(and(...scope(actor,receiptKind),eq(items.id,entry.receiptId))).limit(1);
   if(!record||record.data.deskId!==stored.deskId||record.data.serviceId!==stored.serviceId||record.data.resultVersion!==stored.resultVersion||
     record.data.action!==stored.action||record.data.resultPresenceId!==entry.presenceId||record.data.resultRosterId!==entry.rosterId)throw conflict('The exact batch receipt is incomplete.');
  }
  const {actorId:_,membershipId:__,commandDigest:___,...visible}=stored;return {id:row.id,...visible};
 }
 async function findBatch(tx:Tx,actor:Actor,serviceId:string,requestId:string){
  const rows=await tx.select().from(items).where(and(...scope(actor,batchKind),eq(field('serviceId'),serviceId),eq(field('requestId'),requestId))).limit(2);
  if(rows.length>1)throw conflict('Ambiguous batch receipt.');return rows[0];
 }
 async function exactAdult(tx:Tx,actor:Actor,accountId:string,rosterId:string){
  const valid=await linkedAdults(tx,actor,accountId);
  if(valid.length!==1||valid[0].rosterId!==rosterId)throw missing();
  const links=await tx.select().from(items).where(and(...scope(actor,'volunteer_identity_link'),eq(items.status,'active'),
    eq(field('volunteerId'),rosterId))).limit(2);
  const memberships=await tx.select({id:tenantUsers.id}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,actor.tenantId),
    eq(tenantUsers.userId,accountId),inArray(tenantUsers.role,['owner','admin','member']))).limit(2).for('share');
  if(links.length!==1||memberships.length!==1||links[0].data.userId!==accountId||links[0].data.membershipId!==memberships[0].id)throw missing();
 }

 // Named, staffed adult service desk grant, not an anonymous kiosk or child
 // pickup authority. No new module role and no access to generic workspace.
 // A coordinator explicitly delegates one actual opened desk to a currently
 // linked adult; only confirmed role holders at this exact service are visible.
 const scopedKind='church_adult_service_door_staff_grant';
 const enabled=()=>process.env.OPERATOROS_CHURCH_SCOPED_DOOR_PILOT_ENABLED==='1';
 const exactTenant=()=>process.env.OPERATOROS_CHURCH_SCOPED_DOOR_PILOT_TENANT_ID;
 const scopeOptions={...opts,preHandler:[requireTenantMember]};
 const grantCommand=z.discriminatedUnion('action',[
  z.object({action:z.literal('grant'),requestId:id,deskId:id,serviceVersion:version,operatorAccountId:id,operatorRosterId:id,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('revoke'),requestId:id,grantId:id,grantVersion:version,confirmed:z.literal(true)}).strict(),
 ]);
 const dutyCommand=z.discriminatedUnion('action',[
  z.object({action:z.literal('admit'),requestId:id,grantId:id,grantVersion:version,deskId:id,deskVersion:version,rosterId:id,accountId:id,adultPresentVerified:z.literal(true)}).strict(),
  z.object({action:z.literal('depart'),requestId:id,grantId:id,grantVersion:version,deskId:id,deskVersion:version,presenceId:id,presenceVersion:version,departureObserved:z.literal(true)}).strict(),
 ]);
 async function scopedMember(req:unknown,tx:Tx){
  const r=req as {authTokenFingerprint?:string;authSession?:{sessionType:string;moduleId?:string};tenantContext:{status:string;viaPlatformRole?:boolean;membershipRole?:string}};
  const a=auth(req);
  if(!enabled()||!id.safeParse(exactTenant()).success||a.tenantId!==exactTenant()||!r.authTokenFingerprint||
    r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!['owner','admin','member'].includes(r.tenantContext.membershipRole??'')||
    !r.authSession||r.authSession.sessionType!=='platform'&&(r.authSession.sessionType!=='module'||r.authSession.moduleId!==slug)||
    !await tenantHasModuleEntitlement(a.tenantId,slug))throw missing();
  const members=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
    eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.userId,a.userId),inArray(tenantUsers.role,['owner','admin','member']),
    eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt))).limit(2).for('share');
  if(members.length!==1)throw missing();return {...a,membershipId:members[0].id};
 }
 async function pinAdult(tx:Tx,a:Actor,accountId:string,rosterId:string){
  await exactAdult(tx,a,accountId,rosterId);
  const rows=await tx.select().from(items).where(and(...scope(a,'volunteer_identity_link'),eq(items.status,'active'),
    eq(field('userId'),accountId),eq(field('volunteerId'),rosterId))).limit(2).for('share');
  if(rows.length!==1||typeof rows[0].data.membershipId!=='string')throw missing();
  return {accountId,rosterId,linkId:rows[0].id,linkVersion:rows[0].version,membershipId:rows[0].data.membershipId};
 }
 async function grantDesk(tx:Tx,a:Actor,service:Row,deskId:string){
  const rows=await tx.select().from(items).where(and(...scope(a,deskKind),eq(items.id,deskId),
    eq(items.status,'open'),eq(field('serviceId'),service.id))).limit(2);
  if(rows.length!==1||service.status!=='planned'||rows[0].data.serviceVersion!==service.version)throw missing();
  return rows[0];
 }
 function grantProjection(g:Row){return {id:g.id,version:g.version,status:g.status,serviceId:g.data.serviceId,serviceVersion:g.data.serviceVersion,
  deskId:g.data.deskId,operatorRosterId:g.data.operatorRosterId,expiresAt:g.data.expiresAt};}
 async function requireGrant(tx:Tx,a:Actor&{membershipId:string},s:Row,grantId:string,grantVersion:number){
  const [g]=await tx.select().from(items).where(and(...scope(a,scopedKind),eq(items.id,grantId),eq(items.version,grantVersion),eq(items.status,'active'))).limit(1);
  if(!g||g.data.operatorAccountId!==a.userId||g.data.membershipId!==a.membershipId||g.data.serviceId!==s.id||
    g.data.serviceVersion!==s.version||typeof g.data.expiresAt!=='string'||!Number.isFinite(Date.parse(g.data.expiresAt))||
    Date.parse(g.data.expiresAt)<=Date.now()||typeof g.data.operatorRosterId!=='string')throw missing();
  if(!g.createdByUserId||typeof g.data.managerMembershipId!=='string')throw missing();
  const sponsors=await tx.select({id:tenantUsers.id,role:tenantUsers.role}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
   eq(tenantUsers.tenantId,a.tenantId),eq(tenantUsers.id,g.data.managerMembershipId),eq(tenantUsers.userId,g.createdByUserId),inArray(tenantUsers.role,['owner','admin','member']),
   eq(users.status,'active'),eq(users.platformRole,'user'),isNull(users.deletedAt))).limit(2).for('share');
  const sponsorAccess=await resolveTenantModuleAccess(g.createdByUserId,a.tenantId,slug);
  if(sponsors.length!==1||!sponsorAccess.hasAccess||sponsorAccess.viaPlatformRole||!(sponsorAccess.accessLevel==='manager'||sponsorAccess.accessLevel==='user'&&['owner','admin'].includes(sponsors[0].role)))throw missing();
  const pin=await pinAdult(tx,a,a.userId,g.data.operatorRosterId);
  if(pin.linkId!==g.data.linkId||pin.linkVersion!==g.data.linkVersion||pin.membershipId!==a.membershipId)throw missing();
  if(typeof g.data.deskId!=='string')throw missing();
  const desk=await grantDesk(tx,a,s,g.data.deskId);await confirmServiceDate(tx,a,s);
  return {g,desk};
 }
 async function confirmedAdults(tx:Tx,a:Actor,serviceId:string){
  const rows=await tx.select().from(items).where(and(...scope(a,'coverage'),eq(field('serviceId'),serviceId),eq(items.status,'confirmed'))).limit(301);
  if(rows.length>300)throw conflict('The service needs a coordinator roster review.');
  const rosterIds=new Set(rows.filter(row=>typeof row.data.volunteerId==='string').map(row=>String(row.data.volunteerId)));
  const linked=await linkedAdults(tx,a);
  const result=[];
  for(const entry of linked)if(rosterIds.has(entry.rosterId)){
    try{await pinAdult(tx,a,entry.accountId,entry.rosterId);result.push(entry);}catch(e){if(!(e instanceof Refusal))throw e;}
  }
  return result;
 }
 app.get(base+'/:serviceId/staff-grants',opts,async(req,reply)=>{try{
  manager(req);const {serviceId}=params.parse(req.params);
  return await db.transaction(async tx=>{const actor=auth(req);await lock(tx,actor.tenantId);const a=await scopedMember(req,tx);const s=await source(tx,a,serviceId);
   const rows=await tx.select().from(items).where(and(...scope(a,scopedKind),eq(field('serviceId'),s.id))).orderBy(desc(items.createdAt),desc(items.id)).limit(101);
   if(rows.length>100)throw conflict('Grant history reached its review limit.');
   return {serviceId:s.id,serviceVersion:s.version,grants:rows.map(grantProjection)};
  });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:serviceId/staff-grants',opts,async(req,reply)=>{try{
  manager(req);const {serviceId}=params.parse(req.params),p=grantCommand.parse(req.body);
  return await db.transaction(async tx=>{const actor=auth(req);await lock(tx,actor.tenantId);const a=await scopedMember(req,tx);const s=await source(tx,a,serviceId);
   const commandDigest=hashBatch(p),prior=await tx.select().from(items).where(and(...scope(a,scopedKind),orRequest(p.requestId))).limit(2);
   if(prior.length>1)throw conflict('The grant command reference is ambiguous.');
   if(prior[0]){const r=prior[0];if(r.data.serviceId!==s.id||
    (p.action==='grant'?(r.createdByUserId!==a.userId||r.data.managerMembershipId!==a.membershipId||r.data.commandDigest!==commandDigest):
     (r.data.revokedBy!==a.userId||r.data.revokeMembershipId!==a.membershipId||r.data.revokeDigest!==commandDigest)))throw conflict('That grant reference was used with different terms.');return {grant:grantProjection(r)};}
   if(p.action==='revoke'){
    const [g]=await tx.select().from(items).where(and(...scope(a,scopedKind),eq(items.id,p.grantId),eq(items.version,p.grantVersion),eq(items.status,'active'),eq(field('serviceId'),s.id))).limit(1);
    if(!g)throw missing();
    const [saved]=await tx.update(items).set({status:'revoked',version:g.version+1,updatedAt:new Date(),data:{...g.data,revokeRequestId:p.requestId,revokeDigest:commandDigest,revokedBy:a.userId,revokeMembershipId:a.membershipId}}).where(eq(items.id,g.id)).returning();
    return {grant:grantProjection(saved)};
   }
   if(s.version!==p.serviceVersion||p.operatorAccountId===a.userId)throw conflict('Review the exact service and delegate to a different linked adult.');
   await grantDesk(tx,a,s,p.deskId);await confirmServiceDate(tx,a,s);
   const pin=await pinAdult(tx,a,p.operatorAccountId,p.operatorRosterId);
   const current=await tx.select().from(items).where(and(...scope(a,scopedKind),eq(items.status,'active'),eq(field('serviceId'),s.id),
    eq(sql<string>`${items.data}->>'operatorAccountId'`,p.operatorAccountId))).limit(2);
   if(current.some(g=>Date.parse(String(g.data.expiresAt))>Date.now()))throw conflict('Revoke the existing service grant before issuing another.');
   const [g]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+scopedKind,
    title:'Named adult-only service desk grant',status:'active',data:{serviceId:s.id,serviceVersion:s.version,deskId:p.deskId,
     operatorAccountId:pin.accountId,operatorRosterId:pin.rosterId,membershipId:pin.membershipId,linkId:pin.linkId,linkVersion:pin.linkVersion,
     requestId:p.requestId,managerMembershipId:a.membershipId,commandDigest,expiresAt:new Date(Date.now()+8*3600000).toISOString()}}).returning();
   return {grant:grantProjection(g)};
  });
 }catch(e){return fail(reply,e);}});
 function orRequest(requestId:string){return sql`(${items.data}->>'requestId'=${requestId} OR ${items.data}->>'revokeRequestId'=${requestId})`;}
 app.get(base+'/staffed/my-grants',scopeOptions,async(req,reply)=>{try{
  return await db.transaction(async tx=>{const actor=auth(req);await lock(tx,actor.tenantId);const a=await scopedMember(req,tx);
   const rows=await tx.select().from(items).where(and(...scope(a,scopedKind),eq(items.status,'active'),
    eq(sql<string>`${items.data}->>'operatorAccountId'`,a.userId),eq(sql<string>`${items.data}->>'membershipId'`,a.membershipId))).limit(31);
   if(rows.length>30)throw missing();const grants=[];
   for(const row of rows){try{const s=await source(tx,a,String(row.data.serviceId));await requireGrant(tx,a,s,row.id,row.version);
    grants.push({...grantProjection(row),serviceTitle:s.title,date:s.data.date,time:s.data.time});}catch(e){if(!(e instanceof Refusal))throw e;}}
   return {tenantId:a.tenantId,grants};
  });
 }catch(e){return fail(reply,e);}});
 const scopeRead=z.object({grantId:id,grantVersion:z.coerce.number().int().positive().max(2147483646)}).strict();
 app.get(base+'/staffed/:serviceId',scopeOptions,async(req,reply)=>{try{
  const {serviceId}=params.parse(req.params),q=scopeRead.parse(req.query);
  return await db.transaction(async tx=>{const actor=auth(req);await lock(tx,actor.tenantId);const a=await scopedMember(req,tx);const s=await source(tx,a,serviceId);
   const {g,desk}=await requireGrant(tx,a,s,q.grantId,q.grantVersion),linked=await confirmedAdults(tx,a,s.id),room=await occupancy(tx,a,desk.id);
   if(room.length>300)throw conflict('The coordinator must reconcile this occupancy.');
   const allowed=new Set(linked.map(row=>row.rosterId));
   return {tenantId:a.tenantId,grant:grantProjection(g),desk:projectDesk(desk),available:Math.max(0,Number(desk.data.capacity)-room.length),linked,
    inside:room.filter(r=>allowed.has(String(r.data.rosterId))).map(r=>({id:r.id,version:r.version,rosterId:r.data.rosterId,
     name:linked.find(l=>l.rosterId===r.data.rosterId)?.name??'Verified adult'}))};
  });
 }catch(e){return fail(reply,e);}});
 app.get(base+'/staffed/:serviceId/receipt/:requestId',scopeOptions,async(req,reply)=>{try{
  const {serviceId,requestId}=z.object({serviceId:id,requestId:id}).strict().parse(req.params),q=scopeRead.parse(req.query);
  return await db.transaction(async tx=>{const actor=auth(req);await lock(tx,actor.tenantId);const a=await scopedMember(req,tx);const s=await source(tx,a,serviceId);
   const {g}=await requireGrant(tx,a,s,q.grantId,q.grantVersion);
   const rows=await tx.select().from(items).where(and(...scope(a,receiptKind),eq(field('requestId'),requestId),eq(items.createdByUserId,a.userId))).limit(2);
   const r=rows[0];if(rows.length!==1||r.data.serviceId!==s.id||r.data.grantId!==g.id||r.data.grantVersion!==g.version||r.data.membershipId!==a.membershipId)throw missing();
   return {receipt:projectReceipt(r)};
  });
 }catch(e){return fail(reply,e);}});
 app.post(base+'/staffed/:serviceId',scopeOptions,async(req,reply)=>{try{
  const {serviceId}=params.parse(req.params),p=dutyCommand.parse(req.body);
  const result=await db.transaction(async tx=>{const actor=auth(req);await lock(tx,actor.tenantId);const a=await scopedMember(req,tx);const s=await source(tx,a,serviceId);
   const {g,desk}=await requireGrant(tx,a,s,p.grantId,p.grantVersion);
   const digest=hashBatch(p),prior=await tx.select().from(items).where(and(...scope(a,receiptKind),eq(field('requestId'),p.requestId))).limit(2);
   if(prior.length>1)throw conflict('Original command reference is ambiguous.');
   if(prior[0]){
    const r=prior[0];if(r.createdByUserId!==a.userId||r.data.grantId!==g.id||r.data.grantVersion!==g.version||r.data.membershipId!==a.membershipId||
     r.data.commandDigest!==digest||r.data.serviceId!==s.id)throw conflict('That command reference was already used.');
    return {receipt:projectReceipt(r),replayed:true};}
   if(desk.id!==p.deskId||desk.version!==p.deskVersion)throw conflict('The staffed door changed. Reload exact occupancy.');
   const linked=await confirmedAdults(tx,a,s.id),room=await occupancy(tx,a,desk.id);if(room.length>300)throw conflict('The coordinator must reconcile this occupancy.');
   let presence:Row;
   if(p.action==='admit'){
    if(!linked.some(row=>row.rosterId===p.rosterId&&row.accountId===p.accountId))throw missing();
    if(room.length>=Number(desk.data.capacity)||room.some(r=>r.data.accountId===p.accountId||r.data.rosterId===p.rosterId))throw conflict('Capacity is full or this adult is already inside.');
    [presence]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+presenceKind,
     title:'Private staffed adult presence',status:'inside',data:{deskId:desk.id,accountId:p.accountId,rosterId:p.rosterId}}).returning();
   }else{
    const exact=room.find(r=>r.id===p.presenceId&&r.version===p.presenceVersion);
    if(!exact||!linked.some(l=>l.rosterId===exact.data.rosterId&&l.accountId===exact.data.accountId))throw missing();
    [presence]=await tx.update(items).set({status:'departed',version:exact.version+1,updatedAt:new Date()}).where(and(eq(items.id,exact.id),eq(items.version,exact.version))).returning();
   }
   const [updated]=await tx.update(items).set({version:desk.version+1,updatedAt:new Date()}).where(and(eq(items.id,desk.id),eq(items.version,desk.version))).returning();
   if(!presence||!updated)throw conflict('The staffed door changed.');
   const [r]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+receiptKind,
    title:'Private adult desk staff action receipt',status:'recorded',data:{...p,serviceId:s.id,resultVersion:updated.version,resultRosterId:presence.data.rosterId,
     resultPresenceId:presence.id,membershipId:a.membershipId,commandDigest:digest}}).returning();
   return {receipt:projectReceipt(r),replayed:false};
  });return reply.code(result.replayed?200:201).send(result);
 }catch(e){return fail(reply,e);}});
 app.post(base+'/:serviceId/batch',{...opts,bodyLimit:16384},async(request,reply)=>{
  try {
   const {serviceId}=params.parse(request.params),input=batchCommand.parse(request.body);
   const result=await db.transaction(async tx=>{
    const actor=await batchActor(request,tx);await lock(tx,actor.tenantId);
    const ordered=[...input.entries].sort((a,b)=>('presenceId'in a?a.presenceId:a.rosterId).localeCompare('presenceId'in b?b.presenceId:b.rosterId));
    const commandDigest=hashBatch({...input,entries:ordered}),previous=await findBatch(tx,actor,serviceId,input.requestId);
    if(previous){const d=batchStored.parse(JSON.parse(String(previous.data.receipt)));if(d.commandDigest!==commandDigest)throw conflict('This exact batch reference was already used.');return {created:false,batch:await batchReceipt(tx,actor,previous)};}
    const service=await source(tx,actor,serviceId),[desk]=await tx.select().from(items).where(and(...scope(actor,deskKind),eq(field('serviceId'),serviceId),
      eq(items.id,input.deskId),eq(items.status,'open'),eq(items.version,input.deskVersion))).limit(1);
    if(!desk)throw conflict('The exact staffed door changed. Reload observed occupancy.');
    const room=await occupancy(tx,actor,desk.id);if(room.length>300)throw conflict('The operational occupancy record requires manager review.');
    const resultVersion=desk.version+1,entries=[];
    if(input.action==='admit'){
     if(service.status!=='planned'||service.version!==desk.data.serviceVersion)throw conflict('The exact service changed. No new arrivals may be entered.');
     await confirmServiceDate(tx,actor,service);
     if(new Set(input.entries.map(e=>e.rosterId)).size!==input.entries.length||new Set(input.entries.map(e=>e.accountId)).size!==input.entries.length)throw conflict('Select distinct linked adults.');
     if(!Number.isSafeInteger(Number(desk.data.capacity))||Number(desk.data.capacity)>300||room.length+input.entries.length>Number(desk.data.capacity))throw conflict('The entire reviewed batch does not fit the operational adult headcount cap.');
     for(const e of input.entries){
      if(room.some(r=>r.data.rosterId===e.rosterId||r.data.accountId===e.accountId))throw conflict('At least one selected adult is already recorded inside.');
      await exactAdult(tx,actor,e.accountId,e.rosterId);
     }
    }else if(new Set(input.entries.map(e=>e.presenceId)).size!==input.entries.length||input.entries.some(e=>!room.some(r=>r.id===e.presenceId&&r.version===e.presenceVersion&&r.data.rosterId===e.rosterId)))throw conflict('At least one exact observed adult presence changed.');
    for(const e of input.entries){
     let presence:Row;
     if('accountId'in e){
      [presence]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:'industry_v1:'+presenceKind,
        title:'Private staffed adult presence',status:'inside',data:{deskId:desk.id,accountId:e.accountId,rosterId:e.rosterId}}).returning();
     }else{
      [presence]=await tx.update(items).set({status:'departed',version:e.presenceVersion+1,updatedAt:new Date()}).where(and(
        ...scope(actor,presenceKind),eq(items.id,e.presenceId),eq(field('deskId'),desk.id),eq(items.version,e.presenceVersion),eq(items.status,'inside'))).returning();
      if(!presence)throw conflict('An exact selected presence changed.');
     }
     const [individual]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:'industry_v1:'+receiptKind,
       title:'Private adult door action receipt',status:'recorded',data:{...e,requestId:randomUUID(),action:input.action,serviceId,deskId:desk.id,deskVersion:desk.version,resultVersion,
        resultRosterId:e.rosterId,resultPresenceId:presence.id,batchRequestId:input.requestId}}).returning();
     entries.push({receiptId:individual.id,rosterId:e.rosterId,presenceId:presence.id,presenceVersion:presence.version});
    }
    const [updated]=await tx.update(items).set({version:resultVersion,updatedAt:new Date()}).where(and(...scope(actor,deskKind),
      eq(items.id,desk.id),eq(items.version,desk.version),eq(items.status,'open'))).returning();
    if(!updated)throw conflict('The exact staffed door changed.');
    const stored=batchStored.parse({requestId:input.requestId,deskId:desk.id,deskVersion:desk.version,resultVersion,serviceId,actorId:actor.userId,
      membershipId:actor.membershipId,action:input.action,commandDigest,entries});
    const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:'industry_v1:'+batchKind,
      title:'Private individually verified adult door batch',status:'recorded',data:{serviceId,requestId:input.requestId,receipt:JSON.stringify(stored)}}).returning();
    return {created:true,batch:await batchReceipt(tx,actor,saved)};
   });
   return reply.code(result.created?201:200).send({batch:result.batch});
  }catch(e){return fail(reply,e);}
 });
 app.get(base+'/:serviceId/batch/receipt/:requestId',opts,async(request,reply)=>{
  try{
   const {serviceId,requestId}=params.extend({requestId:id}).parse(request.params);
   return await db.transaction(async tx=>{const actor=await batchActor(request,tx);await lock(tx,actor.tenantId);
    const prior=await findBatch(tx,actor,serviceId,requestId);if(!prior)throw missing();return {batch:await batchReceipt(tx,actor,prior)};});
  }catch(e){return fail(reply,e);}
 });

}
