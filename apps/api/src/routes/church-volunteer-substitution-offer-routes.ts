import type { FastifyInstance,FastifyReply } from 'fastify';
import { and,eq,inArray,isNull,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items,tenantUsers,users } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { churchContract } from '../lib/industry/church.js';
import { enforceChurchScheduling } from '../lib/industry/church-scheduling-integrity.js';
import { churchVolunteerWindow } from '@operatoros/sdk/church-volunteer-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/volunteer-self/substitution-offers';
const kind='volunteer_substitution_offer',receiptKind='volunteer_substitution_offer_receipt';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const selection=z.object({coverageId:uuid,coverageVersion:version,serviceVersion:version,candidateId:uuid,candidateVersion:version,
  verifiedAdult:z.literal(true)}).strict();
const exact=z.object({offerId:uuid,offerVersion:version}).strict();
const respond=exact.extend({decision:z.enum(['available','decline','withdraw-availability'])}).strict();
const review=exact.extend({action:z.enum(['assign','withdraw'])}).strict();
const active=['offered','available'];
const requestKind='volunteer_substitution_request';
const requestPin=z.object({coverageId:uuid,coverageVersion:version,serviceVersion:version}).strict();
const requestReview=z.object({requestId:uuid,requestVersion:version}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];type Row=typeof items.$inferSelect;
type Actor={tenantId:string;userId:string};
class Refused extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refused(404,'No current substitution offer is available to this account.');
const stale=()=>new Refused(409,'The exact substitution, service or assignment changed. Load it again.');
const blocked=()=>new Refused(409,'The replacement is not eligible for this exact future service.');
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug},0))`);
const field=(key:string)=>sql<string>`${items.data}->>${key}`;
async function byId(tx:Tx,who:Actor,type:string,id:string) {
  const [row]=await tx.select().from(items).where(and(...churchScope(who.tenantId,type),eq(items.id,id))).limit(1);
  return row;
}
async function tenantMember(tx:Tx,who:Actor,userId:string) {
  const rows=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,who.tenantId),
    eq(tenantUsers.userId,userId),eq(users.status,'active'),isNull(users.deletedAt),inArray(tenantUsers.role,['owner','admin','member']))).limit(2).for('share');
  if(rows.length!==1)throw missing();
  return rows[0].id;
}
async function current(tx:Tx,who:Actor,input:Row['data'],requireEligibility=true) {
  const slot=await byId(tx,who,'coverage',String(input.coverageId));
  if(!slot)throw missing();
  const service=await byId(tx,who,'service',String(slot.data.serviceId));
  if(!service)throw missing();
  if(!['assigned','confirmed'].includes(slot.status)||!slot.data.volunteerId||slot.version!==input.coverageVersion||
    service.version!==input.serviceVersion||service.status!=='planned')throw stale();
  const campusId=service.data.recurringCampusId;
  const campus=typeof campusId==='string'?await byId(tx,who,'church_campus',campusId):undefined;
  const zone=campus?.data.timeZone;
  if(!campus||campus.status!=='active'||typeof zone!=='string')throw blocked();
  const window=churchVolunteerWindow(service.data,zone);
  if(!window?.knownZone||!window.duration||window.instant<=Date.now())throw blocked();
  if(input.campusVersion!==undefined&&(campus.version!==input.campusVersion||campus.id!==input.campusId))throw stale();
  const candidate=await byId(tx,who,'volunteer',String(input.candidateId));
  if(!candidate||candidate.status!=='active'||candidate.version!==input.candidateVersion||candidate.id===slot.data.volunteerId)throw stale();
  const links=await tx.select().from(items).where(and(...churchScope(who.tenantId,'volunteer_identity_link'),eq(items.status,'active'),
    eq(field('volunteerId'),candidate.id))).limit(2);
  if(links.length!==1||!uuid.safeParse(links[0].data.userId).success)throw missing();
  const link=links[0],candidateUser=String(link.data.userId),membershipId=await tenantMember(tx,who,candidateUser);
  if(input.linkId!==undefined&&(input.linkId!==link.id||input.candidateUser!==candidateUser||input.membershipId!==membershipId))throw stale();
  const next={status:'assigned',data:churchContract.coverage.parse({...slot.data,volunteerId:candidate.id,assignment:candidate.title})};
  churchContract.coverage.validateState(next,slot);
  if(requireEligibility)await enforceChurchScheduling({tx,tenantId:who.tenantId,slug,kind:'coverage',next,current:slot,badState:blocked,notFound:blocked});
  return {slot,service,campus,zone,candidate,candidateUser,link,membershipId,next,instant:window.instant};
}
const minimal=(offer:Row)=>({id:offer.id,version:offer.version,status:offer.status,coverageId:offer.data.coverageId});
async function record(tx:Tx,who:Actor,offer:Row,status:string) {
  const [saved]=await tx.update(items).set({status,version:offer.version+1,updatedAt:new Date()}).where(and(
    ...churchScope(who.tenantId,kind),eq(items.id,offer.id),eq(items.version,offer.version),
  )).returning();
  if(!saved)throw stale();
  await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,itemType:'industry_v1:'+receiptKind,
    title:'Private substitution offer change',status:'recorded',data:{offerId:offer.id,beforeVersion:offer.version,afterVersion:saved.version,decision:status}});
  return saved;
}
export async function registerChurchVolunteerSubstitutionOfferRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean,linkedIdentity:(tx:Tx,who:Actor)=>Promise<{volunteerId:string;linkId:string;membershipId:string}|null>) {
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},
    preHandler:[requireTenantMember],bodyLimit:4096};
  const managerOpts={...opts,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  async function auth(request:unknown,manager=false){
    const {tenantContext,user,authSession}=request as {tenantContext:{tenantId:string;viaPlatformRole:boolean};user:{id:string};authSession?:{sessionType:string;moduleId?:string}};
    if(tenantContext.viaPlatformRole||(manager&&!hasManagerAccess(request))||
      (authSession?.sessionType==='module'&&authSession.moduleId!==slug)||!await tenantHasModuleEntitlement(tenantContext.tenantId,slug))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id};
  }
  function fail(reply:FastifyReply,e:unknown) {
    if(e instanceof Refused)return reply.code(e.status).send({error:e.message});
    if(e instanceof z.ZodError)return reply.code(400).send({error:'Check the exact offer and assignment fields.'});
    return reply.code(503).send({error:'The private substitution could not be confirmed.'});
  }
  const requestSummary=(row:Row)=>({id:row.id,version:row.version,status:row.status,coverageId:row.data.coverageId,coverageVersion:row.data.coverageVersion});
  async function openRequests(tx:Tx,who:Actor,coverageId:string,coverageVersion:number){
    return tx.select().from(items).where(and(...churchScope(who.tenantId,requestKind),eq(field('coverageId'),coverageId),
      eq(field('coverageVersion'),String(coverageVersion)),eq(items.status,'requested'))).limit(2);
  }
  async function closeRequest(tx:Tx,who:Actor,row:Row,status:string,coverageResultVersion?:number){
    const [saved]=await tx.update(items).set({status,version:row.version+1,updatedAt:new Date()}).where(and(
      ...churchScope(who.tenantId,requestKind),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'requested'))).returning();
    if(!saved)throw stale();
    await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,
      itemType:'industry_v1:volunteer_substitution_request_receipt',title:'Private substitution request decision',status:'recorded',
      data:{requestId:row.id,requestVersion:row.version,resultVersion:saved.version,coverageId:row.data.coverageId,
        coverageVersion:row.data.coverageVersion,decision:status,...(coverageResultVersion?{coverageResultVersion}:{})}});
    return saved;
  }
  app.get(base+'/requests/manage',managerOpts,async(request,reply)=>{
    try{
      const who=await auth(request,true);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await tenantMember(tx,who,who.userId);
        const rows=await tx.select().from(items).where(and(...churchScope(who.tenantId,requestKind),eq(items.status,'requested'))).limit(101);
        if(rows.length>100)throw new Refused(409,'Too many requests to verify at once. Review individual roles.');
        const requests=[];
        for(const row of rows){
          const slot=await byId(tx,who,'coverage',String(row.data.coverageId));
          const service=slot?await byId(tx,who,'service',String(slot.data.serviceId)):undefined;
          if(!slot||!service||slot.version!==row.data.coverageVersion||slot.data.volunteerId!==row.data.volunteerId||
            service.version!==row.data.serviceVersion||service.status!=='planned'||!['assigned','confirmed'].includes(slot.status))continue;
          requests.push({...requestSummary(row),serviceId:service.id,serviceVersion:service.version,role:slot.title,
            service:service.title,date:service.data.date,time:service.data.time});
        }
        return {requests};
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/requests',opts,async(request,reply)=>{
    try{
      const who=await auth(request);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const identity=await linkedIdentity(tx,who);
        if(!identity)throw missing();
        const rows=await tx.select().from(items).where(and(...churchScope(who.tenantId,requestKind),eq(items.createdByUserId,who.userId),
          eq(field('linkId'),identity.linkId),eq(field('membershipId'),identity.membershipId))).orderBy(sql`${items.createdAt} desc`).limit(50);
        const requests=[];
        for(const row of rows){
          const slot=await byId(tx,who,'coverage',String(row.data.coverageId));
          const service=slot?await byId(tx,who,'service',String(slot.data.serviceId)):undefined;
          const current=row.status!=='requested'||(!!slot&&!!service&&slot.version===row.data.coverageVersion&&slot.data.volunteerId===identity.volunteerId&&service.version===row.data.serviceVersion&&service.status==='planned');
          requests.push({...requestSummary(row),status:current?row.status:'superseded'});
        }
        return {requests};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/request',opts,async(request,reply)=>{
    try{
      const who=await auth(request),input=requestPin.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const identity=await linkedIdentity(tx,who);
        if(!identity)throw missing();
        const slot=await byId(tx,who,'coverage',input.coverageId);
        if(!slot||slot.data.volunteerId!==identity.volunteerId)throw missing();
        const service=await byId(tx,who,'service',String(slot.data.serviceId));
        if(!service||service.version!==input.serviceVersion||service.status!=='planned'||slot.version!==input.coverageVersion||
          !['assigned','confirmed'].includes(slot.status))throw stale();
        const campus=typeof service.data.recurringCampusId==='string'?await byId(tx,who,'church_campus',service.data.recurringCampusId):undefined;
        const zone=campus?.data.timeZone;
        const window=typeof zone==='string'?churchVolunteerWindow(service.data,zone):null;
        if(!campus||campus.status!=='active'||!window?.knownZone||!window.duration||window.instant<=Date.now())throw blocked();
        const rows=await openRequests(tx,who,slot.id,slot.version);
        if(rows.length){
          if(rows.length===1&&rows[0].createdByUserId===who.userId&&rows[0].data.linkId===identity.linkId&&
            rows[0].data.membershipId===identity.membershipId&&rows[0].data.serviceVersion===service.version)return {request:requestSummary(rows[0])};
          throw stale();
        }
        const [saved]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,
          itemType:'industry_v1:'+requestKind,title:'Private request for replacement',status:'requested',
          data:{...input,...identity}}).returning();
        return {request:requestSummary(saved)};
      });
    }catch(e){return fail(reply,e);}
  });
  for(const manager of [false,true]){
    app.post(base+(manager?'/request/dismiss':'/request/withdraw'),manager?managerOpts:opts,async(request,reply)=>{
      try{
        const who=await auth(request,manager),input=requestReview.parse(request.body);
        return await db.transaction(async tx=>{
          await lock(tx,who.tenantId);
          const row=await byId(tx,who,requestKind,input.requestId);
          if(!row)throw missing();
          if(manager)await tenantMember(tx,who,who.userId);
          else{
            const identity=await linkedIdentity(tx,who);
            if(!identity||row.createdByUserId!==who.userId||row.data.linkId!==identity.linkId||row.data.membershipId!==identity.membershipId)throw missing();
          }
          const status=manager?'dismissed':'withdrawn';
          if(row.status===status&&row.version===input.requestVersion+1)return {request:requestSummary(row)};
          if(row.version!==input.requestVersion||row.status!=='requested')throw stale();
          return {request:requestSummary(await closeRequest(tx,who,row,status))};
        });
      }catch(e){return fail(reply,e);}
    });
  }
  app.get(base,opts,async(request,reply)=>{
    try{
      const who=await auth(request);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const membershipId=await tenantMember(tx,who,who.userId);
        const rows=await tx.select().from(items).where(and(...churchScope(who.tenantId,kind),inArray(items.status,active),
          eq(field('candidateUser'),who.userId),eq(field('membershipId'),membershipId))).limit(21);
        if(rows.length>20)throw new Refused(409,'Too many private offers to verify. Ask a manager to review your schedule.');
        const offers=[];
        for(const offer of rows){
          try{
            // Let the exact named volunteer retract an existing response even after a new scheduling conflict.
            const o=await current(tx,who,offer.data,offer.status!=='available');
            offers.push({id:offer.id,version:offer.version,status:offer.status,role:o.slot.title,service:o.service.title,
              date:o.service.data.date,time:o.service.data.time,zone:o.zone});
          }catch(e){if(!(e instanceof Refused))throw e;}
        }
        return {offers};
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/manage/:coverageId',managerOpts,async(request,reply)=>{
    try{
      const who=await auth(request,true),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await tenantMember(tx,who,who.userId);
        const slot=await byId(tx,who,'coverage',coverageId);
        if(!slot)throw missing();
        const rows=await tx.select().from(items).where(and(...churchScope(who.tenantId,kind),eq(field('coverageId'),slot.id),
          eq(field('coverageVersion'),String(slot.version)),inArray(items.status,active))).limit(2);
        if(rows.length>1)throw stale();
        const offer=rows[0];
        const requests=await openRequests(tx,who,slot.id,slot.version);
        if(requests.length>1)throw stale();
        const request=requests[0]?requestSummary(requests[0]):null;
        if(!offer)return {offer:null,request};
        const person=await byId(tx,who,'volunteer',String(offer.data.candidateId));
        return {offer:{...minimal(offer),candidate:person?.title??'Unavailable roster entry'},request};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/offer',managerOpts,async(request,reply)=>{
    try{
      const who=await auth(request,true),input=selection.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await tenantMember(tx,who,who.userId);
        const o=await current(tx,who,input);
        if(o.candidateUser===who.userId)throw missing();
        const rows=await tx.select().from(items).where(and(...churchScope(who.tenantId,kind),eq(field('coverageId'),o.slot.id),
          eq(field('coverageVersion'),String(o.slot.version)),inArray(items.status,active))).limit(2);
        if(rows.length){
          if(rows.length===1&&rows[0].createdByUserId===who.userId&&rows[0].data.candidateId===o.candidate.id&&
            rows[0].data.linkId===o.link.id&&rows[0].data.serviceVersion===o.service.version)
            return {offer:minimal(rows[0])};
          throw new Refused(409,'This exact role already has a pending offer. Withdraw it before choosing someone else.');
        }
        const [offer]=await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,
          itemType:'industry_v1:'+kind,title:'Private conditional substitution offer',status:'offered',
          data:{...input,campusId:o.campus.id,campusVersion:o.campus.version,candidateUser:o.candidateUser,linkId:o.link.id,membershipId:o.membershipId}}).returning();
        return {offer:minimal(offer)};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/respond',opts,async(request,reply)=>{
    try{
      const who=await auth(request),input=respond.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);
        const offer=await byId(tx,who,kind,input.offerId);
        if(!offer||offer.data.candidateUser!==who.userId||offer.data.membershipId!==await tenantMember(tx,who,who.userId))throw missing();
        const retract=input.decision==='withdraw-availability';
        const status=retract?'availability-withdrawn':input.decision;
        // This transition removes permission to ratify; it never alters the current duty.
        await current(tx,who,offer.data,!retract);
        if(offer.status===status&&offer.version===input.offerVersion+1)return {offer:minimal(offer)};
        if(offer.version!==input.offerVersion||offer.status!==(retract?'available':'offered'))throw stale();
        return {offer:minimal(await record(tx,who,offer,status))};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/manage',managerOpts,async(request,reply)=>{
    try{
      const who=await auth(request,true),input=review.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,who.tenantId);await tenantMember(tx,who,who.userId);
        const offer=await byId(tx,who,kind,input.offerId);
        if(!offer||offer.data.candidateUser===who.userId)throw missing();
        const final=input.action==='assign'?'applied':'withdrawn';
        if(offer.status===final&&offer.version===input.offerVersion+1)return {offer:minimal(offer)};
        if(offer.version!==input.offerVersion||!active.includes(offer.status))throw stale();
        if(input.action==='withdraw')return {offer:minimal(await record(tx,who,offer,final))};
        if(offer.status!=='available')throw stale();
        const o=await current(tx,who,offer.data);
        if(o.instant<=Date.now())throw blocked();
        const [advanced]=await tx.update(items).set({status:'assigned',version:o.slot.version+1,data:o.next.data,updatedAt:new Date()}).where(and(
          ...churchScope(who.tenantId,'coverage'),eq(items.id,o.slot.id),eq(items.version,o.slot.version),
        )).returning({version:items.version});
        if(!advanced)throw stale();
        await tx.insert(items).values({tenantId:who.tenantId,moduleSlug:slug,createdByUserId:who.userId,itemType:'industry_v1:coverage_receipt',
          title:o.slot.title,status:'recorded',data:{coverageId:o.slot.id,serviceId:o.service.id,fromStatus:o.slot.status,toStatus:'assigned',
            previous:String(o.slot.data.assignment??''),replacement:o.candidate.title,previousVolunteerId:o.slot.data.volunteerId,
            replacementVolunteerId:o.candidate.id,version:advanced.version,source:'private-available-substitute',offerId:offer.id}});
        const requests=await openRequests(tx,who,o.slot.id,o.slot.version);
        if(requests.length>1)throw stale();
        if(requests[0]&&requests[0].data.serviceVersion===o.service.version)
          await closeRequest(tx,who,requests[0],'fulfilled',advanced.version);
        return {offer:minimal(await record(tx,who,offer,final))};
      });
    }catch(e){return fail(reply,e);}
  });
}
