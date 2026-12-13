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
export async function registerChurchVolunteerSubstitutionOfferRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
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
        if(!offer)return {offer:null};
        const person=await byId(tx,who,'volunteer',String(offer.data.candidateId));
        return {offer:{...minimal(offer),candidate:person?.title??'Unavailable roster entry'}};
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
        return {offer:minimal(await record(tx,who,offer,final))};
      });
    }catch(e){return fail(reply,e);}
  });
}
