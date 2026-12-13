import type { FastifyInstance,FastifyReply } from 'fastify';
import { randomUUID } from 'node:crypto';
import { and,eq,inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../src/db.js';
import { tenantUsers } from '../../src/schema.js';
import { requireTenantMember } from '../../src/lib/tenant-auth.js';
import { careDispositionCodes,CareRehearsalRefusal,createCareInvitationRehearsal,type CareActor } from './church-care-invitation-rehearsal.js';

const path='/v1/modules/church-ops/industry-operations/care-invitation-rehearsal';
const uuid=z.string().uuid();
const key=z.object({id:uuid});
const version=z.number().int().positive().max(2_147_483_646);
const invite=z.object({adultId:uuid,reviewerId:uuid,reviewEndsAt:z.string().datetime(),eraseAt:z.string().datetime()}).strict();
const consent=z.object({expectedVersion:version,choice:z.enum(['grant','decline','withdraw'])}).strict();
const disposition=z.object({expectedVersion:version,code:z.enum(careDispositionCodes)}).strict();
const cohort=z.array(uuid).min(1).max(20);
const allowlist=z.object({syntheticOnly:z.literal(true),tenantId:uuid,coordinators:cohort,reviewers:cohort,adults:cohort}).strict();
const missing=()=>new CareRehearsalRefusal(404,'No private rehearsal envelope is available.');
function actor(request:unknown):CareActor{
  const {tenantContext,user,authSession}=request as {
    tenantContext:{tenantId:string;membershipRole:string|null;viaPlatformRole:boolean};user:{id:string};authSession?:{sessionType:string};
  };
  if(authSession?.sessionType!=='platform'||tenantContext.viaPlatformRole||
    !['owner','admin','member'].includes(tenantContext.membershipRole??''))throw missing();
  return {tenantId:tenantContext.tenantId,userId:user.id};
}
function fail(reply:FastifyReply,error:unknown){
  if(error instanceof CareRehearsalRefusal)return reply.code(error.status).send({error:error.message});
  if(error instanceof z.ZodError)return reply.code(400).send({error:'Check the required rehearsal fields.'});
  return reply.code(503).send({error:'The private rehearsal is unavailable.'});
}
export async function registerDormantChurchCareInvitationRehearsal(app:FastifyInstance,options?:unknown,now=Date.now,environment=process.env){
  if(environment.PARITY_DATABASE_IS_DISPOSABLE!=='1')return;
  const config=allowlist.safeParse(options);
  if(!config.success)return;
  const actorIds=[...config.data.coordinators,...config.data.reviewers,...config.data.adults];
  if(new Set(actorIds).size!==actorIds.length)return;
  const lab=createCareInvitationRehearsal(config.data,now,randomUUID);
  const auth=(request:unknown)=>{const who=actor(request);if(who.tenantId!==config.data.tenantId)throw missing();return who;};
  const opts={preHandler:[requireTenantMember],bodyLimit:4096,
    onRequest:async (_:unknown,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');}};
  app.post(path+'/invite',opts,async(request,reply)=>{
    try{
      const who=auth(request);
      if(!config.data.coordinators.includes(who.userId))throw missing();
      const input=invite.parse(request.body);
      if(!config.data.adults.includes(input.adultId)||!config.data.reviewers.includes(input.reviewerId))throw missing();
      const rows=await db.select({id:tenantUsers.userId}).from(tenantUsers).where(and(eq(tenantUsers.tenantId,who.tenantId),
        inArray(tenantUsers.userId,[input.adultId,input.reviewerId]),inArray(tenantUsers.role,['owner','admin','member'])));
      if(rows.length!==2)throw missing();
      return reply.code(201).send({invitation:lab.invite(who,{...input,reviewEndsAt:Date.parse(input.reviewEndsAt),eraseAt:Date.parse(input.eraseAt)})});
    }catch(e){return fail(reply,e);}
  });
  app.get(path+'/adult/:id',opts,async(request,reply)=>{
    try{const who=auth(request),{id}=key.parse(request.params);return {envelope:lab.readAdult(who,id)};}
    catch(e){return fail(reply,e);}
  });
  app.post(path+'/adult/:id/consent',opts,async(request,reply)=>{
    try{
      const who=auth(request),{id}=key.parse(request.params),input=consent.parse(request.body);
      return {envelope:lab.consent(who,id,input.expectedVersion,input.choice)};
    }catch(e){return fail(reply,e);}
  });
  app.get(path+'/reviewer/:id',opts,async(request,reply)=>{
    try{const who=auth(request),{id}=key.parse(request.params);return {envelope:lab.readReviewer(who,id)};}
    catch(e){return fail(reply,e);}
  });
  app.post(path+'/reviewer/:id/review',opts,async(request,reply)=>{
    try{
      const who=auth(request),{id}=key.parse(request.params),input=disposition.parse(request.body);
      return {envelope:lab.recordReview(who,id,input.expectedVersion,input.code)};
    }catch(e){return fail(reply,e);}
  });
  return {sweep:lab.sweep,count:lab.count};
}
