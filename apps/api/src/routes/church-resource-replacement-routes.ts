import type { FastifyInstance, FastifyReply } from 'fastify';
import { registerChurchResourceRescheduleRoutes } from './church-resource-reschedule-routes.js';
import { createHash } from 'node:crypto';
import { and,eq,sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { moduleWorkflowItems as items } from '../schema.js';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { churchScope } from '../lib/industry/church-service-handoff.js';
import { churchContract } from '../lib/industry/church.js';
import { enforceChurchResourceReservation } from '../lib/industry/church-resource-reservations.js';
import { churchEffectiveResourceOutage,churchResourceOutageOverlaps,churchResourceWindow } from '@operatoros/sdk/church-resource-window';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/resource-replacement';
const receiptKind='church_resource_replacement_receipt';
const uuid=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const pair=z.object({reservationId:uuid,reservationVersion:version,outageId:uuid,outageVersion:version,candidateId:uuid}).strict();
const confirm=pair.extend({confirmed:z.literal(true),reviewDigest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type Input=z.infer<typeof pair>;
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
class Refusal extends Error {constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'No verified booking replacement is available to this account.');
const stale=()=>new Refusal(409,'The booking, outage, or replacement changed. Refresh and review it again.');
const invalid=(message:string)=>new Refusal(409,message);
const lock=(tx:Tx,tenantId:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+tenantId+':'+slug}, 0))`);
const summary=(r:typeof items.$inferSelect)=>({title:r.title,id:r.id,code:String(r.data.code??''),version:r.version});

async function byId(tx:Tx,tenantId:string,kind:string,id:string){
  const [row]=await tx.select().from(items).where(and(...churchScope(tenantId,kind),eq(items.id,id))).limit(1);
  return row;
}
async function exactReview(tx:Tx,actor:Actor,input:Input){
  const {tenantId}=actor;
  const original=await byId(tx,tenantId,'resource_reservation',input.reservationId);
  const outage=await byId(tx,tenantId,'church_resource_outage',input.outageId);
  const candidate=await byId(tx,tenantId,'church_resource',input.candidateId);
  if(!original||!outage||!candidate||typeof original.data.resourceId!=='string'||outage.data.resourceId!==original.data.resourceId)throw missing();
  if(original.status!=='approved'||original.version!==input.reservationVersion||outage.status!=='active'||outage.version!==input.outageVersion)throw stale();
  const source=await byId(tx,tenantId,'church_resource',original.data.resourceId);
  const campusId=source?.data.campusId,zone=source?.data.campusTimeZone,category=source?.data.category;
  if(!source||source.status!=='active'||typeof campusId!=='string'||typeof zone!=='string'||(category!=='room'&&category!=='equipment'))
    throw stale();
  if(candidate.id===source.id||candidate.status!=='active'||candidate.data.campusId!==campusId||
    candidate.data.campusTimeZone!==zone||candidate.data.category!==category)
    throw invalid('Choose another active resource of the same type and campus.');
  const campus=await byId(tx,tenantId,'church_campus',campusId);
  if(!campus||campus.status!=='active'||campus.data.timeZone!==zone)throw stale();
  let nextData,oldWindow,outageWindow;
  try{
    const parsed=churchContract.resource_reservation.parse(original.data);
    nextData=churchContract.resource_reservation.parse({...parsed,resourceId:candidate.id});
    const requestState={status:'requested',data:nextData};
    churchContract.resource_reservation.validateState(requestState,undefined);
    churchContract.resource_reservation.validateState({status:'approved',data:nextData},requestState);
    churchContract.resource_reservation.validateState({status:'cancelled',data:original.data},original);
    oldWindow=churchResourceWindow(parsed,zone);
    outageWindow=churchEffectiveResourceOutage(outage.data);
  }catch{throw invalid('The original approved window could not be verified. No replacement was made.');}
  const now=Date.now();
  if(oldWindow.setup<=now||outageWindow.end<=now||!churchResourceOutageOverlaps(outageWindow,oldWindow))throw stale();
  await enforceChurchResourceReservation({tx,tenantId,slug,kind:'resource_reservation',next:{status:'approved',data:nextData},
    canManage:true,badState:invalid,notFound:missing,managerRequired:missing});
  const expiry=new Date(oldWindow.setup).toISOString();
  // Digest binds exact source/target/version and all original clock phases, never free-text notes or actor-supplied time.
  const facts={reservationId:original.id,reservationVersion:original.version,reservationTitle:original.title,originalApprovedAt:original.updatedAt.toISOString(),
    outageId:outage.id,outageVersion:outage.version,outageStartsAt:new Date(outageWindow.start).toISOString(),
    outageEndsAt:new Date(outageWindow.end).toISOString(),campusId,campus:campus.title,campusVersion:campus.version,timeZone:zone,
    source:summary(source),replacement:summary(candidate),
    window:{setupDate:nextData.date,setupStart:nextData.setupStart,useDate:nextData.useDate??nextData.date,useStart:nextData.useStart,
      useEndDate:nextData.useEndDate??nextData.date,useEnd:nextData.useEnd,resetDate:nextData.resetDate??nextData.date,resetEnd:nextData.resetEnd},
    confirmBefore:expiry};
  const reviewDigest=createHash('sha256').update(JSON.stringify([tenantId,actor.userId,facts])).digest('hex');
  return {original,nextData,facts,reviewDigest};
}
export async function registerChurchResourceReplacementRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean){
  await registerChurchResourceRescheduleRoutes(app,hasManagerAccess);
  const opts={onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:4096};
  function manager(request:unknown):Actor{
    const {tenantContext,user}=request as {tenantContext:{tenantId:string;viaPlatformRole?:boolean;membershipRole?:string|null};user:{id:string}};
    if(!hasManagerAccess(request)||tenantContext.viaPlatformRole||!['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
    return {tenantId:tenantContext.tenantId,userId:user.id};
  }
  function fail(reply:FastifyReply,e:unknown){
    if(e instanceof Refusal)return reply.code(e.status).send({error:e.message});
    if(e instanceof z.ZodError)return reply.code(400).send({error:'Select and review one exact replacement.'});
    return reply.code(503).send({error:'The booking could not be verified. Refresh the schedule and check its recorded replacement receipt before retrying.'});
  }
  app.post(base+'/review',opts,async(request,reply)=>{
    try{
      const actor=manager(request),input=pair.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const reviewed=await exactReview(tx,actor,input);
        return {review:{...reviewed.facts,digest:reviewed.reviewDigest}};
      });
    }catch(e){return fail(reply,e);}
  });
  app.post(base+'/confirm',opts,async(request,reply)=>{
    try{
      const actor=manager(request),input=confirm.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const {original,nextData,facts,reviewDigest}=await exactReview(tx,actor,input);
        if(input.reviewDigest!==reviewDigest)throw stale();
        const at=new Date();
        if(at.toISOString()>=facts.confirmBefore)throw stale();
        const [replacement]=await tx.insert(items).values({
          tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:original.createdByUserId,itemType:'industry_v1:resource_reservation',
          status:'approved',title:original.title,data:nextData,createdAt:at,updatedAt:at,
        }).returning({id:items.id,version:items.version});
        // Release only the existing hold. All original approval facts and original resource remain unchanged.
        const [released]=await tx.update(items).set({status:'cancelled',updatedAt:at,version:original.version+1}).where(and(
          ...churchScope(actor.tenantId,'resource_reservation'),eq(items.id,original.id),eq(items.status,'approved'),eq(items.version,original.version),
        )).returning({version:items.version});
        if(!released)throw stale();
        const [receipt]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
          itemType:'industry_v1:'+receiptKind,title:'Outage replacement recorded',status:'recorded',
          data:{originalId:original.id,originalApprovedVersion:original.version,originalReleasedVersion:released.version,originalApprovedAt:facts.originalApprovedAt,
            replacementId:replacement.id,replacementApprovedVersion:replacement.version,reviewDigest,
            sourceLabel:facts.source.title+' · '+facts.source.code,replacementLabel:facts.replacement.title+' · '+facts.replacement.code,
            outageId:facts.outageId,outageVersion:facts.outageVersion,recordedAt:at.toISOString(),timeZone:facts.timeZone,
            setupDate:facts.window.setupDate,setupStart:facts.window.setupStart,resetDate:facts.window.resetDate,resetEnd:facts.window.resetEnd,
            review:JSON.stringify(facts)},
        }).returning({id:items.id,data:items.data});
        return {receipt:receiptView(receipt)};
      });
    }catch(e){return fail(reply,e);}
  });
  app.get(base+'/receipt/:id',opts,async(request,reply)=>{
    try{
      const actor=manager(request),{id}=z.object({id:uuid}).parse(request.params);
      const results=await db.select({id:items.id,data:items.data}).from(items).where(and(...churchScope(actor.tenantId,receiptKind),
        eq(items.status,'recorded'),sql`(${items.data} ->> 'originalId')=${id}`,
      )).limit(2);
      if(results.length!==1)throw missing();
      return {receipt:receiptView(results[0])};
    }catch(e){return fail(reply,e);}
  });
}
function receiptView(row:{id:string;data:(typeof items.$inferSelect)['data']}){
  return {id:row.id,originalId:row.data.originalId,originalApprovedVersion:row.data.originalApprovedVersion,
    originalReleasedVersion:row.data.originalReleasedVersion,originalApprovedAt:row.data.originalApprovedAt,replacementId:row.data.replacementId,
    replacementApprovedVersion:row.data.replacementApprovedVersion,sourceLabel:row.data.sourceLabel,
    replacementLabel:row.data.replacementLabel,reviewDigest:row.data.reviewDigest,outageId:row.data.outageId,outageVersion:row.data.outageVersion,recordedAt:row.data.recordedAt,
    timeZone:row.data.timeZone,setupDate:row.data.setupDate,setupStart:row.data.setupStart,resetDate:row.data.resetDate,resetEnd:row.data.resetEnd};
}
