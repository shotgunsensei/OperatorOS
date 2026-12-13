import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as rows,tenants,tenantUsers,users} from '../schema.js';
import {authenticate} from '../lib/auth.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {resolveTenantModuleAccess} from '../lib/tenant-entitlements.js';
import {canonicalPetHomeworkVideo} from '../lib/industry/pet-homework-policy.js';

const slug='pet-service-manager', releaseKind='pet_owner_homework_release_v1', receiptKind='pet_owner_homework_receipt_v1';
const managerPath='/v1/modules/'+slug+'/owner-homework-pilot/releases';
const ownerPath='/v1/pet-owner-homework-pilot';
const acknowledge='received_homework_edition_v1', empty=z.object({}).strict();
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const version=z.number().int().positive().max(2147483646);
const proof=z.string().regex(/^[a-f0-9]{64}$/);
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Row=typeof rows.$inferSelect;
type Claims=FastifyRequest&{user:{id:string};authSession?:{sessionType:string};tenantContext?:TenantContext;tenantModuleAccessLevel?:string};
class BoundaryError extends Error{constructor(readonly status:number,message:string){super(message);}}
const hidden=()=>new BoundaryError(404,'No current homework release was found.');
const changed=()=>new BoundaryError(409,'The homework release changed. Recheck the current edition.');
function replyError(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof BoundaryError)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the homework request format.'});
  request.log.error('Pet homework pilot could not verify its scope');
  return reply.code(503).send({error:'The homework pilot could not confirm access.'});
}
const noStore=async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');};
const scope=(tenantId:string,itemType:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),eq(rows.itemType,itemType),isNull(rows.deletedAt));
const field=(key:string,value:string)=>sql`${rows.data}->>${key}=${value}`;
const lock=async(tx:Tx,value:string)=>{await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${value},0))`);};
function manager(request:FastifyRequest){
  const req=request as Claims, ctx=req.tenantContext;
  if(req.authSession?.sessionType!=='platform'||!ctx||ctx.viaPlatformRole||!ctx.membershipRole||
     (req.tenantModuleAccessLevel!=='manager'&&!(req.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(ctx.membershipRole))))throw hidden();
  return {tenantId:ctx.tenantId,userId:req.user.id};
}
function signedUser(request:FastifyRequest){
  const req=request as Claims;if(req.authSession?.sessionType!=='platform')throw hidden();return req.user.id;
}
async function assertExternal(tx:Tx,tenantId:string,userId:string){
  const [user]=await tx.select({status:users.status,role:users.role,platformRole:users.platformRole}).from(users).where(eq(users.id,userId)).limit(1);
  const [tenant]=await tx.select({status:tenants.status}).from(tenants).where(eq(tenants.id,tenantId)).limit(1);
  if(!user||user.status!=='active'||user.role!=='user'||user.platformRole!=='user'||tenant?.status!=='active')throw hidden();
  const [entry]=await tx.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,userId))).limit(1);
  if(entry||(await resolveTenantModuleAccess(userId,tenantId,slug)).hasAccess)throw hidden();
}
async function audit(tx:Tx,row:Row,userId:string,action:string){
  await tx.insert(activityFeed).values({tenantId:row.tenantId,userId,action,entityType:row.itemType,entityId:row.id,metadata:{moduleSlug:slug}});
}
async function editionEvidence(tx:Tx,tenantId:string,householdId:string,petId:string,handoffId:string,handoffVersion:number){
  const [selected]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:homework_handoff'),eq(rows.id,handoffId),
    eq(rows.version,handoffVersion),eq(rows.status,'acknowledged'))).limit(1);
  if(!selected||!uuid.safeParse(selected.data.homeworkEditionId).success||!uuid.safeParse(selected.data.visitId).success)throw hidden();
  const [profile]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:pet_profile'),eq(rows.id,petId),field('householdId',householdId))).limit(1);
  const [household]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,'industry_v1:household'),eq(rows.id,householdId))).limit(1);
  const [visit]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:service_booking'),eq(rows.id,String(selected.data.visitId)),
    eq(rows.status,'completed'),field('petId',petId))).limit(1);
  const [edition]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:homework_edition'),eq(rows.id,String(selected.data.homeworkEditionId)),
    eq(rows.status,'approved'))).limit(1);
  if(!profile||!household||!visit||!edition||typeof edition.data.topic!=='string'||!visit.data.ownerSummary||selected.data.visitVersion!==visit.version)throw hidden();
  const [latest]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,'industry_v1:homework_edition'),field('topic',edition.data.topic)))
    .orderBy(sql`(${rows.data}->>'revision')::int desc`).limit(1);
  if(latest?.id!==edition.id)throw hidden(); // No reverting to a retired/superseded edition.
  const label=selected.data.homeworkLabel, instructions=selected.data.practiceInstructions, video=selected.data.publicVideo, revision=selected.data.homeworkRevision;
  const pet=profile.title.replace(/[\x00-\x1f\x7f]+/g,' ').trim()||'Pet';
  if(typeof label!=='string'||!label||label.length>100||typeof instructions!=='string'||!instructions||instructions.length>2000||
     typeof video!=='string'||canonicalPetHomeworkVideo(video)!==video||typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<1||pet.length>160||
     selected.data.petLabel!==pet||visit.data.homeworkEditionId!==edition.id||visit.data.homeworkRevisionSnapshot!==revision||
     visit.data.homeworkLabelSnapshot!==label||visit.data.homeworkInstructionsSnapshot!==instructions||visit.data.homeworkVideoSnapshot!==video||
     edition.data.revision!==revision||edition.data.label!==label||edition.data.instructions!==instructions||edition.data.video!==video)throw hidden();
  const material={pet,label,instructions,video,revision};
  const digest=createHash('sha256').update(JSON.stringify([tenantId,householdId,petId,handoffId,handoffVersion,visit.id,visit.version,edition.id,edition.version,material])).digest('hex');
  return {material,digest,editionId:edition.id};
}
async function loadCurrent(tx:Tx,userId:string){
  const active=await tx.select().from(rows).where(and(eq(rows.moduleSlug,slug),eq(rows.itemType,releaseKind),eq(rows.status,'released'),
    isNull(rows.deletedAt),field('userId',userId))).limit(2);
  if(active.length!==1)throw hidden();
  const release=active[0];
  await lock(tx,'industry-v1:'+release.tenantId+':'+slug);
  await assertExternal(tx,release.tenantId,userId);
  const evidence=await editionEvidence(tx,release.tenantId,String(release.data.householdId),String(release.data.petId),
    String(release.data.handoffId),Number(release.data.handoffVersion));
  if(evidence.digest!==release.data.digest||evidence.editionId!==release.data.editionId)throw hidden();
  return {release,evidence};
}
async function getReceipt(tx:Tx,release:Row){
  const existing=await tx.select().from(rows).where(and(scope(release.tenantId,receiptKind),field('releaseId',release.id))).limit(2);
  if(existing.length>1)throw hidden();
  return existing[0];
}

// Strictly opt-in synthetic proof; no production route, gateway entry, or fallthrough.
export function registerPetOwnerHomeworkPilot(app:FastifyInstance,{syntheticPilot=false}:{syntheticPilot?:boolean}={}){
  if(syntheticPilot!==true)return;
  const managerOptions={onRequest:noStore,preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:1024};
  const ownerOptions={onRequest:noStore,preHandler:[authenticate],bodyLimit:256};
  app.post(managerPath,managerOptions,async(request,reply)=>{
    try{
      const actor=manager(request);empty.parse(request.query);
      const input=z.object({userId:uuid,householdId:uuid,petId:uuid,handoffId:uuid,handoffVersion:version,
        confirmedHouseholdIdentity:z.literal(true)}).strict().parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,'pet-owner-homework:'+input.userId);
        await lock(tx,'industry-v1:'+actor.tenantId+':'+slug);
        await assertExternal(tx,actor.tenantId,input.userId);
        const evidence=await editionEvidence(tx,actor.tenantId,input.householdId,input.petId,input.handoffId,input.handoffVersion);
        const existing=await tx.select().from(rows).where(and(eq(rows.moduleSlug,slug),eq(rows.itemType,releaseKind),
          eq(rows.status,'released'),isNull(rows.deletedAt),field('userId',input.userId))).limit(2);
        if(existing.length>1)throw hidden();
        if(existing[0]){
          if(existing[0].tenantId!==actor.tenantId||existing[0].data.digest!==evidence.digest)throw changed();
          return {release:existing[0],replay:true};
        }
        const [old]=await tx.select().from(rows).where(and(scope(actor.tenantId,releaseKind),field('userId',input.userId),field('digest',evidence.digest))).limit(1);
        if(old)throw changed(); // Revocation cannot be undone for this exact release.
        const [release]=await tx.insert(rows).values({tenantId:actor.tenantId,moduleSlug:slug,itemType:releaseKind,status:'released',
          title:'Pinned owner homework release',createdByUserId:actor.userId,
          data:{userId:input.userId,householdId:input.householdId,petId:input.petId,handoffId:input.handoffId,
            handoffVersion:input.handoffVersion,editionId:evidence.editionId,digest:evidence.digest}}).returning();
        await audit(tx,release,actor.userId,'pet_owner_homework_released');
        return {release,replay:false};
      });
      return reply.code(result.replay?200:201).send({id:result.release.id,version:result.release.version});
    }catch(error){return replyError(request,reply,error);}
  });
  app.patch(managerPath+'/:id/revoke',managerOptions,async(request,reply)=>{
    try{
      const actor=manager(request);empty.parse(request.query);
      const {id}=z.object({id:uuid}).strict().parse(request.params), {expectedVersion}=z.object({expectedVersion:version}).strict().parse(request.body);
      return await db.transaction(async tx=>{
        const [prior]=await tx.select().from(rows).where(and(scope(actor.tenantId,releaseKind),eq(rows.id,id))).limit(1);
        if(!prior||typeof prior.data.userId!=='string')throw hidden();
        await lock(tx,'pet-owner-homework:'+prior.data.userId);
        const [release]=await tx.select().from(rows).where(and(scope(actor.tenantId,releaseKind),eq(rows.id,id))).limit(1);
        if(!release)throw hidden();
        if(release.status==='revoked'&&release.version===expectedVersion+1)return {id,version:release.version,status:'revoked'};
        if(release.status!=='released'||release.version!==expectedVersion)throw changed();
        const [updated]=await tx.update(rows).set({status:'revoked',version:expectedVersion+1,updatedAt:new Date()})
          .where(and(scope(actor.tenantId,releaseKind),eq(rows.id,id),eq(rows.version,expectedVersion))).returning();
        if(!updated)throw changed();
        await audit(tx,updated,actor.userId,'pet_owner_homework_revoked');
        return {id,version:updated.version,status:'revoked'};
      });
    }catch(error){return replyError(request,reply,error);}
  });
  app.get(managerPath+'/:id/receipt',managerOptions,async(request,reply)=>{
    try{
      const {tenantId}=manager(request);empty.parse(request.query);
      const {id}=z.object({id:uuid}).strict().parse(request.params);
      return await db.transaction(async tx=>{
        const [release]=await tx.select().from(rows).where(and(scope(tenantId,releaseKind),eq(rows.id,id))).limit(1);
        if(!release)throw hidden();
        const receipt=await getReceipt(tx,release);
        return {receipt:receipt?{acknowledgedAt:receipt.data.acknowledgedAt,editionRevision:receipt.data.editionRevision,
          meaning:'receipt_only'}:null};
      });
    }catch(error){return replyError(request,reply,error);}
  });
  app.get(ownerPath,ownerOptions,async(request,reply)=>{
    try{
      const userId=signedUser(request);empty.parse(request.query);
      return await db.transaction(async tx=>{
        await lock(tx,'pet-owner-homework:'+userId);
        const {release,evidence}=await loadCurrent(tx,userId);
        const receipt=await getReceipt(tx,release);
        return {material:evidence.material,digest:evidence.digest,acknowledgedAt:receipt?.data.acknowledgedAt??null};
      });
    }catch(error){return replyError(request,reply,error);}
  });
  app.post(ownerPath+'/acknowledge',ownerOptions,async(request,reply)=>{
    try{
      const userId=signedUser(request);empty.parse(request.query);
      const input=z.object({consent:z.literal(acknowledge),digest:proof}).strict().parse(request.body);
      const result=await db.transaction(async tx=>{
        await lock(tx,'pet-owner-homework:'+userId);
        const {release,evidence}=await loadCurrent(tx,userId);
        if(input.digest!==evidence.digest)throw changed();
        const prior=await getReceipt(tx,release);
        if(prior){
          if(prior.createdByUserId!==userId||prior.data.digest!==input.digest)throw hidden();
          return {row:prior,replay:true};
        }
        const [row]=await tx.insert(rows).values({tenantId:release.tenantId,moduleSlug:slug,itemType:receiptKind,status:'acknowledged',
          title:'Owner received exact homework edition',createdByUserId:userId,data:{releaseId:release.id,digest:input.digest,
            editionRevision:evidence.material.revision,meaning:'receipt_only',acknowledgedAt:new Date().toISOString()}}).returning();
        await audit(tx,row,userId,'pet_owner_homework_received');
        return {row,replay:false};
      });
      return reply.code(result.replay?200:201).send({acknowledgedAt:result.row.data.acknowledgedAt,meaning:'receipt_only'});
    }catch(error){return replyError(request,reply,error);}
  });
}
