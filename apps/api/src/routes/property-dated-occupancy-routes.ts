import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyDatedOccupancyService,verifyPropertyDatedOccupancySchema} from '../lib/industry/property-dated-occupancy.js';

const base='/v1/modules/'+slug+'/synthetic-dated-occupancy';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const empty=z.object({}).strict();
const unit=z.object({unitId:uuid}).strict();
const track=unit.extend({trackId:uuid});
const event=track.extend({eventId:uuid});
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const day=z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(value=>{
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
});
const selection=z.object({asOf:day}).strict();
const pending=z.object({occupantToken:z.string().regex(/^FIX-PERSON-[A-Z0-9]{3,16}$/),
 sourceToken:z.string().regex(/^FIX-SOURCE-[A-Z0-9]{3,16}$/),startOn:day,endBefore:day,
 expectedPriorHash:digest.nullable(),changeKind:z.enum(['initial','date-correction']),syntheticSourceAttested:z.literal(true)}).strict();
const reviewed=z.object({proposalHash:digest,independentlyCheckedSyntheticSource:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_DATED_OCCUPANCY_INVALID',error:'Check the exact synthetic unit, date range and source token.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_DATED_OCCUPANCY_CONFLICT',error:'The date range overlaps or the exact record version changed.'});
    return reply.code(404).send({code:'HOA_DATED_OCCUPANCY_NOT_FOUND',error:'Exact synthetic record or active unit not found.'});
  }
  request.log.error('HOA synthetic dated occupancy operation failed');
  return reply.code(503).send({code:'HOA_DATED_OCCUPANCY_RETRY',error:'Could not confirm the operation.'});
}

/** Dormant unless explicitly opted in on the actual verified local disposable TCP database. Never applies schema. */
export async function registerPropertyDatedOccupancyRoutes(app:FastifyInstance,options:{syntheticTraining?:boolean;environment?:NodeJS.ProcessEnv}={}){
  const environment=options.environment??process.env;
  if(options.syntheticTraining!==true||environment.PARITY_DATABASE_IS_DISPOSABLE!=='1')return 'disabled' as const;
  try{
    const target=new URL(databasePool.options.connectionString??'');
    const database=target.pathname.slice(1);
    if(!['postgresql:','postgres:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)
       ||target.search||target.hash||!/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(database))return 'unsafe_target' as const;
    const proof=await databasePool.query<{safe:boolean}>(`SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe`,
      [database]);
    if(proof.rows[0]?.safe!==true)return 'unsafe_target' as const;
  }catch{return 'unsafe_target' as const;}
  try{await verifyPropertyDatedOccupancySchema(databasePool);}
  catch{return 'schema_unavailable' as const;}
  const service=propertyDatedOccupancyService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:32768,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};



 app.get(base+'/:unitId',read,async(request,reply)=>{
  try{return await service.audit(actor(request),unit.parse(request.params).unitId,selection.parse(request.query).asOf);}
  catch(error){return sendError(reply,request,error);}
 });
 app.get(base+'/:unitId/tracks/:trackId',read,async(request,reply)=>{
  try{empty.parse(request.query);const keys=track.parse(request.params);return await service.history(actor(request),keys.unitId,keys.trackId);}
  catch(error){return sendError(reply,request,error);}
 });
 const route=base+'/:unitId/tracks/:trackId/events/:eventId';
 app.put(route,write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const keys=event.parse(request.params);
   const {syntheticSourceAttested,...data}=pending.parse(request.body);
   const result=await service.propose(actor(request),keys.unitId,keys.trackId,keys.eventId,data);
   return reply.code(result.created?201:200).send(result.receipt);
  }catch(error){return sendError(reply,request,error);}
 });
 app.put(route+'/review',write,async(request,reply)=>{
  try{
   empty.parse(request.query);
   const keys=event.parse(request.params);
   return await service.approve(actor(request),keys.unitId,keys.trackId,keys.eventId,reviewed.parse(request.body).proposalHash);
  }catch(error){return sendError(reply,request,error);}
 });
 return 'registered' as const;
}
