import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {verifyPropertySyntheticBankPreviewSchema} from '../lib/industry/property-synthetic-bank-preview.js';
import {propertySyntheticBankMatchingService,verifyPropertySyntheticBankMatchingSchema} from '../lib/industry/property-synthetic-bank-matching.js';

const base='/v1/modules/'+slug+'/synthetic-bank-candidates';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const scope=z.object({previewId:uuid}).strict();
const day=z.string().regex(/^20\d\d-\d{2}-\d{2}$/).refine(value=>{
 const date=new Date(value+'T00:00:00Z');
 return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
});
const query=z.object({fingerprint:z.string().regex(/^[a-f0-9]{64}$/),from:day,to:day}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_BANK_CANDIDATES_INVALID',error:'Check the exact fixture fingerprint and day window.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_BANK_CANDIDATES_CONFLICT',error:'The fixture fingerprint or bounded day window could not be verified.'});
    return reply.code(404).send({code:'HOA_BANK_CANDIDATES_NOT_FOUND',error:'Synthetic preview not found.'});
  }
  request.log.error('HOA synthetic bank preview operation failed');
  return reply.code(503).send({code:'HOA_BANK_CANDIDATES_RETRY',error:'Could not confirm the operation.'});
}

/** Dormant unless explicitly opted in on the actual verified local disposable TCP database. Never applies schema. */
export async function registerPropertySyntheticBankMatchingRoutes(app:FastifyInstance,options:{syntheticTraining?:boolean;environment?:NodeJS.ProcessEnv}={}){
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
  try{await verifyPropertySyntheticBankPreviewSchema(databasePool);await verifyPropertySyntheticBankMatchingSchema(databasePool);}
  catch{return 'schema_unavailable' as const;}
  const service=propertySyntheticBankMatchingService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };

 app.get(base+'/:previewId',read,async(request,reply)=>{
  try{
   const {previewId}=scope.parse(request.params);
   const {fingerprint,from,to}=query.parse(request.query);
   return await service.examine(actor(request),previewId,fingerprint,from,to);
  }catch(error){return sendError(reply,request,error);}
 });
 return 'registered' as const;
}
