import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,preHandlerHookHandler} from 'fastify';
import {and,eq,isNull,sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../db.js';
import {activityFeed,moduleWorkflowItems as rows} from '../schema.js';
import {appointmentProof,validPetDeskDate} from '../lib/industry/pet-eligibility-desk.js';
import {currentPetEligibilityReview,enforcePetEligibility} from '../lib/industry/pet-eligibility.js';
import {petContract} from '../lib/industry/pet.js';
import {matchesPetSafetyRenewalScope} from '../lib/industry/pet-safety-renewal-scope.js';

type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const slug='pet-service-manager',reviewType='industry_v1:eligibility_review',receiptType='industry_v1:private_eligibility_renewal';
const scope=(tenantId:string,itemType:string)=>and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
  eq(rows.itemType,itemType),isNull(rows.deletedAt));
const inputSchema=z.object({visitId:z.string().uuid(),visitVersion:z.number().int().min(1).max(2147483646),
  proof:z.string().regex(/^[a-f0-9]{64}$/),validThrough:z.string().refine(validPetDeskDate),
  source:z.enum(['in_person_reviewed','written_record_reviewed']),managerVerified:z.literal(true),
  requestScope:z.object({id:z.string().uuid(),version:z.number().int().min(1).max(2147483646)}).strict().optional()}).strict();
const changed={error:'The visit or its clearance evidence changed. Rescan before recording a renewal.'};
const missing={error:'The booked visit was not found.'};
class NativeClearanceConflict extends Error{}

export function registerPetEligibilityRenewal(app:FastifyInstance,path:string,guards:preHandlerHookHandler[],
    isManager:(request:unknown)=>boolean,lock:(tx:Tx,tenantId:string)=>Promise<void>){
  app.post(path,{preHandler:guards,bodyLimit:1536},async(request,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const r=request as FastifyRequest&{tenantContext?:{tenantId:string;membershipRole?:string};user?:{id:string}};
    if(!isManager(request)||!r.tenantContext?.membershipRole||!r.user?.id)return reply.code(404).send(missing);
    const parsed=inputSchema.safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'Confirm the exact visit, new expiry, and source reviewed.'});
    const {tenantId}=r.tenantContext,actorId=r.user.id,input=parsed.data;
    const key=createHash('sha256').update(JSON.stringify([actorId,input.visitId,input.visitVersion,input.proof,input.validThrough,input.source,
      ...(input.requestScope?[input.requestScope.id,input.requestScope.version]:[])])).digest('hex');
    try{
      const result=await db.transaction(async tx=>{
        await lock(tx,tenantId);
        const [visit]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:service_booking'),eq(rows.id,input.visitId))).limit(1);
        if(!visit)return {status:404,body:missing};
        const receipts=await tx.select().from(rows).where(and(eq(rows.tenantId,tenantId),eq(rows.moduleSlug,slug),
          eq(rows.itemType,receiptType),sql`${rows.data}->>'renewalKey'=${key}`)).limit(2);
        const prior=receipts[0];
        if(receipts.length>1||prior&&(prior.deletedAt||prior.status!=='recorded'||prior.createdByUserId!==actorId))
          return {status:409,body:changed};
        if(prior){
          const [renewed]=await tx.select({id:rows.id,status:rows.status,data:rows.data}).from(rows)
            .where(and(scope(tenantId,reviewType),eq(rows.id,String(prior.data.reviewId)))).limit(1);
          if(!renewed||renewed.status!=='recorded'||renewed.data.petId!==prior.data.petId||
            renewed.data.effectiveFrom!==prior.data.effectiveFrom||renewed.data.validThrough!==prior.data.validThrough||
            renewed.data.decision!=='cleared')return {status:409,body:changed};
          return {status:200,body:{receiptId:prior.id,effectiveFrom:prior.data.effectiveFrom,
            validThrough:prior.data.validThrough,state:'recorded'}};
        }
        if(visit.status!=='booked'||visit.version!==input.visitVersion)return {status:409,body:changed};
        if(input.requestScope){
          const [safety]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:staff_request_intake'),
            eq(rows.id,input.requestScope.id))).limit(1);
          if(!safety||safety.status!=='pending'||safety.version!==input.requestScope.version||
            safety.data.visitId!==visit.id||safety.data.petId!==visit.data.petId||
            typeof safety.data.petId!=='string'||typeof safety.data.householdId!=='string')return {status:409,body:changed};
          const [pet]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:pet_profile'),
            eq(rows.id,safety.data.petId))).limit(1);
          const [household]=await tx.select().from(rows).where(and(scope(tenantId,'industry_v1:household'),
            eq(rows.id,safety.data.householdId))).limit(1);
          if(!pet||!household||!matchesPetSafetyRenewalScope(input.requestScope.version,safety,visit,pet,household))
            return {status:409,body:changed};
        }
        const evidence=await appointmentProof(tx,tenantId,visit);
        if(!evidence||!evidence.renewalEligible||evidence.proof!==input.proof)return {status:409,body:changed};
        const petId=String(visit.data.petId),date=evidence.date;
        const priorReview=await currentPetEligibilityReview(tx,tenantId,petId,date);
        if(!priorReview||priorReview.data.decision!=='cleared'||typeof priorReview.data.validThrough!=='string')
          return {status:409,body:changed};
        const expires=Date.parse(input.validThrough+'T00:00:00Z'),begins=Date.parse(date+'T00:00:00Z');
        if(input.validThrough<date||input.validThrough<=priorReview.data.validThrough||expires-begins>365*86400000)
          return {status:409,body:{error:'The renewal must extend the original expiry, cover the visit, and be no more than 366 dates.'}};
        const [later]=await tx.select({id:rows.id}).from(rows).where(and(scope(tenantId,reviewType),
          sql`${rows.data}->>'petId'=${petId} and ${rows.data}->>'effectiveFrom' between ${date} and ${input.validThrough}`)).limit(1);
        if(later)return {status:409,body:{error:'An existing decision takes effect during this period. Review it before replacing dates.'}};
        const data=petContract.eligibility_review.parse({petId,decision:'cleared',effectiveFrom:date,
          validThrough:input.validThrough,reviewNote:'Renewal recorded after manager reviewed existing eligibility evidence.'});
        const next={status:'recorded',data};
        petContract.eligibility_review.validateState(next);
        await enforcePetEligibility({tx,tenantId,kind:'eligibility_review',next,badState:message=>new NativeClearanceConflict(message)});
        const [review]=await tx.insert(rows).values({tenantId,moduleSlug:slug,itemType:reviewType,status:'recorded',
          title:'Dated eligibility renewal',data,createdByUserId:actorId}).returning({id:rows.id});
        const [receipt]=await tx.insert(rows).values({tenantId,moduleSlug:slug,itemType:receiptType,status:'recorded',
          title:'Eligibility renewal review receipt',createdByUserId:actorId,data:{renewalKey:key,visitId:visit.id,visitVersion:visit.version,
            proof:input.proof,petId,source:input.source,
            ...(input.requestScope?{requestId:input.requestScope.id,requestVersion:input.requestScope.version}:{}),priorReviewId:priorReview.id,priorReviewVersion:priorReview.version,
            reviewId:review.id,effectiveFrom:date,validThrough:input.validThrough,recordedAt:new Date().toISOString()}})
          .returning({id:rows.id});
        await tx.insert(activityFeed).values({tenantId,userId:actorId,action:slug+'_industry_created',entityType:reviewType,
          entityId:review.id,metadata:{moduleSlug:slug,status:'recorded',source:'manager_eligibility_renewal'}});
        return {status:201,body:{receiptId:receipt.id,effectiveFrom:date,validThrough:input.validThrough,state:'recorded'}};
      });
      return reply.code(result.status).send(result.body);
    }catch(error){
      if(error instanceof NativeClearanceConflict)return reply.code(409).send(changed);
      request.log.error('Pet eligibility renewal unavailable');
      return reply.code(503).send({error:'Could not verify the renewal. Check current records before retrying.'});
    }
  });
}
