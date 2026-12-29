import {createHash} from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {churchRoleMaterialIds,churchRoleMaterialPack,exactChurchRoleMaterial} from '@operatoros/sdk/church-role-material-packs';
import {registerChurchPrivateCalendarSubscription} from './church-volunteer-private-calendar-routes.js';
import { registerChurchVolunteerSubstitutionOfferRoutes } from './church-volunteer-substitution-offer-routes.js';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db.js';
import { activityFeed, moduleWorkflowItems as items, tenantUsers, users } from '../schema.js';
import { requireTenantMember, requireTenantModuleAccess, requireTenantModuleWriteAccess } from '../lib/tenant-auth.js';
import { tenantHasModuleEntitlement } from '../lib/tenant-entitlements.js';
import { registerChurchSelfAvailabilityRoutes } from './church-volunteer-self-availability-routes.js';
import { churchVolunteerCalendarAttachment } from '../lib/industry/church-volunteer-calendar.js';
import { enforceChurchScheduling } from '../lib/industry/church-scheduling-integrity.js';

const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations/volunteer-self';
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor={tenantId:string;userId:string};
const authority=(request:unknown):Actor=>{
  const {tenantContext,user}=request as {tenantContext:{tenantId:string};user:{id:string}};
  return {tenantId:tenantContext.tenantId,userId:user.id};
};
const scope=(tenantId:string,kind:string)=>[
  eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,'industry_v1:'+kind),isNull(items.deletedAt),
];
const json=(field:'userId'|'volunteerId'|'serviceId'|'requestId'|'coverageId')=>sql<string>`${items.data} ->> ${field}`;
const lock=(tx:Tx,id:string)=>tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'industry-v1:'+id+':'+slug}, 0))`);
const uuid=z.string().uuid();
const version=z.number().int().positive().max(2_147_483_646);
const linkSchema=z.discriminatedUnion('action',[
  z.object({action:z.literal('link'),userId:uuid,volunteerId:uuid,verifiedPair:z.object({membershipId:uuid,rosterVersion:version}).strict().optional()}).strict(),
  z.object({action:z.literal('revoke'),userId:uuid,volunteerId:uuid}).strict(),
]);
const responseSchema=z.object({coverageId:uuid,coverageVersion:version,serviceVersion:version,requestId:uuid,
  response:z.enum(['accept','decline'])}).strict();
class Refusal extends Error { constructor(readonly status:number,message:string){super(message);} }
const notFound=()=>new Refusal(404,'No available volunteer assignment matches this request.');
const badState=(message:string)=>new Refusal(409,message);
function failure(reply:FastifyReply,error:unknown) {
  if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the required volunteer response fields.'});
  throw error;
}
async function member(tx:Tx,actor:Actor) {
  const rows=await tx.select({id:tenantUsers.id}).from(tenantUsers).innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(
    eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,actor.userId),inArray(tenantUsers.role,['owner','admin','member']),
    eq(users.status,'active'),isNull(users.deletedAt),
  )).limit(2).for('share');
  if(rows.length!==1)throw notFound();
  return rows[0].id;
}
async function linkedIdentity(tx:Tx,actor:Actor) {
  const membershipId=await member(tx,actor);
  const rows=await tx.select({id:items.id,data:items.data}).from(items).where(and(
    ...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),eq(json('userId'),actor.userId),
  )).limit(2);
  if(rows.length!==1)return null;
  const row=rows[0],volunteerId=String(row.data.volunteerId??'');
  // Existing legacy links are not rewritten. New links, and all newly
  // recorded response receipts, bind the exact current membership.
  if(!uuid.safeParse(volunteerId).success||
    (row.data.membershipId!==undefined&&row.data.membershipId!==membershipId))return null;
  const [active]=await tx.select({id:items.id}).from(items).where(and(
    ...scope(actor.tenantId,'volunteer'),eq(items.id,volunteerId),eq(items.status,'active'),
  )).limit(1);
  const aliases=await tx.select({id:items.id}).from(items).where(and(
    ...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),eq(json('volunteerId'),volunteerId),
  )).limit(2);
  return active&&aliases.length===1&&aliases[0].id===row.id?{volunteerId:active.id,linkId:row.id,membershipId}:null;
}
async function linkedRoster(tx:Tx,actor:Actor) {
  return (await linkedIdentity(tx,actor))?.volunteerId??null;
}
type ResponseCommand=z.infer<typeof responseSchema>;
type LinkedIdentity=NonNullable<Awaited<ReturnType<typeof linkedIdentity>>>;
async function originalResponse(tx:Tx,actor:Actor,identity:LinkedIdentity,input:ResponseCommand){
 const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,'volunteer_self_receipt'),
  eq(items.createdByUserId,actor.userId),eq(items.status,'recorded'),eq(json('requestId'),input.requestId))).limit(2);
 if(rows.length>1)throw badState('The response reference requires coordinator review.');
 const row=rows[0];if(!row)return null;
 // Do not transfer recorded response history across a revoked/recreated link,
 // a new membership, another volunteer, or an unbound legacy receipt.
 if(row.data.volunteerId!==identity.volunteerId||row.data.identityLinkId!==identity.linkId||
    row.data.membershipId!==identity.membershipId)throw notFound();
 if(Object.entries(input).some(([key,value])=>row.data[key]!==value))
  throw badState('This response reference was already used. Refresh before responding.');
 return row;
}
async function applyVolunteerResponse(tx:Tx,actor:Actor,identity:LinkedIdentity,input:ResponseCommand){
  const volunteer=identity.volunteerId;
  const [row]=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(items.id,input.coverageId),
    eq(json('volunteerId'),volunteer),inArray(items.status,['assigned','confirmed']))).limit(1);
  if(!row)throw notFound();
  const [service]=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),
    eq(items.id,String(row.data.serviceId)),eq(items.status,'planned'))).limit(1);
  if(!service)throw notFound();
  if(row.version!==input.coverageVersion||service.version!==input.serviceVersion||input.response==='accept'&&row.status!=='assigned')
    throw badState('This assignment or its service changed. Refresh before responding.');
  const status=input.response==='accept'?'confirmed':'open';
  const data=status==='confirmed'?row.data:{...row.data,assignment:'',volunteerId:''};
  await enforceChurchScheduling({tx,tenantId:actor.tenantId,slug,kind:'coverage',current:row,next:{status,data},badState,notFound});
  await tx.update(items).set({status,data,version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
  await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
    itemType:'industry_v1:coverage_receipt',title:row.title,status:'recorded',data:{coverageId:row.id,serviceId:service.id,
      fromStatus:row.status,toStatus:status,previous:String(row.data.assignment??''),replacement:String(data.assignment??''),
      previousVolunteerId:volunteer,replacementVolunteerId:status==='confirmed'?volunteer:null,version:row.version+1,
      source:'volunteer-self-'+input.response}});
  const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
    itemType:'industry_v1:volunteer_self_receipt',title:'Volunteer response',status:'recorded',
    data:{...input,volunteerId:volunteer,identityLinkId:identity.linkId,membershipId:identity.membershipId}}).returning();
  await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,action:'church_volunteer_responded',
    entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug,response:input.response,version:row.version+1}});
  return {response:input.response,receiptId:saved.id};
}
const batchSchema=z.object({batchId:uuid,confirmed:z.literal(true),responses:z.array(responseSchema).min(2).max(12)
 .refine(rows=>new Set(rows.map(r=>r.coverageId)).size===rows.length&&new Set(rows.map(r=>r.requestId)).size===rows.length)}).strict();
const batchResultSchema=responseSchema.extend({receiptId:uuid,resultingCoverageVersion:z.number().int().positive(),recordedAt:z.string()}).strict();
const batchReceiptKind='volunteer_self_batch_receipt';
async function originalBatch(tx:Tx,actor:Actor,identity:LinkedIdentity,batchId:string){
 const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,batchReceiptKind),eq(items.createdByUserId,actor.userId),
   eq(items.status,'recorded'),sql`${items.data}->>'batchId'=${batchId}`)).limit(2);
 if(rows.length>1)throw badState('This batch requires coordinator review.');const row=rows[0];if(!row)return null;
 if(row.data.volunteerId!==identity.volunteerId||row.data.identityLinkId!==identity.linkId||row.data.membershipId!==identity.membershipId)throw notFound();
 let command:unknown=row.data.command,storedResults:unknown=row.data.results;
 try{
   if(typeof row.data.commandJson==='string')command=JSON.parse(row.data.commandJson);
   if(typeof row.data.resultsJson==='string')storedResults=JSON.parse(row.data.resultsJson);
 }catch{throw badState('This original batch could not be verified.');}
 const body=batchSchema.safeParse(command),results=z.array(batchResultSchema).min(2).max(12).safeParse(storedResults);
 if(!body.success||!results.success||body.data.batchId!==batchId||results.data.length!==body.data.responses.length||
   body.data.responses.some((r,i)=>Object.entries(r).some(([k,v])=>results.data[i][k as keyof ResponseCommand]!==v)||results.data[i].resultingCoverageVersion!==r.coverageVersion+1))throw badState('This original batch could not be verified.');
 return {command:body.data,view:{batchId,receiptId:row.id,results:results.data}};
}
export async function registerChurchVolunteerSelfRoutes(app:FastifyInstance,hasManagerAccess:(request:unknown)=>boolean) {
  await registerChurchSelfAvailabilityRoutes(app,hasManagerAccess);
  registerChurchPrivateCalendarSubscription(app,linkedIdentity);
  await registerChurchVolunteerSubstitutionOfferRoutes(app,hasManagerAccess,linkedIdentity);
  const noCache=async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');};
  const sameModule=async (request:unknown,reply:FastifyReply)=>{
    const {authSession}=request as {authSession?:{sessionType:string;moduleId?:string}};
    if(authSession?.sessionType==='module'&&authSession.moduleId!==slug)
      return reply.code(403).send({error:'This session is bound to a different module.'});
  };
  const home={onRequest:noCache,preHandler:[requireTenantMember,sameModule],bodyLimit:4096};
  const manager={...home,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess]};
  // Resolve one exact existing account inside the selected organization. No roster
  // linking, invitation, email delivery, enumeration or authority is granted by lookup.
  app.post(base+'/link-lookup',{...manager,bodyLimit:1024},async(request,reply)=>{
    try{
      const context=(request as {tenantContext?:{viaPlatformRole?:boolean}}).tenantContext;
      if(!context||context.viaPlatformRole||!hasManagerAccess(request))throw new Refusal(403,'Only a Church Ops manager can verify the exact roster account.');
      const actor=authority(request),input=z.object({volunteerId:uuid,rosterVersion:version,
        email:z.string().trim().max(254).email().transform(v=>v.toLowerCase())}).strict().parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await member(tx,actor);
        const [roster]=await tx.select({id:items.id,version:items.version,title:items.title}).from(items).where(and(
          ...scope(actor.tenantId,'volunteer'),eq(items.id,input.volunteerId),eq(items.version,input.rosterVersion),eq(items.status,'active'))).limit(1);
        if(!roster)throw notFound();
        const candidates=await tx.select({userId:users.id,membershipId:tenantUsers.id,name:users.name}).from(tenantUsers)
          .innerJoin(users,eq(users.id,tenantUsers.userId)).where(and(eq(tenantUsers.tenantId,actor.tenantId),
            inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt),
            sql`lower(${users.email})=${input.email}`)).limit(2).for('share');
        if(candidates.length!==1)throw notFound();
        const account=candidates[0];
        return {userId:account.userId,membershipId:account.membershipId,volunteerId:roster.id,rosterVersion:roster.version,
          name:account.name.includes('@')?'Verified organization member':account.name};
      });
    }catch(error){return failure(reply,error);}
  });
  app.get(base+'/link',manager,async(request,reply)=>{
    try {
      if(!hasManagerAccess(request))throw new Refusal(403,'Only a Church Ops manager can review a roster account.');
      const input=z.object({userId:uuid,volunteerId:uuid}).strict().parse(request.query),actor=authority(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const active=await tx.select({data:items.data}).from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),
          eq(items.status,'active'),or(eq(json('userId'),input.userId),eq(json('volunteerId'),input.volunteerId)))).limit(2);
        if(active.length===1&&active[0].data.userId===input.userId&&active[0].data.volunteerId===input.volunteerId)
          return {...input,state:'linked'};
        const [memberRow]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(
          eq(tenantUsers.tenantId,actor.tenantId),eq(tenantUsers.userId,input.userId))).limit(1);
        const [roster]=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'volunteer'),
          eq(items.id,input.volunteerId),eq(items.status,'active'))).limit(1);
        return {...input,state:!memberRow||!roster?'unavailable':active.length?'conflict':'available'};
      });
    }catch(error){return failure(reply,error);}
  });
  app.post(base+'/link',manager,async(request,reply)=>{
    try {
      if(!hasManagerAccess(request))throw new Refusal(403,'Only a Church Ops manager can link a roster account.');
      const input=linkSchema.parse(request.body),actor=authority(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const active=await tx.select().from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),
          eq(items.status,'active'),or(eq(json('userId'),input.userId),eq(json('volunteerId'),input.volunteerId)))).limit(2);
        const exact=active.find(row=>row.data.userId===input.userId&&row.data.volunteerId===input.volunteerId);
        if(input.action==='revoke') {
          if(!exact)throw notFound();
          await tx.update(items).set({status:'revoked',version:exact.version+1,updatedAt:new Date()}).where(eq(items.id,exact.id));
          await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
            action:'church_volunteer_link_revoked',entityType:exact.itemType,entityId:exact.id,metadata:{moduleSlug:slug}});
          return {linked:false};
        }
        const membershipId=await member(tx,{...actor,userId:input.userId});
        const [roster]=await tx.select({id:items.id,version:items.version}).from(items).where(and(...scope(actor.tenantId,'volunteer'),
          eq(items.id,input.volunteerId),eq(items.status,'active'))).limit(1);
        if(!roster)throw notFound();
        if(input.verifiedPair&&(input.verifiedPair.membershipId!==membershipId||input.verifiedPair.rosterVersion!==roster.version))
          throw badState('The verified account membership or roster entry changed. Look up and review the exact pair again.');
        if(exact){if(exact.data.membershipId!==undefined&&exact.data.membershipId!==membershipId)throw badState('The member link belongs to a previous membership. Revoke that exact link before linking again.');return {linked:true};}
        if(active.length)throw badState('This account or roster entry already has an active link. Revoke that exact link first.');
        const [linked]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,
          moduleSlug:slug,itemType:'industry_v1:volunteer_identity_link',title:'Volunteer account link',status:'active',
          data:{userId:input.userId,volunteerId:input.volunteerId,membershipId}}).returning();
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
          action:'church_volunteer_link_created',entityType:linked.itemType,entityId:linked.id,metadata:{moduleSlug:slug}});
        return {linked:true};
      });
    } catch(error) {return failure(reply,error);}
  });

  app.get(base,home,async(request,reply)=>{
    try {
      const actor=authority(request);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const volunteer=await linkedRoster(tx,actor);
        if(!volunteer)return {assignments:[]};
        const planned=tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'service'),eq(items.status,'planned')));
        const coverage=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(json('volunteerId'),volunteer),
          inArray(items.status,['assigned','confirmed']),sql`${json('serviceId')} in (select id::text from (${planned}) as planned)`)).limit(201);
        if(coverage.length>200)throw badState('Too many open assignments. Ask a workspace manager to review your schedule.');
        if(!coverage.length)return {assignments:[]};
        const services=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),
          inArray(items.id,coverage.map(row=>String(row.data.serviceId)))));
        return {assignments:coverage.flatMap(row=>{
          const service=services.find(candidate=>candidate.id===row.data.serviceId);
          return service?[{coverageId:row.id,coverageVersion:row.version,serviceVersion:service.version,
            role:row.title,service:service.title,date:service.data.date,time:service.data.time,
            location:service.data.location,status:row.status}]:[];
        }).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.time).localeCompare(String(b.time)))};
      });
    } catch(error) {return failure(reply,error);}
  });


  // Fixed operational steps only: no attachments, URLs, staff prose or contact details.
  const materialSteps=z.array(z.enum(['check-in','check-equipment','review-cues','reset-station'])).min(1).max(4)
    .refine(steps=>new Set(steps).size===steps.length);
  const briefVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
  const briefRead=z.object({coverageVersion:briefVersion,serviceVersion:briefVersion}).strict();
  const materialKind='volunteer_role_brief', withdrawalKind='volunteer_role_brief_withdrawal';
  const materialInput=z.discriminatedUnion('action',[
    z.object({action:z.literal('publish'),coverageId:uuid,coverageVersion:version,serviceVersion:version,steps:materialSteps,basis:uuid.nullable(),adultRoleAttested:z.literal(true),materialPackId:z.enum(churchRoleMaterialIds).optional()}).strict(),
    z.object({action:z.literal('withdraw'),coverageId:uuid,coverageVersion:version,serviceVersion:version,briefId:uuid}).strict(),
  ]);
  async function currentRole(tx:Tx,actor:Actor,id:string) {
    const [coverage]=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(items.id,id),eq(items.status,'confirmed'))).limit(1);
    if(!coverage)throw notFound();
    const [service]=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),
      eq(items.id,String(coverage.data.serviceId)),eq(items.status,'planned'))).limit(1);
    if(!service)throw notFound();
    return {coverage,service};
  }
  async function latestBrief(tx:Tx,actor:Actor,id:string) {
    const rows=await tx.select().from(items).where(and(eq(items.tenantId,actor.tenantId),eq(items.moduleSlug,slug),
      inArray(items.itemType,['industry_v1:'+materialKind,'industry_v1:'+withdrawalKind]),
      isNull(items.deletedAt),eq(json('coverageId'),id))).orderBy(sql`${items.version} desc`).limit(1);
    return rows[0];
  }
  const applies=(row:typeof items.$inferSelect,coverageVersion:number, serviceVersion:number)=>
    row.itemType==='industry_v1:'+materialKind&&row.data.coverageVersion===coverageVersion&&row.data.serviceVersion===serviceVersion;
  // A pack is more than the legacy checklist: bind the current exact adult
  // recipient's membership incarnation, link and signed acceptance receipt.
  async function packAuthority(tx:Tx,actor:Actor,coverage:typeof items.$inferSelect,service:typeof items.$inferSelect){
    const links=await tx.select().from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),eq(items.status,'active'),
      eq(json('volunteerId'),String(coverage.data.volunteerId)))).limit(2);
    if(links.length!==1||!uuid.safeParse(links[0].data.userId).success)throw notFound();
    const recipient=String(links[0].data.userId),identity=await linkedIdentity(tx,{...actor,userId:recipient});
    if(!identity||identity.linkId!==links[0].id||links[0].data.membershipId!==identity.membershipId)throw notFound();
    const receipts=await tx.select().from(items).where(and(...scope(actor.tenantId,'volunteer_self_receipt'),eq(items.createdByUserId,recipient),
      eq(items.status,'recorded'),eq(json('coverageId'),coverage.id),eq(json('volunteerId'),identity.volunteerId),
      sql`${items.data}->>'identityLinkId'=${identity.linkId}`,sql`${items.data}->>'membershipId'=${identity.membershipId}`,
      sql`${items.data}->>'response'='accept'`,sql`${items.data}->>'coverageVersion'=${String(coverage.version-1)}`,
      sql`${items.data}->>'serviceVersion'=${String(service.version)}`)).limit(2);
    if(receipts.length!==1)throw notFound();
    await enforceChurchScheduling({tx,tenantId:actor.tenantId,slug,kind:'coverage',current:{...coverage,status:'assigned'},
      next:{status:'confirmed',data:coverage.data},badState,notFound});
    return {packRecipientId:recipient,packMembershipId:identity.membershipId,packLinkId:identity.linkId,packAcceptanceId:receipts[0].id};
  }
  function packSnapshot(row:typeof items.$inferSelect){
    if(row.data.materialPackId===undefined&&row.data.materialPackSnapshot===undefined)return null;
    let material:unknown;
    try{material=JSON.parse(String(row.data.materialPackSnapshot));}catch{throw notFound();}
    if(!exactChurchRoleMaterial(material)||material.id!==row.data.materialPackId)throw notFound();
    return material;
  }
  function matchesPackBinding(row:typeof items.$inferSelect,binding:Awaited<ReturnType<typeof packAuthority>>){
    return Object.entries(binding).every(([key,value])=>row.data[key]===value);
  }
  async function ownBrief(tx:Tx,actor:Actor,coverageId:string,expected:{coverageVersion:number;serviceVersion:number}){
    const volunteer=await linkedRoster(tx,actor);
    if(!volunteer)throw notFound();
    const links=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'volunteer_identity_link'),
      eq(items.status,'active'),eq(json('userId'),actor.userId),eq(json('volunteerId'),volunteer))).limit(2);
    if(links.length!==1)throw notFound();
    const [link]=links;
    const {coverage,service}=await currentRole(tx,actor,coverageId);
    if(coverage.data.volunteerId!==volunteer)throw notFound();
    const [receipt]=await tx.select({id:items.id}).from(items).where(and(...scope(actor.tenantId,'volunteer_self_receipt'),
      eq(items.createdByUserId,actor.userId),eq(items.status,'recorded'),eq(json('coverageId'),coverage.id),
      eq(json('volunteerId'),volunteer),sql`${items.data}->>'identityLinkId' = ${link.id}`,sql`${items.data}->>'response' = 'accept'`,
      sql`${items.data}->>'coverageVersion' = ${String(coverage.version-1)}`,
      sql`${items.data}->>'serviceVersion' = ${String(service.version)}`)).limit(1);
    if(!receipt)throw notFound();
    if(expected.coverageVersion!==coverage.version||expected.serviceVersion!==service.version)
      throw badState('The assignment changed. Load your assignments again.');
    await enforceChurchScheduling({tx,tenantId:actor.tenantId,slug,kind:'coverage',current:{...coverage,status:'assigned'},
      next:{status:'confirmed',data:coverage.data},badState,notFound});
    const brief=await latestBrief(tx,actor,coverage.id);
    const stored=brief&&applies(brief,coverage.version,service.version)?materialSteps.safeParse(String(brief.data.steps).split(',')):null;
    if(!stored?.success)throw notFound();
    const material=packSnapshot(brief);
    if(material){
      const binding=await packAuthority(tx,actor,coverage,service);
      if(binding.packRecipientId!==actor.userId||binding.packAcceptanceId!==receipt.id||!matchesPackBinding(brief,binding))throw notFound();
    }
    return {brief,steps:stored.data,linkId:link.id,acceptanceId:receipt.id,material};
  }
  // Exact confirmed adult can request a missing fixed practical instruction.
  // The manager fulfills only by separately publishing the actual role brief.
  const requestKind='volunteer_role_material_request';
  const materialStep=z.enum(['check-in','check-equipment','review-cues','reset-station']);
  const requestMaterial=z.object({coverageVersion:version,serviceVersion:version,requestId:uuid,step:materialStep,confirmed:z.literal(true)}).strict();
  const decideMaterial=z.object({coverageVersion:version,serviceVersion:version,materialRequestId:uuid,requestVersion:version,decisionId:uuid,
    decision:z.enum(['fulfill','decline']),confirmed:z.literal(true)}).strict();
  async function requestDesk(tx:Tx,actor:Actor,coverageId:string,expected:{coverageVersion:number;serviceVersion:number},managerView:boolean){
    await member(tx,actor);
    const {coverage,service}=await currentRole(tx,actor,coverageId);
    if(coverage.version!==expected.coverageVersion||service.version!==expected.serviceVersion)throw badState('This exact service assignment changed.');
    const binding=await packAuthority(tx,actor,coverage,service);
    if(!managerView&&binding.packRecipientId!==actor.userId)throw notFound();
    const brief=await latestBrief(tx,actor,coverageId);
    const active=brief&&applies(brief,coverage.version,service.version)&&brief.data.adultRoleAttested===true&&
      (!brief.data.materialPackId||matchesPackBinding(brief,binding))?brief:null;
    const steps=active?materialSteps.parse(String(active.data.steps).split(',')):[];
    const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,requestKind),eq(json('coverageId'),coverageId),
      eq(items.createdByUserId,binding.packRecipientId),sql`${items.data}->>'coverageVersion'=${String(coverage.version)}`,
      sql`${items.data}->>'serviceVersion'=${String(service.version)}`,sql`${items.data}->>'packMembershipId'=${binding.packMembershipId}`,
      sql`${items.data}->>'packLinkId'=${binding.packLinkId}`,sql`${items.data}->>'packAcceptanceId'=${binding.packAcceptanceId}`)).limit(17);
    if(rows.length>16||rows.filter(r=>r.status==='requested').length>1)throw badState('Current material requests require individual coordinator review.');
    return {coverage,service,binding,active,steps,rows};
  }
  const materialRequestView=(r:typeof items.$inferSelect)=>({id:r.id,requestId:r.data.requestId,version:r.version,status:r.status,step:r.data.step,
    decisionId:r.data.decisionId||null,fulfilledBriefId:r.data.fulfilledBriefId||null});
  for(const managerView of [false,true]){
    const path=base+(managerView?'/role-material-request-admin/':'/role-material-request/')+':coverageId',options=managerView?manager:home;
    const checked=async(request:unknown,actor:Actor)=>{
      const context=request as {tenantContext?:{viaPlatformRole?:boolean;membershipRole?:string};authTokenFingerprint?:string};
      if(!context.authTokenFingerprint||context.tenantContext?.viaPlatformRole||!['owner','admin','member'].includes(context.tenantContext?.membershipRole??'')||
        managerView&&!hasManagerAccess(request)||!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
    };
    app.get(path,options,async(request,reply)=>{try{
      const actor=authority(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params),expected=briefRead.parse(request.query);
      await checked(request,actor);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const current=await requestDesk(tx,actor,coverageId,expected,managerView);
        return {coverageId,...expected,requests:current.rows.map(materialRequestView),publishedSteps:current.steps,
          mayRequest:!managerView&&!current.rows.some(r=>r.status==='requested')&&current.rows.length<16,
          mayDecide:managerView&&current.binding.packRecipientId!==actor.userId};
      });
    }catch(e){return failure(reply,e);}});
    app.post(path,options,async(request,reply)=>{try{
      const actor=authority(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params),
        input=managerView?decideMaterial.parse(request.body):requestMaterial.parse(request.body);
      await checked(request,actor);
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const current=await requestDesk(tx,actor,coverageId,input,managerView);
        if('decision' in input){
          if(current.binding.packRecipientId===actor.userId)throw badState('A different coordinator must review this request.');
          const row=current.rows.find(r=>r.id===input.materialRequestId);
          if(!row)throw notFound();
          const target=input.decision==='fulfill'?'fulfilled':'declined';
          if(row.data.decisionId===input.decisionId&&row.status===target&&row.version===input.requestVersion+1&&row.data.decidedBy===actor.userId)
            return {request:materialRequestView(row)};
          if(row.status!=='requested'||row.version!==input.requestVersion)throw badState('The request changed. Reopen it.');
          if(input.decision==='fulfill'&&(!current.active||!current.steps.includes(row.data.step as z.infer<typeof materialStep>)))
            throw badState('Publish the exact requested step in the current adult role brief before marking the request fulfilled.');
          const [saved]=await tx.update(items).set({status:target,version:row.version+1,updatedAt:new Date(),data:{...row.data,
            decisionId:input.decisionId,decidedBy:actor.userId,fulfilledBriefId:input.decision==='fulfill'?current.active!.id:null}}).where(and(
              ...scope(actor.tenantId,requestKind),eq(items.id,row.id),eq(items.version,row.version),eq(items.status,'requested'))).returning();
          if(!saved)throw badState('The request changed.');return {request:materialRequestView(saved)};
        }
        const old=current.rows.find(r=>r.data.requestId===input.requestId);
        if(old){if(old.data.step!==input.step)throw badState('This request reference was already used.');return {request:materialRequestView(old)};}
        if(current.rows.length>=16||current.rows.some(r=>r.status==='requested')||current.steps.includes(input.step))
          throw badState('An open request or an already-published instruction exists. Review the current role brief.');
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:'industry_v1:'+requestKind,
          title:'Private adult operational instruction request',status:'requested',data:{coverageId,...input,...current.binding}}).returning();
        return {request:materialRequestView(saved)};
      });
    }catch(e){return failure(reply,e);}});
  }

  const acknowledgementKind='volunteer_role_brief_acknowledgment';
  const ackInput=z.object({coverageVersion:version,serviceVersion:version,briefId:uuid,acknowledged:z.literal(true),materialPackId:z.enum(churchRoleMaterialIds).optional()}).strict();
  async function briefAcknowledgment(tx:Tx,actor:Actor,briefId:string){
    const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,acknowledgementKind),
      eq(items.status,'recorded'),sql`${items.data}->>'briefId' = ${briefId}`)).limit(2);
    if(rows.length>1)throw badState('This brief acknowledgment requires manager review.');
    return rows[0];
  }
  const acknowledgment=(row:typeof items.$inferSelect)=>({id:row.id,recordedAt:row.createdAt.toISOString()});
  app.get(base+'/brief/:coverageId',home,async(request,reply)=>{
    try {
      const actor=authority(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params);
      const expected=briefRead.parse(request.query);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const current=await ownBrief(tx,actor,coverageId,expected);
        const ack=await briefAcknowledgment(tx,actor,current.brief.id);
        return {coverageId,coverageVersion:expected.coverageVersion,serviceVersion:expected.serviceVersion,briefId:current.brief.id,
          steps:current.steps,...(current.material?{materialPack:current.material}:{}),acknowledgment:ack&&ack.createdByUserId===actor.userId&&ack.data.identityLinkId===current.linkId&&
          ack.data.acceptanceId===current.acceptanceId&&ack.data.materialPackId===current.material?.id&&ack.data.coverageVersion===expected.coverageVersion&&
          ack.data.serviceVersion===expected.serviceVersion?acknowledgment(ack):null};
      });
    } catch(error) {return failure(reply,error);}
  });
  app.post(base+'/brief/:coverageId/acknowledge',home,async(request,reply)=>{
    try {
      const actor=authority(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params);
      const input=ackInput.parse(request.body);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      const result=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const current=await ownBrief(tx,actor,coverageId,input);
        if(current.brief.id!==input.briefId||current.brief.data.adultRoleAttested!==true||input.materialPackId!==current.material?.id)
          throw badState('The role brief changed. Open the current checklist again.');
        const old=await briefAcknowledgment(tx,actor,input.briefId);
        if(old){
          if(old.createdByUserId!==actor.userId||old.data.identityLinkId!==current.linkId||old.data.acceptanceId!==current.acceptanceId||
             old.data.coverageVersion!==input.coverageVersion||old.data.serviceVersion!==input.serviceVersion||old.data.materialPackId!==input.materialPackId)throw notFound();
          return {created:false,acknowledgment:acknowledgment(old)};
        }
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+acknowledgementKind,title:'Private adult role brief acknowledgment',status:'recorded',
          data:{briefId:input.briefId,coverageId,coverageVersion:input.coverageVersion,serviceVersion:input.serviceVersion,
            identityLinkId:current.linkId,acceptanceId:current.acceptanceId,...(current.material?{materialPackId:current.material.id}:{})}}).returning();
        return {created:true,acknowledgment:acknowledgment(saved)};
      });
      return reply.code(result.created?201:200).send({briefId:input.briefId,acknowledgment:result.acknowledgment});
    }catch(error){return failure(reply,error);}
  });
  app.post(base+'/brief',manager,async(request,reply)=>{
    try {
      if(!hasManagerAccess(request))throw new Refusal(403,'Only a Church Ops manager can publish or withdraw a role brief.');
      const actor=authority(request),input=materialInput.parse(request.body);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const {coverage,service}=await currentRole(tx,actor,input.coverageId);
        if(coverage.version!==input.coverageVersion||service.version!==input.serviceVersion)throw badState('Assignment changed. Refresh before editing its role brief.');
        const last=await latestBrief(tx,actor,coverage.id);
        const active=last&&applies(last,coverage.version,service.version)?last:null;
        const encoded=input.action==='publish'?input.steps.join(','):'';
        const material=input.action==='publish'&&input.materialPackId?churchRoleMaterialPack(input.materialPackId):null;
        const binding=material?await packAuthority(tx,actor,coverage,service):null;
        if(input.action==='publish'&&active) {
          if(active.data.steps===encoded&&active.data.materialPackId===material?.id&&(!material||(binding&&matchesPackBinding(active,binding)&&packSnapshot(active))))return {briefId:active.id,published:true};
          throw badState('Withdraw the exact existing brief before changing the steps.');
        }
        if(input.action==='publish'&&(last?.id??null)!==input.basis)throw badState('The brief changed. Reload it before publishing.');
        if(input.action==='withdraw'&&last?.itemType==='industry_v1:'+withdrawalKind&&last.data.briefId===input.briefId)
          return {briefId:input.briefId,published:false};
        if(input.action==='withdraw'&&(!active||active.id!==input.briefId))throw badState('The published brief changed; no brief was withdrawn.');
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
          itemType:'industry_v1:'+(input.action==='publish'?materialKind:withdrawalKind),
          title:'Adult role brief',status:'recorded',version:(last?.version??0)+1,data:{
            coverageId:coverage.id,coverageVersion:coverage.version,serviceVersion:service.version,
            ...(input.action==='publish'?{steps:encoded,adultRoleAttested:true,...(material&&binding?{materialPackId:material.id,materialPackSnapshot:JSON.stringify(material),...binding}:{})}:{briefId:input.briefId}),
          }}).returning({id:items.id});
        return input.action==='publish'?{briefId:row.id,published:true}:{briefId:input.briefId,published:false};
      });
    } catch(error) {return failure(reply,error);}
  });
  // A coordinator can atomically replace the exact private instruction with
  // a new membership-pinned guide; the old acknowledgment and preparation
  // history never certify the new guide. Do not hide outstanding help.
  const replaceBrief=z.object({coverageId:uuid,coverageVersion:version,serviceVersion:version,previousBriefId:uuid,steps:materialSteps,materialPackId:z.enum(churchRoleMaterialIds),adultRoleAttested:z.literal(true),confirmed:z.literal(true),requestId:uuid}).strict();
  app.post(base+'/brief-replacement',manager,async(req,reply)=>{try{
    const a=batchBriefActor(req),p=replaceBrief.parse(req.body);
    if(!await tenantHasModuleEntitlement(a.tenantId,slug))throw notFound();
    return await db.transaction(async tx=>{
      await lock(tx,a.tenantId);const membershipId=await member(tx,a);
      const {coverage,service}=await currentRole(tx,a,p.coverageId);
      if(coverage.version!==p.coverageVersion||service.version!==p.serviceVersion)throw badState('The exact service or accepted role changed.');
      const binding=await packAuthority(tx,a,coverage,service),material=churchRoleMaterialPack(p.materialPackId);
      if(!material)throw notFound();
      const commandHash=createHash('sha256').update(JSON.stringify(p)).digest('hex');
      const previous=await tx.select().from(items).where(and(...scope(a.tenantId,materialKind),sql`${items.data}->>'replacementRequestId'=${p.requestId}`)).limit(2);
      if(previous.length){
        const row=previous[0];
        if(previous.length!==1||row.createdByUserId!==a.userId||row.data.replacementMembershipId!==membershipId||row.data.replacementHash!==commandHash||!matchesPackBinding(row,binding))throw badState('The replacement request changed.');
        return {briefId:row.id,previousBriefId:p.previousBriefId,published:true};
      }
      const current=await latestBrief(tx,a,coverage.id);
      if(!current||current.id!==p.previousBriefId||!applies(current,coverage.version,service.version)||current.data.adultRoleAttested!==true||
        current.data.materialPackId&&!matchesPackBinding(current,binding))throw badState('Review the exact currently published brief.');
      if(current.data.steps===p.steps.join(',')&&current.data.materialPackId===p.materialPackId)throw badState('Choose changed steps or a different guide.');
      const ack=await briefAcknowledgment(tx,a,current.id);
      if(ack){
        const preparation=await preparationDesk(tx,a,coverage.id,p,true);
        if([...preparation.latest.values()].some(r=>r.data.state!=='ready'))throw badState('Finish unresolved volunteer preparation or help before replacing the guide.');
      }
      const [saved]=await tx.insert(items).values({tenantId:a.tenantId,createdByUserId:a.userId,moduleSlug:slug,itemType:'industry_v1:'+materialKind,
        title:'Adult role brief',status:'recorded',version:current.version+1,data:{coverageId:coverage.id,coverageVersion:coverage.version,serviceVersion:service.version,
          steps:p.steps.join(','),adultRoleAttested:true,materialPackId:material.id,materialPackSnapshot:JSON.stringify(material),...binding,
          previousBriefId:current.id,replacementRequestId:p.requestId,replacementMembershipId:membershipId,replacementHash:commandHash}}).returning();
      if(!saved)throw badState('Exact replacement could not be saved.');
      return {briefId:saved.id,previousBriefId:current.id,published:true};
    });
  }catch(e){return failure(reply,e);}});
  // Publish shared fixed checklist to individually selected, currently accepted
  // adult roles. No group disclosure, new access, guide attachments or notices.
  const batchBrief=z.object({serviceId:uuid,serviceVersion:version,steps:materialSteps,roles:z.array(z.object({coverageId:uuid,coverageVersion:version,steps:materialSteps.optional(),materialPackId:z.enum(churchRoleMaterialIds).optional()}).strict()).min(2).max(12),adultRoleAttested:z.literal(true)}).strict().refine(v=>new Set(v.roles.map(r=>r.coverageId)).size===v.roles.length);
  const batchConfirm=z.object({plan:batchBrief,digest:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict();
  type BriefPlan=z.infer<typeof batchBrief>;
  async function batchBriefReview(tx:Tx,actor:Actor,plan:BriefPlan){
    const checked=[];
    for(const role of plan.roles){
      const {coverage,service}=await currentRole(tx,actor,role.coverageId);
      if(coverage.version!==role.coverageVersion||service.id!==plan.serviceId||service.version!==plan.serviceVersion)throw badState('The exact service or accepted role changed.');
      const binding=await packAuthority(tx,actor,coverage,service),prior=await latestBrief(tx,actor,coverage.id);
      if(prior&&applies(prior,coverage.version,service.version))throw badState('One selected role already has a current brief. Keep it and choose other roles.');
      const material=role.materialPackId?churchRoleMaterialPack(role.materialPackId):null;
      if(role.materialPackId&&!material)throw notFound();
      checked.push({coverage,prior,binding,material,steps:role.steps??plan.steps,overrideSteps:role.steps});
    }
    const facts=checked.map(({coverage,prior,material,overrideSteps})=>({coverageId:coverage.id,coverageVersion:coverage.version,title:coverage.title,basis:prior?.id??null,...(overrideSteps?{steps:overrideSteps}:{}),...(material?{materialPackId:material.id,materialPack:material}:{})}));
    const digest=createHash('sha256').update(JSON.stringify([actor.tenantId,actor.userId,plan,facts,checked.map(row=>row.binding)])).digest('hex');
    return {checked,facts,digest};
  }
  function batchBriefActor(req:unknown){
    const r=req as {authTokenFingerprint?:string;tenantContext:{status:string;viaPlatformRole?:boolean;membershipRole?:string}};
    if(!hasManagerAccess(req))throw new Refusal(403,'Only Church Ops managers can publish role briefs.');
    if(!r.authTokenFingerprint||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw notFound();
    return authority(req);
  }
  app.post(base+'/brief-batch/review',manager,async(req,reply)=>{try{
    const actor=batchBriefActor(req),plan=batchBrief.parse(req.body);
    if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
    return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const v=await batchBriefReview(tx,actor,plan);return {serviceId:plan.serviceId,serviceVersion:plan.serviceVersion,roles:v.facts,digest:v.digest,steps:plan.steps};});
  }catch(e){return failure(reply,e);}});
  app.post(base+'/brief-batch/confirm',manager,async(req,reply)=>{try{
    const actor=batchBriefActor(req),{plan,digest}=batchConfirm.parse(req.body);
    if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
    return await db.transaction(async tx=>{
      await lock(tx,actor.tenantId);const v=await batchBriefReview(tx,actor,plan);
      if(v.digest!==digest)throw badState('The exact accepted roles or brief history changed. Review again.');
      const rows=await tx.insert(items).values(v.checked.map(({coverage,prior,binding,material,steps})=>({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,
        itemType:'industry_v1:'+materialKind,title:'Adult role brief',status:'recorded',version:(prior?.version??0)+1,
        data:{coverageId:coverage.id,coverageVersion:coverage.version,serviceVersion:plan.serviceVersion,steps:steps.join(','),adultRoleAttested:true,
          ...(material?{materialPackId:material.id,materialPackSnapshot:JSON.stringify(material),...binding}:{})}}))).returning();
      if(rows.length!==v.checked.length)throw badState('No exact publication was confirmed.');
      return {serviceId:plan.serviceId,serviceVersion:plan.serviceVersion,roles:rows.map(row=>({coverageId:row.data.coverageId,coverageVersion:row.data.coverageVersion,briefId:row.id,...(plan.roles.find(r=>r.coverageId===row.data.coverageId)?.steps?{steps:materialSteps.parse(String(row.data.steps).split(','))}:{}),...(row.data.materialPackId?{materialPackId:row.data.materialPackId}:{})})),steps:plan.steps};
    });
  }catch(e){return failure(reply,e);}});
  app.get(base+'/brief-admin/:coverageId',manager,async(request,reply)=>{
    try {
      if(!hasManagerAccess(request))throw new Refusal(403,'Only a Church Ops manager can review a role brief.');
      const actor=authority(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const {coverage,service}=await currentRole(tx,actor,coverageId);
        const row=await latestBrief(tx,actor,coverageId);
        const assignment={coverageId,coverageVersion:coverage.version,serviceVersion:service.version};
        if(!row||!applies(row,coverage.version,service.version))return {...assignment,briefId:null,basis:row?.id??null,steps:[]};
        const ack=await briefAcknowledgment(tx,actor,row.id);
        const [active]=ack?.createdByUserId?await tx.select({id:items.id}).from(items)
          .innerJoin(tenantUsers,eq(tenantUsers.userId,ack.createdByUserId)).innerJoin(users,eq(users.id,tenantUsers.userId))
          .where(and(...scope(actor.tenantId,'volunteer_identity_link'),eq(items.id,String(ack.data.identityLinkId)),eq(items.status,'active'),
            eq(json('userId'),ack.createdByUserId),eq(json('volunteerId'),String(coverage.data.volunteerId)),
            eq(tenantUsers.tenantId,actor.tenantId),inArray(tenantUsers.role,['owner','admin','member']),eq(users.status,'active'),isNull(users.deletedAt))).limit(1):[];
        const material=packSnapshot(row);
        let packCurrent=true;
        if(material){try{packCurrent=matchesPackBinding(row,await packAuthority(tx,actor,coverage,service));}catch(e){if(!(e instanceof Refusal))throw e;packCurrent=false;}}
        return {...assignment,briefId:row.id,basis:row.id,steps:materialSteps.parse(String(row.data.steps).split(',')),
          ...(material?{materialPack:material,materialCurrent:packCurrent}:{}),
          acknowledgment:ack&&active&&packCurrent&&ack.data.materialPackId===material?.id&&ack.data.coverageVersion===coverage.version&&ack.data.serviceVersion===service.version?acknowledgment(ack):null};
      });
    } catch(error) {return failure(reply,error);}
  });


  // Private preparation status for each exact published instruction; an adult
  // requesting help remains distinct from a completed duty or qualification.
  const preparationKind='volunteer_role_preparation';
  function preparationActor(request:unknown){
    const r=request as {authTokenFingerprint?:string;tenantContext:{status:string;viaPlatformRole?:boolean;membershipRole?:string}};
    if(!r.authTokenFingerprint||r.tenantContext.status!=='active'||r.tenantContext.viaPlatformRole||!['owner','admin','member'].includes(r.tenantContext.membershipRole??''))throw notFound();
    return authority(request);
  }
  const prepStep=z.enum(['check-in','check-equipment','review-cues','reset-station']);
  const prepState=z.enum(['ready','needs-help','not-ready','assistance-ready']);
  const prepInput=z.object({coverageVersion:version,serviceVersion:version,briefId:uuid,step:prepStep,
    previousId:uuid.nullable(),requestId:uuid,state:prepState,confirmed:z.literal(true)}).strict();
  const batchPrepInput=z.object({coverageVersion:version,serviceVersion:version,briefId:uuid,batchId:uuid,
    steps:z.array(z.object({step:prepStep,previousId:uuid.nullable(),requestId:uuid,state:prepState}).strict()).min(2).max(4),
    confirmed:z.literal(true)}).strict().refine(v=>new Set(v.steps.map(s=>s.step)).size===v.steps.length&&new Set(v.steps.map(s=>s.requestId)).size===v.steps.length,
      'Select distinct published steps with distinct request references.');
  async function preparationDesk(tx:Tx,actor:Actor,coverageId:string,expected:{coverageVersion:number;serviceVersion:number},managerView:boolean){
    const {coverage,service}=await currentRole(tx,actor,coverageId);
    if(coverage.version!==expected.coverageVersion||service.version!==expected.serviceVersion)throw badState('The exact assignment changed.');
    const binding=await packAuthority(tx,actor,coverage,service);
    if(!managerView&&binding.packRecipientId!==actor.userId)throw notFound();
    const brief=await latestBrief(tx,actor,coverageId);
    if(!brief||!applies(brief,coverage.version,service.version)||brief.data.adultRoleAttested!==true||
      brief.data.materialPackId&&!matchesPackBinding(brief,binding))throw notFound();
    const steps=materialSteps.parse(String(brief.data.steps).split(','));
    const ack=await briefAcknowledgment(tx,actor,brief.id);
    if(!ack||ack.createdByUserId!==binding.packRecipientId||ack.data.identityLinkId!==binding.packLinkId||
      ack.data.acceptanceId!==binding.packAcceptanceId||ack.data.coverageVersion!==coverage.version||ack.data.serviceVersion!==service.version||
      ack.data.materialPackId!==brief.data.materialPackId)throw badState('The assigned adult must acknowledge the exact published brief first.');
    const rows=await tx.select().from(items).where(and(...scope(actor.tenantId,preparationKind),eq(items.status,'recorded'),
      sql`${items.data}->>'briefId'=${brief.id}`,eq(json('coverageId'),coverageId),
      sql`${items.data}->>'packMembershipId'=${binding.packMembershipId}`,sql`${items.data}->>'packLinkId'=${binding.packLinkId}`,
      sql`${items.data}->>'packAcceptanceId'=${binding.packAcceptanceId}`,sql`${items.data}->>'packRecipientId'=${binding.packRecipientId}`)).limit(129);
    if(rows.length>128)throw badState('This preparation history requires coordinator review.');
    const latest=new Map<string,typeof items.$inferSelect>();
    for(const row of rows){
      if(!steps.includes(prepStep.parse(row.data.step))||!prepState.safeParse(row.data.state).success||
        row.data.coverageVersion!==coverage.version||row.data.serviceVersion!==service.version||row.data.ackId!==ack.id||
        !version.safeParse(row.data.sequence).success)throw badState('Preparation evidence could not be verified.');
      const key=String(row.data.step),previous=latest.get(key);
      if(previous?.data.sequence===row.data.sequence)throw badState('Conflicting preparation status requires review.');
      if(!previous||Number(previous.data.sequence)<Number(row.data.sequence))latest.set(key,row);
    }
    return {brief,binding,steps,ack,rows,latest,coverage,service};
  }
  const prepView=(r:typeof items.$inferSelect)=>({id:r.id,requestId:r.data.requestId,step:r.data.step,state:r.data.state,
    previousId:r.data.previousId??null,sequence:r.data.sequence,recordedAt:r.createdAt.toISOString()});
  for(const managerView of [false,true]){
    const path=base+(managerView?'/role-preparation-admin/':'/role-preparation/')+':coverageId',options=managerView?manager:home;
    app.get(path,options,async(request,reply)=>{
      try{
        if(managerView&&!hasManagerAccess(request))throw notFound();
        const actor=preparationActor(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params),expected=briefRead.parse(request.query);
        if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
        return await db.transaction(async tx=>{await lock(tx,actor.tenantId);await member(tx,actor);const d=await preparationDesk(tx,actor,coverageId,expected,managerView);
          return {coverageId,...expected,briefId:d.brief.id,mayAssist:managerView&&d.binding.packRecipientId!==actor.userId,
            steps:d.steps.map(step=>({step,current:d.latest.has(step)?prepView(d.latest.get(step)!):null}))};
        });
      }catch(e){return failure(reply,e);}
    });
    app.post(path,options,async(request,reply)=>{
      try{
        if(managerView&&!hasManagerAccess(request))throw notFound();
        const actor=preparationActor(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params),
          input=z.union([prepInput,batchPrepInput]).parse(request.body);
        if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
        return await db.transaction(async tx=>{
          await lock(tx,actor.tenantId);const actorMembershipId=await member(tx,actor),d=await preparationDesk(tx,actor,coverageId,input,managerView);
          const batch='batchId' in input?input:null;
          const commands=batch?batch.steps.map(step=>({coverageVersion:input.coverageVersion,serviceVersion:input.serviceVersion,
            briefId:input.briefId,confirmed:true as const,...step})): [input as z.infer<typeof prepInput>];
          if(d.brief.id!==input.briefId||commands.some(command=>!d.steps.includes(command.step)||
             managerView&&(command.state!=='assistance-ready'||d.binding.packRecipientId===actor.userId)||
             !managerView&&command.state==='assistance-ready'))throw notFound();
          const rowsForBatch=batch?d.rows.filter(r=>r.data.batchId===batch.batchId):[];
          const existing=commands.map(command=>d.rows.filter(r=>r.createdByUserId===actor.userId&&r.data.requestId===command.requestId));
          if(existing.some(rows=>rows.length)||rowsForBatch.length){
            if(batch&&rowsForBatch.length!==commands.length||existing.some((rows,index)=>rows.length!==1||
               rows[0].data.actorMembershipId!==actorMembershipId||rows[0].data.batchId!==(batch?.batchId??undefined)||
               Object.entries(commands[index]).some(([key,value])=>rows[0].data[key]!==value)))
              throw badState('This preparation reference already has a different outcome.');
            const progresses=existing.map(rows=>prepView(rows[0]));
            return batch?{batchId:batch.batchId,progresses}:{progress:progresses[0]};
          }
          // Every selected step is independently reviewed against its current
          // exact previous state. One stale/conflicting row rejects the group.
          if(d.rows.length+commands.length>128||commands.some(command=>{
            const prior=d.latest.get(command.step);
            return (prior?.id??null)!==command.previousId||command.state===prior?.data.state||managerView&&prior?.data.state!=='needs-help';
          }))throw badState('An exact step preparation status changed. Reload before acting.');
          const saved=await tx.insert(items).values(commands.map(command=>({tenantId:actor.tenantId,moduleSlug:slug,createdByUserId:actor.userId,
            itemType:'industry_v1:'+preparationKind,title:'Private role preparation step',status:'recorded',
            data:{coverageId,...command,...(batch?{batchId:batch.batchId}:{}),actorMembershipId,...d.binding,ackId:d.ack.id,
              sequence:Number(d.latest.get(command.step)?.data.sequence??0)+1}}))).returning();
          const progresses=commands.map(command=>{const row=saved.find(r=>r.data.requestId===command.requestId);if(!row)throw badState('Exact preparation outcome unavailable.');return prepView(row);});
          return batch?{batchId:batch.batchId,progresses}:{progress:progresses[0]};
        });
      }catch(e){return failure(reply,e);}
    });
  }
  // Service coordinator's actual unresolved preparation work, using the same
  // current assignment, signed adult acknowledgment and preparation guards.
  app.get(base+'/service-preparation/:serviceId',manager,async(req,reply)=>{try{
    if(!hasManagerAccess(req))throw notFound();
    const actor=preparationActor(req),{serviceId}=z.object({serviceId:uuid}).strict().parse(req.params),
      {serviceVersion}=z.object({serviceVersion:briefVersion}).strict().parse(req.query);
    if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
    return await db.transaction(async tx=>{
      await lock(tx,actor.tenantId);await member(tx,actor);
      const [service]=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),eq(items.id,serviceId),eq(items.status,'planned'))).limit(1);
      if(!service)throw notFound();if(service.version!==serviceVersion)throw badState('Selected service revision changed.');
      const scanLimit=100;
      const roles=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(json('serviceId'),serviceId),eq(items.status,'confirmed'))).orderBy(items.id).limit(scanLimit+1);
      if(roles.length>scanLimit)throw badState('Select individual role briefs for this larger service.');
      const work=[];let checked=0,unavailable=0;
      for(const role of roles){
        try{
          const d=await preparationDesk(tx,actor,role.id,{coverageVersion:role.version,serviceVersion},true);checked++;
          for(const step of d.steps){const row=d.latest.get(step);
            if(row?.data.state==='needs-help')work.push({coverageId:role.id,coverageVersion:role.version,roleTitle:role.title,briefId:d.brief.id,step,previousId:row.id,recordedAt:row.createdAt.toISOString(),mayAssist:d.binding.packRecipientId!==actor.userId});
          }
        }catch(e){if(!(e instanceof Refusal))throw e;unavailable++;}
      }
      return {serviceId,serviceVersion,checked,unavailable,work};
    });
  }catch(e){return failure(reply,e);}});
  app.get(base+'/calendar/:coverageId',home,async(request,reply)=>{
    try {
      const actor=authority(request),{coverageId}=z.object({coverageId:uuid}).strict().parse(request.params);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      const file=await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const identity=await linkedIdentity(tx,actor);
        if(!identity)throw notFound();
        const volunteer=identity.volunteerId;
        const [coverage]=await tx.select().from(items).where(and(...scope(actor.tenantId,'coverage'),eq(items.id,coverageId),
          eq(json('volunteerId'),volunteer),eq(items.status,'confirmed'))).limit(1);
        if(!coverage)throw notFound();
        const [service]=await tx.select().from(items).where(and(...scope(actor.tenantId,'service'),
          eq(items.id,String(coverage.data.serviceId)),eq(items.status,'planned'))).limit(1);
        if(!service)throw notFound();
        const [accepted]=await tx.select({at:items.createdAt}).from(items).where(and(...scope(actor.tenantId,'volunteer_self_receipt'),
          eq(items.createdByUserId,actor.userId),eq(items.status,'recorded'),
          sql`(${items.data} ->> 'coverageId') = ${coverage.id}`,
          sql`(${items.data} ->> 'volunteerId') = ${volunteer}`,
          sql`(${items.data} ->> 'response') = 'accept'`,
          sql`(${items.data} ->> 'identityLinkId') = ${identity.linkId}`,
          sql`((${items.data} ->> 'membershipId') is null or (${items.data} ->> 'membershipId') = ${identity.membershipId})`,
          sql`(${items.data} ->> 'coverageVersion') = ${String(coverage.version-1)}`,
          sql`(${items.data} ->> 'serviceVersion') = ${String(service.version)}`,
        )).limit(1);
        if(!accepted)throw badState('Only your own acceptance of the current exact service is downloadable. Ask the coordinator to refresh the assignment if it changed.');
        const campusId=service.data.recurringCampusId;
        if(typeof campusId!=='string'||typeof service.data.durationMinutes!=='string')
          throw badState('This service does not have a verified campus time zone and staffing duration for a calendar file.');
        const [campus]=await tx.select({data:items.data}).from(items).where(and(...scope(actor.tenantId,'church_campus'),
          eq(items.id,campusId))).limit(1);
        if(typeof campus?.data.timeZone!=='string')
          throw badState('This service does not have a verified campus time zone and staffing duration for a calendar file.');
        // Verify current availability/qualification exactly as a confirmation, without advancing or writing any record.
        await enforceChurchScheduling({tx,tenantId:actor.tenantId,slug,kind:'coverage',current:{...coverage,status:'assigned'},
          next:{status:'confirmed',data:coverage.data},badState,notFound});
        try {
          return churchVolunteerCalendarAttachment({tenantId:actor.tenantId,coverageId:coverage.id,
            date:String(service.data.date),time:String(service.data.time),durationMinutes:service.data.durationMinutes,
            timeZone:campus.data.timeZone,serviceVersion:service.version,acceptedAt:accepted.at});
        }catch{throw badState('The service time is not a single verified campus window. No calendar file was created.');}
      });
      return reply.header('Content-Disposition','attachment; filename="church-volunteer-service.ics"')
        .header('X-Content-Type-Options','nosniff').type('text/calendar; charset=utf-8').send(file);
    }catch(error){return failure(reply,error);}
  });

  // Reopen a saved exact response after a lost delivery/reload. This is
  // historical evidence, not the current staffing status; a decline may
  // have removed the assignment from the volunteer's schedule.
  app.get(base+'/response-receipts/:requestId',home,async(request,reply)=>{
    try{
      const actor=authority(request),{requestId}=z.object({requestId:uuid}).strict().parse(request.params);
      const selection=z.object({coverageId:uuid,coverageVersion:briefVersion,serviceVersion:briefVersion,
        response:z.enum(['accept','decline'])}).strict().parse(request.query);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const identity=await linkedIdentity(tx,actor);if(!identity)throw notFound();
        const input={requestId,...selection},saved=await originalResponse(tx,actor,identity,input);
        if(!saved)throw notFound();
        return {receiptId:saved.id,...input,resultingCoverageVersion:input.coverageVersion+1,recordedAt:saved.createdAt.toISOString()};
      });
    }catch(error){return failure(reply,error);}
  });
  app.post(base+'/respond',home,async(request,reply)=>{
    try {
      const actor=authority(request),input=responseSchema.parse(request.body);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const identity=await linkedIdentity(tx,actor);
        if(!identity)throw notFound();
        const receipt=await originalResponse(tx,actor,identity,input);
        if(receipt)return {response:input.response,receiptId:receipt.id};
        return applyVolunteerResponse(tx,actor,identity,input);
      });
    } catch(error) {return failure(reply,error);}
  });
  // Multiple individually reviewed responses are one atomic native operation.
  app.get(base+'/batch-response-receipts/:batchId',home,async(request,reply)=>{
    try{const actor=authority(request),{batchId}=z.object({batchId:uuid}).strict().parse(request.params);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const identity=await linkedIdentity(tx,actor);if(!identity)throw notFound();
        const prior=await originalBatch(tx,actor,identity,batchId);if(!prior)throw notFound();return prior.view;});
    }catch(error){return failure(reply,error);}
  });
  app.post(base+'/respond-batch',{...home,bodyLimit:16384},async(request,reply)=>{
    try{const actor=authority(request),input=batchSchema.parse(request.body);
      if(!await tenantHasModuleEntitlement(actor.tenantId,slug))throw notFound();
      return await db.transaction(async tx=>{await lock(tx,actor.tenantId);const identity=await linkedIdentity(tx,actor);if(!identity)throw notFound();
        const prior=await originalBatch(tx,actor,identity,input.batchId);
        if(prior){if(JSON.stringify(prior.command)!==JSON.stringify(input))throw badState('This batch reference was used for different responses.');return prior.view;}
        for(const cmd of input.responses)if(await originalResponse(tx,actor,identity,cmd))throw badState('An individual response was already saved. Review the current assignments.');
        // Process explicit releases first so other selected acceptances can be checked against the current transaction.
        // Every native guard is applied; any refusal rolls back every response in this batch.
        for(const cmd of [...input.responses].sort((a,b)=>Number(a.response==='accept')-Number(b.response==='accept')))await applyVolunteerResponse(tx,actor,identity,cmd);
        const results=[];for(const cmd of input.responses){const row=await originalResponse(tx,actor,identity,cmd);if(!row)throw badState('The original batch response could not be verified.');
          results.push({...cmd,receiptId:row.id,resultingCoverageVersion:cmd.coverageVersion+1,recordedAt:row.createdAt.toISOString()});}
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,createdByUserId:actor.userId,moduleSlug:slug,itemType:'industry_v1:'+batchReceiptKind,title:'Volunteer assignment response batch',status:'recorded',
          data:{batchId:input.batchId,commandJson:JSON.stringify(input),resultsJson:JSON.stringify(results),volunteerId:identity.volunteerId,identityLinkId:identity.linkId,membershipId:identity.membershipId}}).returning({id:items.id});
        return {batchId:input.batchId,receiptId:saved.id,results};
      });
    }catch(error){return failure(reply,error);}
  });

}
