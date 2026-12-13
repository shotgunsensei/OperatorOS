import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {approveFoodCatering,FoodCateringError,listFoodCatering,readFoodCatering,recordFoodCateringInquiry} from '../lib/industry/food-catering.js';
import {cateringAcceptance,readCateringAcceptance,recordCateringAcceptance} from '../lib/industry/food-catering-acceptance.js';
import {cateringReadiness} from '../lib/industry/food-catering-readiness-shape.js';
import {CateringReadinessError,readCateringReadiness,recordCateringReadiness} from '../lib/industry/food-catering-readiness.js';
import {cateringApproval,cateringId,cateringInquiry} from '../lib/industry/food-catering-shape.js';

const slug='food-truck-ops',root='/v1/modules/'+slug+'/register/catering';
const inquiry=z.object({id:cateringId}).strict();
const readiness=inquiry.extend({quoteId:cateringId});
const readinessAction=readiness.extend({lineNo:z.string().regex(/^(?:[1-9]|1[0-9]|20)$/).transform(Number),commandId:cateringId});
const acceptancePath=root+'/:id/quotes/:quoteId/acceptance-evidence';
const acceptanceAction=readiness.extend({commandId:cateringId});
const prepPath=root+'/:id/quotes/:quoteId/prep-readiness';
const empty=z.object({}).strict();
const page=empty.extend({after:cateringId.optional()});
const failures={
  CATERING_UNAVAILABLE:[404,'This private catering inquiry is not available.'],
  CATERING_CONFLICT:[409,'This reference is already in use or the quote is already approved. Approved quotes cannot be changed.'],
  CATERING_TIMING:[409,'Use a future service time and a future prep deadline strictly before service.'],
  CATERING_ACCEPTANCE_CONFLICT:[409,'The approved amount or acceptance reference does not match. Recorded evidence cannot be changed.'],
  CATERING_ACCEPTANCE_TIME:[409,'Use a received time after approval and before service. Evidence cannot be recorded after service.'],
  CATERING_TOTAL:[400,'The quote subtotal must be from 1 cent through $1,000,000.00.'],
} as const satisfies Record<FoodCateringError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'CATERING_INVALID',error:'Check the inquiry reference, UTC times, quantities and integer-cent prices.'});
const prepFailures={
  CATERING_PREP_UNAVAILABLE:[404,'This approved catering brief or line is unavailable.'],
  CATERING_PREP_VERSION:[409,'Readiness changed. Load the current brief before updating.'],
  CATERING_PREP_REPLAY:[409,'This review reference already belongs to another action.'],
  CATERING_PREP_QUANTITY:[409,'The shortage cannot exceed the frozen approved quantity.'],
} as const satisfies Record<CateringReadinessError['code'],readonly [number,string]>;
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof CateringReadinessError){
    const [status,message]=prepFailures[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof FoodCateringError){
    const [status,message]=failures[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  request.log.error('Private catering operation could not be confirmed');
  return reply.code(503).send({code:'CATERING_RETRY',error:'Could not confirm this operation. Retry with the same reference.'});
}
function scope(request:FastifyRequest){
  const {tenantContext,user,tenantModuleAccessLevel}=request as FastifyRequest & {
    tenantContext:TenantContext;tenantModuleAccessLevel:string;user:{id:string};
  };
  if(tenantContext.viaPlatformRole||!(tenantModuleAccessLevel==='manager'||(tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(tenantContext.membershipRole??''))))return null;
  return {tenant:tenantContext.tenantId,actor:user.id};
}
const forbidden=(reply:FastifyReply)=>reply.code(403).send({code:'CATERING_MANAGER_REQUIRED',error:'Manager access is required for private catering.'});
// This isolated proof is not a live release switch. Reviewed release work must
// explicitly replace it with an entitled pilot and register the release schema.
export function isDisposableCateringAcceptancePilot(env:NodeJS.ProcessEnv=process.env){
  if(env.OPERATOROS_FOOD_CATERING_ACCEPTANCE_EVIDENCE_PILOT!=='1'||env.PARITY_DATABASE_IS_DISPOSABLE!=='1'
    ||env.APP_ENV!=='test'||env.NODE_ENV!=='test')return false;
  try{
    const db=new URL(env.DATABASE_URL??'');
    return (db.protocol==='postgresql:'||db.protocol==='postgres:')&&['127.0.0.1','localhost','[::1]'].includes(db.hostname)
      &&!db.search&&!db.hash&&/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(db.pathname.slice(1));
  }catch{return false;}
}
export async function registerFoodCateringRoutes(app:FastifyInstance){
  const guard={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:16384};
  app.get(root,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const q=page.safeParse(request.query);if(!q.success)return invalid(reply);
    try{return await listFoodCatering(s,q.data.after);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/:id',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=inquiry.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readFoodCatering(s,path.data.id);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/:id',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=inquiry.safeParse(request.params),body=cateringInquiry.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const out=await recordFoodCateringInquiry(s,path.data.id,body.data);return reply.code(out.created?201:200).send(out.value);}
    catch(e){return fail(request,reply,e);}
  });
  if(isDisposableCateringAcceptancePilot()){
    app.get(acceptancePath,guard,async(request,reply)=>{
      const s=scope(request);if(!s)return forbidden(reply);
      const p=readiness.safeParse(request.params);
      if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
      try{return await readCateringAcceptance({...s,inquiry:p.data.id,quote:p.data.quoteId});}catch(e){return fail(request,reply,e);}
    });
    app.put(acceptancePath+'/:commandId',guard,async(request,reply)=>{
      const s=scope(request);if(!s)return forbidden(reply);
      const p=acceptanceAction.safeParse(request.params),body=cateringAcceptance.safeParse(request.body);
      if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
      try{const out=await recordCateringAcceptance({...s,inquiry:p.data.id,quote:p.data.quoteId},p.data.commandId,body.data);
        return reply.code(out.created?201:200).send(out.value);
      }catch(e){return fail(request,reply,e);}
    });
  }
  app.get(prepPath,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=readiness.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const {id,quoteId}=path.data;
    try{return await readCateringReadiness({...s,inquiry:id,quote:quoteId});}catch(e){return fail(request,reply,e);}
  });
  app.put(prepPath+'/:lineNo/:commandId',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=readinessAction.safeParse(request.params),body=cateringReadiness.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const {id,quoteId,lineNo,commandId}=path.data;
    try{
      const out=await recordCateringReadiness({...s,inquiry:id,quote:quoteId},lineNo,commandId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/:id/approval',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=inquiry.safeParse(request.params),body=cateringApproval.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const out=await approveFoodCatering(s,path.data.id,body.data);return reply.code(out.created?201:200).send(out.value);}
    catch(e){return fail(request,reply,e);}
  });
}
