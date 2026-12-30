import {registerPetOwnerSummaryRevision} from './pet-owner-summary-revision-routes.js';
import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,inArray,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as items} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {resolveTenantContext,type TenantContext} from '../lib/tenant-auth.js';
import {tenantHasModuleEntitlement,resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {petOwnerCareAddendum} from '../lib/industry/pet-care-owner-addendum.js';
import {registerPetOwnerPractice} from './pet-owner-practice-routes.js';

const slug='pet-service-manager';
const released='industry_v1:private_owner_report_release',acknowledged='industry_v1:private_owner_report_ack';
const id=z.string().uuid(),version=z.number().int().positive().max(2_147_483_646);
const wireVersion=z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(version);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const source={householdId:id,householdVersion:version,petId:id,petVersion:version,visitId:id,visitVersion:version};
const pair=z.object({...source,recipientId:id}).strict();
const query=pair.extend({householdVersion:wireVersion,petVersion:wireVersion,visitVersion:wireVersion}).strict();
const command=z.discriminatedUnion('action',[
  pair.extend({action:z.literal('release'),membershipId:id,accessId:id,reportDigest:digest,confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('revoke'),releaseId:id,visitId:id,recipientId:id,expectedVersion:version}).strict(),
]);
const ackCommand=z.object({releaseId:id,reportDigest:digest,confirmed:z.literal(true)}).strict();
const correctionRelease='industry_v1:private_owner_report_correction_release',correctionAck='industry_v1:private_owner_report_correction_ack';
const exactCorrection=z.object({releaseId:id,reportDigest:digest}).strict();
const releaseCorrection=exactCorrection.extend({correctionDigest:digest,confirmed:z.literal(true)}).strict();
const reviewCorrection=releaseCorrection.extend({addendumId:id}).strict();
const correctionStored=exactCorrection.extend({correctionDigest:digest,proposalId:id,decisionId:id,recipientId:id,membershipId:id,accessId:id,
  releasedAt:z.string().refine(value=>timestamp(value))}).strict();
const correctionReceipt=exactCorrection.extend({addendumId:id,correctionDigest:digest,membershipId:id,recordedAt:z.string().refine(value=>timestamp(value))}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Item=typeof items.$inferSelect;
type Source=z.infer<typeof pair>;
type Recipient={userId:string;membershipId:string;accessId:string;name:string;email:string};
const labels={as_planned:'Completed as planned',adapted:'Completed with adjustments',ended_early:'Ended early'} as const;
const reportSchema=z.object({petName:z.string().trim().min(1).max(160),date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  outcome:z.enum(['as_planned','adapted','ended_early']),summary:z.string().trim().min(1).max(1000)}).strict();
type Preview=z.infer<typeof reportSchema>;
export class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
const missing=()=>new Refusal(404,'The exact household report is unavailable.');
const conflict=()=>new Refusal(409,'The selected report, recipient or release changed. Recheck before continuing.');
const scope=(tenantId:string,kind:string)=>and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,kind),isNull(items.deletedAt));
const safeDate=(s:string)=>Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const timestamp=(s:unknown)=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const makeDigest=(report:Preview)=>createHash('sha256').update(JSON.stringify(report)).digest('hex');
const receiptSchema=z.object({releaseId:id,reportDigest:digest,membershipId:id,recordedAt:z.string().refine(timestamp)}).strict();
const releaseSchema=pair.extend({membershipId:id,accessId:id,reportDigest:digest,releasedAt:z.string().refine(timestamp)}).strict();
type Release=z.infer<typeof releaseSchema>;

function signed(request:FastifyRequest,manager:boolean,pilotRequired=true){
  const r=request as FastifyRequest&{tenantContext?:TenantContext;user?:{id:string};authTokenFingerprint?:string;
    authSession?:{sessionType:string;moduleId?:string}};
  const context=r.tenantContext;
  if(!context||context.status!=='active'||context.viaPlatformRole||!context.membershipRole||
    !r.user?.id||!id.safeParse(r.user.id).success||!r.authTokenFingerprint||
    (pilotRequired&&context.tenantId!==process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID)||
    (manager?!['owner','admin','member'].includes(context.membershipRole):context.membershipRole!=='viewer')||
    (r.authSession?.sessionType!=='platform'&&(!manager||r.authSession?.sessionType!=='module'||r.authSession.moduleId!==slug)))
    throw missing();
  return {tenantId:context.tenantId,userId:r.user.id};
}
async function failure(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof Refusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the exact report selection and confirmation.'});
  request.log.error('Pet household report verification unavailable');
  return reply.code(503).send({error:'The household report could not be verified. Reload before retrying.'});
}
export async function exactRecipient(tx:Tx,tenantId:string,userId:string):Promise<Recipient>{
  // The customer gets no ordinary Pet module rights. The specific saved
  // viewer membership and explicit deny row must both remain unchanged.
  const result=await tx.execute<Recipient>(sql`
    SELECT u.id AS "userId", m.id AS "membershipId", a.id AS "accessId", u.name, u.email
    FROM tenant_users m JOIN users u ON u.id=m.user_id
    JOIN tenant_user_module_access a ON a.tenant_id=m.tenant_id AND a.user_id=m.user_id
    JOIN modules mod ON mod.id=a.module_id
    JOIN tenants t ON t.id=m.tenant_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role='viewer'
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user'
      AND a.access_level='none' AND mod.slug=${slug} AND mod.archived_at IS NULL
      AND mod.status IN ('live','active','beta') AND t.status='active'
    FOR SHARE OF m,u,a,mod,t
  `);
  if(result.rows.length!==1)throw missing();
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(decision.hasAccess||decision.reason!=='explicit_deny'||decision.viaPlatformRole||
    !await tenantHasModuleEntitlement(tenantId,slug))throw missing();
  return result.rows[0];
}
export async function verifyCurrentManager(tx:Tx,tenantId:string,userId:string){
  const current=await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=${tenantId} AND m.user_id=${userId} AND m.role IN ('owner','admin','member')
      AND u.status='active' AND u.deleted_at IS NULL AND u.platform_role='user' FOR SHARE OF m,u`);
  if(current.rows.length!==1)throw missing();
  await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${tenantId} AND a.user_id=${userId} AND mod.slug=${slug} FOR SHARE OF a`);
  const decision=await resolveTenantModuleAccess(userId,tenantId,slug);
  if(!decision.hasAccess||decision.viaPlatformRole||!(decision.accessLevel==='manager'||
    decision.accessLevel==='user'&&['owner','admin'].includes(current.rows[0].role)))throw missing();
}
async function readSource(tx:Tx,tenantId:string,input:Source):Promise<Preview>{
  const fetch=async(kind:string,rowId:string,exactVersion:number,status:string)=>
    (await tx.select().from(items).where(and(scope(tenantId,'industry_v1:'+kind),eq(items.id,rowId),
      eq(items.version,exactVersion),eq(items.status,status))).limit(1))[0];
  const household=await fetch('household',input.householdId,input.householdVersion,'active');
  const pet=await fetch('pet_profile',input.petId,input.petVersion,'active');
  const visit=await fetch('service_booking',input.visitId,input.visitVersion,'completed');
  if(!household||!pet||!visit||pet.data.householdId!==household.id||visit.data.petId!==pet.id)throw missing();
  // Deliberately exclude staff, location, notes, contact data and homework/media.
  const result=reportSchema.safeParse({petName:pet.title,date:visit.data.date,outcome:visit.data.careOutcome,summary:visit.data.ownerSummary});
  if(!result.success||!safeDate(result.data.date))throw missing();
  return result.data;
}
function exactRelease(row:Item):Release{
  const d=releaseSchema.safeParse(row.data);
  if(!d.success||row.status!=='active'||row.version!==1||row.deletedAt)throw conflict();
  return d.data;
}
async function readAck(tx:Tx,tenantId:string,row:Item,d:Release){
  const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,acknowledged),
    sql`${items.data}->>'releaseId'=${row.id}`)).limit(2);
  if(!found.length)return null;
  const [a]=found,parsed=receiptSchema.safeParse(a.data);
  if(found.length!==1||a.deletedAt||a.status!=='recorded'||a.version!==1||a.createdByUserId!==d.recipientId||!parsed.success||
    parsed.data.membershipId!==d.membershipId||parsed.data.reportDigest!==d.reportDigest||
    String(parsed.data.recordedAt)<d.releasedAt)throw conflict();
  return {id:a.id,recordedAt:parsed.data.recordedAt};
}
const samePair=(a:Release,b:Source)=>a.householdId===b.householdId&&a.householdVersion===b.householdVersion&&
  a.petId===b.petId&&a.petVersion===b.petVersion&&a.visitId===b.visitId&&a.visitVersion===b.visitVersion&&a.recipientId===b.recipientId;
async function matchingActive(tx:Tx,tenantId:string,input:Source){
  const list=await tx.select().from(items).where(and(scope(tenantId,released),eq(items.status,'active'),
    sql`${items.data}->>'recipientId'=${input.recipientId}`)).limit(201);
  if(list.length>200)throw conflict();
  const parsed=list.map(row=>({row,data:exactRelease(row)}));
  if(parsed.some(x=>x.data.householdId!==input.householdId))throw conflict();
  const matches=parsed.filter(x=>x.data.visitId===input.visitId);
  if(matches.length>1)throw conflict();
  return matches[0]??null;
}
const safeReport=(r:Preview)=>({...r,outcomeLabel:labels[r.outcome]});

export function registerPetOwnerReports(app:FastifyInstance,path:string,managerGuards:preHandlerHookHandler[],
  canManage:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  const enabled=process.env.OPERATOROS_PET_OWNER_REPORT_PORTAL_ENABLED==='1'&&
    id.safeParse(process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID).success;
  const noCache=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
  const manager={onRequest:noCache,preHandler:managerGuards,bodyLimit:4096};
  const viewer={onRequest:noCache,preHandler:[authenticate],bodyLimit:1024};
  function managerActor(request:FastifyRequest){if(!canManage(request))throw missing();return signed(request,true);}
  async function viewerActor(request:FastifyRequest){
    const context=await resolveTenantContext(request);
    if(!context)throw missing();
    (request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext=context;
    return signed(request,false);
  }
  // Always disclose only this actor's own feature availability. An ordinary
  // production manager sees a disabled result, not a failed network request.
  app.get(path+'/admin/availability',manager,async(request,reply)=>{
    try{
      if(!canManage(request))throw missing();
      const actor=signed(request,true,false);
      return {enabled:enabled&&actor.tenantId===process.env.OPERATOROS_PET_OWNER_REPORT_PILOT_TENANT_ID,tenantId:actor.tenantId};
    }catch(error){return failure(reply,request,error);}
  });
  if(!enabled)return;
  app.get(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=query.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        const prior=await matchingActive(tx,actor.tenantId,input);
        const priorInfo=prior?{id:prior.row.id,version:prior.row.version}:null;
        // An active stale issue is still explicitly revocable by its manager.
        let recipient:Recipient,report:Preview;
        try{recipient=await exactRecipient(tx,actor.tenantId,input.recipientId);report=await readSource(tx,actor.tenantId,input);}
        catch(e){if(prior&&e instanceof Refusal)return {...input,tenantId:actor.tenantId,state:'stale',release:priorInfo};throw e;}
        const reportDigest=makeDigest(report);
        if(prior&&(!samePair(prior.data,input)||prior.data.membershipId!==recipient.membershipId||
          prior.data.accessId!==recipient.accessId||prior.data.reportDigest!==reportDigest))
          return {...input,tenantId:actor.tenantId,state:'stale',release:priorInfo};
        const receipt=prior?await readAck(tx,actor.tenantId,prior.row,prior.data):null;
        return {...input,state:prior?'released':'available',tenantId:actor.tenantId,
          recipient,report:safeReport(report),reportDigest,release:priorInfo,receipt};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/admin',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=command.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        if(input.action==='revoke'){
          const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,released),eq(items.id,input.releaseId))).limit(1);
          if(!row||row.data.visitId!==input.visitId||row.data.recipientId!==input.recipientId)throw missing();
          if(row.status==='revoked'&&row.version===input.expectedVersion+1)
            return {releaseId:row.id,version:row.version,state:'revoked'};
          if(row.version!==input.expectedVersion)throw conflict();
          exactRelease(row);
          await tx.update(items).set({status:'revoked',version:row.version+1,updatedAt:new Date()}).where(eq(items.id,row.id));
          await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
            action:'pet_owner_report_revoked',entityType:released,entityId:row.id,metadata:{moduleSlug:slug}});
          return {releaseId:row.id,version:row.version+1,state:'revoked'};
        }
        if(actor.userId===input.recipientId)throw missing();
        const recipient=await exactRecipient(tx,actor.tenantId,input.recipientId);
        const report=await readSource(tx,actor.tenantId,input),expectedDigest=makeDigest(report);
        if(input.membershipId!==recipient.membershipId||input.accessId!==recipient.accessId||input.reportDigest!==expectedDigest)throw conflict();
        const prior=await matchingActive(tx,actor.tenantId,input);
        if(prior){
          if(!samePair(prior.data,input)||prior.data.reportDigest!==expectedDigest||
            prior.data.membershipId!==recipient.membershipId||prior.data.accessId!==recipient.accessId)throw conflict();
          return {releaseId:prior.row.id,version:prior.row.version,state:'released'};
        }
        // Freeze the scope and digest; source text stays in its original visit.
        const {action,confirmed,...fields}=input;
        const [row]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:released,
          createdByUserId:actor.userId,title:'Private owner visit report release',status:'active',
          data:{...fields,releasedAt:new Date().toISOString()}}).returning({id:items.id,version:items.version});
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
          action:'pet_owner_report_released',entityType:released,entityId:row.id,metadata:{moduleSlug:slug}});
        return {releaseId:row.id,version:row.version,state:'released'};
      });
    }catch(error){return failure(reply,request,error);}
  });
  async function ownerView(tx:Tx,tenantId:string,actor:Recipient,row:Item){
    const d=exactRelease(row);
    if(d.recipientId!==actor.userId||d.membershipId!==actor.membershipId||d.accessId!==actor.accessId)throw missing();
    const report=await readSource(tx,tenantId,d);
    if(makeDigest(report)!==d.reportDigest)throw conflict();
    return {releaseId:row.id,reportDigest:d.reportDigest,report:safeReport(report),
      receipt:await readAck(tx,tenantId,row,d)};
  }
  // An addendum never changes or widens the original report grant. It has a
  // separately reviewed immutable release and receipt, under the same lock.
  async function currentOriginal(tx:Tx,tenantId:string,input:z.infer<typeof exactCorrection>,actorId?:string){
    const [row]=await tx.select().from(items).where(and(scope(tenantId,released),eq(items.id,input.releaseId),eq(items.status,'active'))).limit(1);
    if(!row)throw missing();
    const d=exactRelease(row);
    if(actorId&&d.recipientId!==actorId)throw missing();
    const who=await exactRecipient(tx,tenantId,d.recipientId);
    const match=await matchingActive(tx,tenantId,d);
    if(match?.row.id!==row.id)throw conflict();
    const view=await ownerView(tx,tenantId,who,row);
    if(view.reportDigest!==input.reportDigest)throw conflict();
    return {row,d,who};
  }
  async function approvedCorrection(tx:Tx,tenantId:string,row:Item,d:Release){
    const [visit]=await tx.select().from(items).where(and(scope(tenantId,'industry_v1:service_booking'),eq(items.id,d.visitId),
      eq(items.version,d.visitVersion),eq(items.status,'completed'))).limit(1);
    if(!visit||visit.data.shareCareChecklist!==true||!timestamp(visit.data.careRecordedAt)||!timestamp(visit.data.actualCompletedAt)||
      !id.safeParse(visit.data.careRecordedBy).success||visit.data.careRecordedBy!==visit.data.actualCompletionWorkerId)return null;
    const correctionType='industry_v1:private_care_correction',decisionType='industry_v1:private_care_correction_decision';
    const evidence=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),
      inArray(items.itemType,[correctionType,decisionType]),sql`${items.data}->>'visitId'=${d.visitId}`)).limit(3);
    if(!evidence.length)return null;
    const proposals=evidence.filter(e=>e.itemType===correctionType),decisions=evidence.filter(e=>e.itemType===decisionType);
    if(proposals.length!==1||decisions.length>1||evidence.some(e=>e.deletedAt||e.version!==1||e.data.visitVersion!==d.visitVersion))throw conflict();
    const [proposal]=proposals,[decision]=decisions;
    const field=z.enum(['water','activity','condition']).safeParse(proposal.data.field);
    if(!field.success||proposal.status!=='recorded'||proposal.createdByUserId!==visit.data.careRecordedBy||!timestamp(proposal.data.recordedAt))throw conflict();
    const key={water:'careWater',activity:'careActivity',condition:'careCondition'}[field.data];
    if(proposal.data.original!==visit.data[key])throw conflict();
    const content=petOwnerCareAddendum(visit.data.date,field.data,proposal.data.original,proposal.data.corrected);
    if(!content)throw conflict();
    if(!decision)return null;
    if(decision.data.proposalId!==proposal.id||decision.createdByUserId===proposal.createdByUserId||!decision.createdByUserId||
      !timestamp(decision.data.recordedAt)||String(decision.data.recordedAt)<String(proposal.data.recordedAt)||
      !['approved','declined'].includes(decision.status))throw conflict();
    if(decision.status!=='approved')return null;
    const correctionDigest=createHash('sha256').update(JSON.stringify([row.id,d.reportDigest,d.visitId,d.visitVersion,proposal.id,decision.id,content])).digest('hex');
    return {correctionDigest,proposalId:proposal.id,decisionId:decision.id,decisionAt:String(decision.data.recordedAt),content};
  }
  async function existingCorrection(tx:Tx,tenantId:string,row:Item){
    const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,correctionRelease),
      sql`${items.data}->>'releaseId'=${row.id}`)).limit(2);
    if(found.length>1||found.some(e=>e.deletedAt||e.version!==1||e.status!=='active'))throw conflict();
    return found[0]??null;
  }
  async function correctionView(tx:Tx,tenantId:string,original:Awaited<ReturnType<typeof currentOriginal>>,row:Item,approved:NonNullable<Awaited<ReturnType<typeof approvedCorrection>>>){
    const info=correctionStored.safeParse(row.data),{d}=original;
    if(!info.success||!id.safeParse(row.createdByUserId).success||info.data.releaseId!==original.row.id||info.data.reportDigest!==d.reportDigest||
      info.data.recipientId!==d.recipientId||info.data.membershipId!==d.membershipId||info.data.accessId!==d.accessId||
      info.data.correctionDigest!==approved.correctionDigest||info.data.proposalId!==approved.proposalId||
      info.data.decisionId!==approved.decisionId||info.data.releasedAt<d.releasedAt||info.data.releasedAt<approved.decisionAt)throw conflict();
    const found=await tx.select().from(items).where(and(eq(items.tenantId,tenantId),eq(items.moduleSlug,slug),eq(items.itemType,correctionAck),
      sql`${items.data}->>'addendumId'=${row.id}`)).limit(2);
    let receipt:{id:string;recordedAt:string}|null=null;
    if(found.length){
      const [ack]=found,parsed=correctionReceipt.safeParse(ack.data);
      if(found.length!==1||ack.deletedAt||ack.status!=='recorded'||ack.version!==1||ack.createdByUserId!==d.recipientId||
        !parsed.success||parsed.data.releaseId!==original.row.id||parsed.data.reportDigest!==d.reportDigest||
        parsed.data.addendumId!==row.id||parsed.data.correctionDigest!==approved.correctionDigest||
        parsed.data.membershipId!==d.membershipId||parsed.data.recordedAt<info.data.releasedAt)throw conflict();
      receipt={id:ack.id,recordedAt:parsed.data.recordedAt};
    }
    return {releaseId:original.row.id,reportDigest:d.reportDigest,state:'released' as const,addendumId:row.id,
      correctionDigest:approved.correctionDigest,content:approved.content,receipt};
  }
  // A recipient can request a human review of one exact current report. This
  // is an internal work item only; no external contact, medical claims or ticket send.
  const followKind='industry_v1:private_owner_report_followup',followDecisionKind='industry_v1:private_owner_report_followup_decision';
  const followTopics=z.enum(['report_clarification','future_scheduling_question','service_experience']);
  const followDecision=z.enum(['owner_withdrawn','manager_reviewed']);
  const followAsk=exactCorrection.extend({topic:followTopics,confirmed:z.literal(true)}).strict();
  const followAct=exactCorrection.extend({requestId:id,confirmed:z.literal(true)}).strict();
  const followStored=exactCorrection.extend({topic:followTopics,membershipId:id,accessId:id,requestedAt:z.string().refine(timestamp)}).strict();
  const followDecisionStored=exactCorrection.extend({requestId:id,decision:followDecision,recordedAt:z.string().refine(timestamp)}).strict();
  async function followView(tx:Tx,t:string,original:Awaited<ReturnType<typeof currentOriginal>>){
    const base={tenantId:t,releaseId:original.row.id,reportDigest:original.d.reportDigest};
    const all=await tx.select().from(items).where(and(eq(items.tenantId,t),eq(items.moduleSlug,slug),inArray(items.itemType,[followKind,followDecisionKind]),sql`${items.data}->>'releaseId'=${original.row.id}`)).limit(3).for('share');
    if(!all.length)return {...base,request:null,decision:null};
    const requests=all.filter(r=>r.itemType===followKind),decisions=all.filter(r=>r.itemType===followDecisionKind);
    if(requests.length!==1||decisions.length>1||all.some(r=>r.deletedAt||r.version!==1||r.status!=='recorded'))throw conflict();
    const [r]=requests,stored=followStored.safeParse(r.data);
    if(!stored.success||r.createdByUserId!==original.d.recipientId||stored.data.reportDigest!==original.d.reportDigest||
      stored.data.membershipId!==original.d.membershipId||stored.data.accessId!==original.d.accessId||stored.data.requestedAt<original.d.releasedAt)throw conflict();
    const request={id:r.id,topic:stored.data.topic,requestedAt:stored.data.requestedAt};
    if(!decisions.length)return {...base,request,decision:null};
    const [d]=decisions,parsed=followDecisionStored.safeParse(d.data);
    if(!parsed.success||parsed.data.requestId!==r.id||parsed.data.reportDigest!==original.d.reportDigest||parsed.data.recordedAt<request.requestedAt||
      !id.safeParse(d.createdByUserId).success||(parsed.data.decision==='owner_withdrawn'?d.createdByUserId!==original.d.recipientId:d.createdByUserId===original.d.recipientId))throw conflict();
    return {...base,request,decision:{id:d.id,choice:parsed.data.decision,recordedAt:parsed.data.recordedAt}};
  }
  async function followRun(req:FastifyRequest,action:'read'|'ask'|'withdraw'|'review',managed:boolean){
    const actor=managed?managerActor(req):await viewerActor(req);
    const input=action==='ask'?followAsk.parse(req.body):action==='withdraw'||action==='review'?followAct.parse(req.body):exactCorrection.parse(req.query);
    return db.transaction(async tx=>{
      await lock(tx,actor.tenantId);
      if(managed)await verifyCurrentManager(tx,actor.tenantId,actor.userId);
      const original=await currentOriginal(tx,actor.tenantId,input,managed?undefined:actor.userId);
      const previous=await followView(tx,actor.tenantId,original);
      if(action==='read')return previous;
      if(action==='ask'&&'topic' in input){
        if(previous.request){if(previous.request.topic!==input.topic)throw conflict();return previous;}
        await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:followKind,status:'recorded',title:'Private household report follow-up requested',createdByUserId:actor.userId,data:followStored.parse({releaseId:input.releaseId,reportDigest:input.reportDigest,topic:input.topic,membershipId:original.d.membershipId,accessId:original.d.accessId,requestedAt:new Date().toISOString()})});
      }else if((action==='withdraw'||action==='review')&&'requestId' in input){
        if(!previous.request||previous.request.id!==input.requestId)throw conflict();
        const choice=action==='withdraw'?'owner_withdrawn':'manager_reviewed';
        if(previous.decision){if(previous.decision.choice!==choice)throw conflict();return previous;}
        if(managed&&actor.userId===original.d.recipientId)throw missing();
        await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:followDecisionKind,status:'recorded',title:'Private report follow-up reviewed or withdrawn',createdByUserId:actor.userId,data:followDecisionStored.parse({releaseId:input.releaseId,reportDigest:input.reportDigest,requestId:previous.request.id,decision:choice,recordedAt:new Date().toISOString()})});
      }else throw conflict();
      return followView(tx,actor.tenantId,original);
    });
  }

  // Acknowledging reading is not an approval. An authorized recipient may
  // independently accept the exact released account or request clarification.
  // A needs-review decision starts the existing native internal follow-up
  // queue, without changing the completed visit, original report or care facts.
  const approvalKind='industry_v1:private_owner_report_approval';
  const approvalChoice=z.enum(['accept_report','needs_clarification']);
  const approvalWrite=exactCorrection.extend({choice:approvalChoice,confirmed:z.literal(true)}).strict();
  const approvalStored=exactCorrection.extend({choice:approvalChoice,membershipId:id,accessId:id,ackId:id,recordedAt:z.string().refine(timestamp),followRequestId:id.nullable()}).strict();
  async function approvalView(tx:Tx,t:string,original:Awaited<ReturnType<typeof currentOriginal>>){
   const rows=await tx.select().from(items).where(and(scope(t,approvalKind),sql`${items.data}->>'releaseId'=${original.row.id}`)).limit(2);
   const ack=await readAck(tx,t,original.row,original.d);if(!rows.length)return {tenantId:t,releaseId:original.row.id,reportDigest:original.d.reportDigest,canDecide:!!ack,approval:null};
   const row=rows[0],p=approvalStored.safeParse(row.data);if(rows.length!==1||!p.success||!ack||row.status!=='recorded'||row.version!==1||row.createdByUserId!==original.d.recipientId||p.data.ackId!==ack.id||p.data.reportDigest!==original.d.reportDigest||p.data.membershipId!==original.d.membershipId||p.data.accessId!==original.d.accessId||p.data.recordedAt<ack.recordedAt)throw conflict();
   if(p.data.choice==='needs_clarification'){const follow=await followView(tx,t,original);if(!follow.request||follow.request.id!==p.data.followRequestId||follow.request.topic!=='report_clarification')throw conflict();}else if(p.data.followRequestId)throw conflict();
   return {tenantId:t,releaseId:original.row.id,reportDigest:original.d.reportDigest,canDecide:false,approval:{id:row.id,choice:p.data.choice,recordedAt:p.data.recordedAt,followRequestId:p.data.followRequestId}};
  }
  for(const managed of [false,true]) app.get(path+(managed?'/admin/approval':'/approval'),managed?manager:viewer,async(req,reply)=>{try{const a=managed?managerActor(req):await viewerActor(req),p=exactCorrection.parse(req.query);return await db.transaction(async tx=>{await lock(tx,a.tenantId);if(managed)await verifyCurrentManager(tx,a.tenantId,a.userId);return approvalView(tx,a.tenantId,await currentOriginal(tx,a.tenantId,p,managed?undefined:a.userId));});}catch(e){return failure(reply,req,e);}});
  app.post(path+'/approval',viewer,async(req,reply)=>{try{const a=await viewerActor(req),p=approvalWrite.parse(req.body);return await db.transaction(async tx=>{await lock(tx,a.tenantId);const original=await currentOriginal(tx,a.tenantId,p,a.userId),prior=await approvalView(tx,a.tenantId,original);if(prior.approval){if(prior.approval.choice!==p.choice)throw conflict();return prior;}const ack=await readAck(tx,a.tenantId,original.row,original.d);if(!ack)throw conflict();let followRequestId:string|null=null;
   if(p.choice==='needs_clarification'){const existing=await followView(tx,a.tenantId,original);if(existing.request){if(existing.request.topic!=='report_clarification'||existing.decision?.choice==='owner_withdrawn')throw conflict();followRequestId=existing.request.id;}else{const [r]=await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:followKind,status:'recorded',title:'Private household report clarification requested',createdByUserId:a.userId,data:followStored.parse({releaseId:p.releaseId,reportDigest:p.reportDigest,topic:'report_clarification',membershipId:original.d.membershipId,accessId:original.d.accessId,requestedAt:new Date().toISOString()})}).returning();followRequestId=r.id;}}
   await tx.insert(items).values({tenantId:a.tenantId,moduleSlug:slug,itemType:approvalKind,status:'recorded',title:'Exact household report decision',createdByUserId:a.userId,data:approvalStored.parse({releaseId:p.releaseId,reportDigest:p.reportDigest,choice:p.choice,membershipId:original.d.membershipId,accessId:original.d.accessId,ackId:ack.id,recordedAt:new Date().toISOString(),followRequestId})});return approvalView(tx,a.tenantId,original);
  });}catch(e){return failure(reply,req,e);}});
  app.get(path+'/admin/follow-up/queue',manager,async(req,reply)=>{
    try{
      const actor=managerActor(req);z.object({}).strict().parse(req.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        const queueLimit=100;
        const known=await tx.select().from(items).where(and(scope(actor.tenantId,followKind),eq(items.status,'recorded'))).orderBy(items.id).limit(queueLimit+1);
        if(known.length>queueLimit)throw new Refusal(409,'Follow-up history exceeds this workday review bound; open exact household reports individually.');
        const entries=[];
        for(const row of known){
          const pin=followStored.safeParse(row.data);if(!pin.success)throw conflict();
          try{
            const current=await currentOriginal(tx,actor.tenantId,{releaseId:pin.data.releaseId,reportDigest:pin.data.reportDigest});
            const v=await followView(tx,actor.tenantId,current);
            if(v.request?.id!==row.id)throw conflict();
            if(v.decision)continue;
            const report=await readSource(tx,actor.tenantId,current.d);
            entries.push({releaseId:current.row.id,reportDigest:current.d.reportDigest,requestId:row.id,topic:v.request.topic,requestedAt:v.request.requestedAt,petName:report.petName,date:report.date});
          }catch(e){if(!(e instanceof Refusal))throw e;/* stale/revoked reports never display */}
        }
        return {tenantId:actor.tenantId,entries:entries.sort((a,b)=>a.requestedAt.localeCompare(b.requestedAt))};
      });
    }catch(e){return failure(reply,req,e);}
  });
  app.get(path+'/follow-up',viewer,async(req,reply)=>{try{return await followRun(req,'read',false);}catch(e){return failure(reply,req,e);}});
  app.post(path+'/follow-up',viewer,async(req,reply)=>{try{return await followRun(req,'ask',false);}catch(e){return failure(reply,req,e);}});
  app.post(path+'/follow-up/withdraw',viewer,async(req,reply)=>{try{return await followRun(req,'withdraw',false);}catch(e){return failure(reply,req,e);}});
  app.get(path+'/admin/follow-up',manager,async(req,reply)=>{try{return await followRun(req,'read',true);}catch(e){return failure(reply,req,e);}});
  app.post(path+'/admin/follow-up',manager,async(req,reply)=>{try{return await followRun(req,'review',true);}catch(e){return failure(reply,req,e);}});
  registerPetOwnerSummaryRevision(app,path,{manager,viewer,managerActor,viewerActor,verifyCurrentManager,lock,currentOriginal,missing,conflict,failure});
  registerPetOwnerPractice(app,path,{manager,viewer,managerActor,viewerActor,verifyCurrentManager,lock,currentOriginal,missing,conflict,failure});
  app.get(path+'/admin/correction',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=exactCorrection.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        const original=await currentOriginal(tx,actor.tenantId,input);
        const previous=await existingCorrection(tx,actor.tenantId,original.row);
        const approved=await approvedCorrection(tx,actor.tenantId,original.row,original.d);
        if(!approved){if(previous)throw conflict();return {...input,state:'none'};}
        if(previous)return correctionView(tx,actor.tenantId,original,previous,approved);
        return {...input,state:'available',correctionDigest:approved.correctionDigest,content:approved.content};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/admin/correction',manager,async(request,reply)=>{
    try{
      const actor=managerActor(request),input=releaseCorrection.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);await verifyCurrentManager(tx,actor.tenantId,actor.userId);
        const original=await currentOriginal(tx,actor.tenantId,input);
        const approved=await approvedCorrection(tx,actor.tenantId,original.row,original.d);
        if(!approved)throw missing();
        if(approved.correctionDigest!==input.correctionDigest)throw conflict();
        const previous=await existingCorrection(tx,actor.tenantId,original.row);
        if(previous)return correctionView(tx,actor.tenantId,original,previous,approved);
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:correctionRelease,status:'active',
          createdByUserId:actor.userId,title:'Private owner checklist correction release',data:{releaseId:input.releaseId,
           reportDigest:input.reportDigest,correctionDigest:approved.correctionDigest,proposalId:approved.proposalId,decisionId:approved.decisionId,
           recipientId:original.d.recipientId,membershipId:original.d.membershipId,accessId:original.d.accessId,releasedAt:new Date().toISOString()}}).returning();
        return correctionView(tx,actor.tenantId,original,saved,approved);
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.get(path+'/correction',viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=exactCorrection.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const original=await currentOriginal(tx,actor.tenantId,input,actor.userId);
        const previous=await existingCorrection(tx,actor.tenantId,original.row);
        // Nonreleased internal proposal/decision is indistinguishable from no correction.
        if(!previous)return {...input,state:'none'};
        const approved=await approvedCorrection(tx,actor.tenantId,original.row,original.d);
        if(!approved)throw missing();
        return correctionView(tx,actor.tenantId,original,previous,approved);
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/correction',viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=reviewCorrection.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);const original=await currentOriginal(tx,actor.tenantId,input,actor.userId);
        const previous=await existingCorrection(tx,actor.tenantId,original.row);
        if(!previous||previous.id!==input.addendumId)throw missing();
        const approved=await approvedCorrection(tx,actor.tenantId,original.row,original.d);
        if(!approved)throw missing();
        const value=await correctionView(tx,actor.tenantId,original,previous,approved);
        if(value.correctionDigest!==input.correctionDigest)throw conflict();
        if(value.receipt)return value;
        const recordedAt=new Date().toISOString();
        const [saved]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:correctionAck,status:'recorded',
          createdByUserId:actor.userId,title:'Private owner checklist correction acknowledgment',
          data:{releaseId:input.releaseId,reportDigest:input.reportDigest,addendumId:previous.id,correctionDigest:value.correctionDigest,
            membershipId:original.d.membershipId,recordedAt}}).returning({id:items.id});
        return {...value,receipt:{id:saved.id,recordedAt}};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.get(path,viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request);const query=z.object({entry:z.literal('1').optional()}).strict().parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const recipient=await exactRecipient(tx,actor.tenantId,actor.userId);
        const issued=await tx.select().from(items).where(and(scope(actor.tenantId,released),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(201);
        if(issued.length>200)throw conflict();
        const activeHouseholds=new Set(issued.map(row=>exactRelease(row).householdId));
        if(activeHouseholds.size>1)throw conflict();
        const visits=new Set<string>(),reports:Array<Awaited<ReturnType<typeof ownerView>>>=[];
        for(const row of issued){
          const visitId=String(row.data.visitId);
          if(visits.has(visitId))throw conflict();visits.add(visitId);
          try{reports.push(await ownerView(tx,actor.tenantId,recipient,row));}
          catch(e){if(!(e instanceof Refusal))throw e;/* stale scope never displays */}
        }
        if(query.entry==='1')return {tenantId:actor.tenantId,recipientId:actor.userId,active:reports.length,attention:reports.filter(r=>!r.receipt).length,pending:0};
        return {tenantId:actor.tenantId,recipientId:actor.userId,reports:reports.sort((a,b)=>b.report.date.localeCompare(a.report.date))};
      });
    }catch(error){return failure(reply,request,error);}
  });
  app.post(path+'/acknowledge',viewer,async(request,reply)=>{
    try{
      const actor=await viewerActor(request),input=ackCommand.parse(request.body);
      return await db.transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const recipient=await exactRecipient(tx,actor.tenantId,actor.userId);
        const [row]=await tx.select().from(items).where(and(scope(actor.tenantId,released),eq(items.id,input.releaseId),eq(items.status,'active'),
          sql`${items.data}->>'recipientId'=${actor.userId}`)).limit(1);
        if(!row)throw missing();
        const d=exactRelease(row);
        const match=await matchingActive(tx,actor.tenantId,d);
        if(match?.row.id!==row.id)throw conflict();
        const expected=await ownerView(tx,actor.tenantId,recipient,row);
        if(expected.reportDigest!==input.reportDigest)throw conflict();
        if(expected.receipt)return expected;
        const recordedAt=new Date().toISOString();
        const [ack]=await tx.insert(items).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:acknowledged,
          title:'Private owner report receipt',createdByUserId:actor.userId,status:'recorded',
          data:{releaseId:row.id,reportDigest:expected.reportDigest,membershipId:recipient.membershipId,recordedAt}}).returning({id:items.id});
        await tx.insert(activityFeed).values({tenantId:actor.tenantId,userId:actor.userId,
          action:'pet_owner_report_acknowledged',entityType:acknowledged,entityId:ack.id,metadata:{moduleSlug:slug}});
        return {...expected,receipt:{id:ack.id,recordedAt}};
      });
    }catch(error){return failure(reply,request,error);}
  });
}
