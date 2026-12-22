import type {FastifyInstance, FastifyReply, FastifyRequest} from 'fastify';
import type {Pool} from 'pg';
import {z} from 'zod';
import {previewGivingPilotBatch, prepareGivingPilotBatch, readGivingPilotReview, recordGivingPilotReview} from '../lib/industry/church-giving-review-pilot.js';
import {requireTenantModuleAccess, requireTenantModuleWriteAccess, type TenantContext} from '../lib/tenant-auth.js';

const moduleSlug='church-ops';
const entry='/v1/modules/church-ops/industry-operations/giving-review';
const batchPath=entry+'/:batchId';
const uuid=z.string().uuid().transform(value=>value.toLowerCase());
const cents=z.number().int().min(0).max(999_999_999);
const prepare=z.object({
  requestId:uuid,confirmed:z.literal(true),
  allocations:z.array(z.object({slot:z.number().int().min(1).max(100),cashCents:cents,checkCents:cents}).strict()).min(1).max(100),
}).strict();
const review=z.object({
  requestId:uuid,version:z.literal(1),confirmed:z.literal(true),cashCents:cents,checkCents:cents,
}).strict();
const parameters=z.object({batchId:uuid}).strict();
type Context=FastifyRequest & {
  authSession?:{sessionType:string; tenantId?:string; moduleId?:string};
  tenantContext?:TenantContext;
  tenantModuleAccessLevel?:string;
  user?:{id:string;status:string;deletedAt?:Date|null};
};
type Pilot={tenantId:string;preparerId:string;reviewerId:string;pool:Pool};
const unavailable=(reply:FastifyReply)=>reply.code(404).send({error:'Giving batch is unavailable.'});
const pending=(reply:FastifyReply)=>reply.code(503).send({error:'Could not confirm the result. Retry the same request.'});

// Only an isolated fixture registers this adapter. No default route, environment
// flag, module registry change, production migration, or provider integration.
export function registerChurchGivingReviewPilotRoutes(app:FastifyInstance,pilot?:Pilot){
  if(!pilot) return;
  const {tenantId,preparerId,reviewerId}=z.object({tenantId:uuid,preparerId:uuid,reviewerId:uuid})
    .refine(pair=>pair.preparerId!==pair.reviewerId).parse(pilot);
  function actor(request:FastifyRequest,role:'prepare'|'review'|'either'){
    const {tenantContext:ctx,user,authSession:session,tenantModuleAccessLevel}=request as Context;
    if(session?.sessionType!=='module' || session.tenantId!==tenantId || session.moduleId!==moduleSlug ||
      ctx?.tenantId!==tenantId || ctx.status!=='active' || ctx.viaPlatformRole || !ctx.membershipRole ||
      ctx.membershipRole==='viewer' || !tenantModuleAccessLevel || ['viewer','none'].includes(tenantModuleAccessLevel) ||
      !user || user.status!=='active' || user.deletedAt) return null;
    if(!((role!=='review' && user.id===preparerId) || (role!=='prepare' && user.id===reviewerId))) return null;
    return {tenantId,actorId:user.id};
  }
  const options={
    onRequest:async (_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},
    bodyLimit:8192,
  };
  const access=requireTenantModuleAccess(moduleSlug);
  const readOptions={...options,preHandler:[access]};
  const writeOptions={...options,preHandler:[access,requireTenantModuleWriteAccess]};
  app.post(entry,writeOptions,async(request,reply)=>{
    const who=actor(request,'prepare');
    if(!who) return unavailable(reply);
    const body=prepare.safeParse(request.body);
    if(!body.success) return reply.code(400).send({error:'Confirm the anonymous numbered allocations in whole cents.'});
    try{
      const receipt=await prepareGivingPilotBatch(pilot.pool,who,body.data.requestId,body.data.allocations);
      return receipt ? {receipt:{...receipt,requestId:body.data.requestId}} : unavailable(reply);
    }catch{return pending(reply);}
  });
  app.get(batchPath,readOptions,async(request,reply)=>{
    const who=actor(request,'either');
    const keys=parameters.safeParse(request.params);
    if(!who || !keys.success) return unavailable(reply);
    try{
      const receipt=await readGivingPilotReview(pilot.pool,who,keys.data.batchId);
      if(receipt) return {receipt};
      const preview=who.actorId===reviewerId && await previewGivingPilotBatch(pilot.pool,who,keys.data.batchId);
      return preview ? {preview} : unavailable(reply);
    }catch{return pending(reply);}
  });
  app.post(batchPath+'/review',writeOptions,async(request,reply)=>{
    const who=actor(request,'review');
    const keys=parameters.safeParse(request.params);
    if(!who || !keys.success) return unavailable(reply);
    const body=review.safeParse(request.body);
    if(!body.success) return reply.code(400).send({error:'Confirm the batch revision and the independent cash and check counts.'});
    try{
      const {requestId,version,cashCents,checkCents}=body.data;
      const receipt=await recordGivingPilotReview(pilot.pool,who,{batchId:keys.data.batchId,requestId,version,cashCents,checkCents});
      return receipt ? {receipt} : unavailable(reply);
    }catch{return pending(reply);}
  });
}
