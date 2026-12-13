import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyReconciliationEvidenceService,verifyPropertyReconciliationEvidenceSchema} from '../lib/industry/property-reconciliation-evidence.js';

const base='/v1/modules/'+slug+'/synthetic-reconciliation';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const empty=z.object({}).strict();
const comparisonPath=z.object({comparisonId:uuid}).strict();
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const fixtureToken=z.string().trim().regex(/^FIXTURE-[A-Z0-9][A-Z0-9_.-]{2,43}$/);
const dateOnly=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value&&value>='2000-01-01'&&value<='2099-12-31';
});
const proposal=z.object({intakeId:uuid,evidenceId:uuid,sourceDigest:digest,rowToken:fixtureToken,
  rowCents:z.number().int().min(1).max(100000000),rowOn:dateOnly,syntheticOnlyConfirmed:z.literal(true)}).strict();
const acknowledge=z.object({digest,outcome:z.enum(['exact','exception']),reason:z.string().trim().min(8).max(400).nullable(),
  syntheticOnlyConfirmed:z.literal(true)}).strict().refine(input=>(input.outcome==='exact')===(input.reason===null));
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_RECONCILIATION_EVIDENCE_INVALID',error:'Check the one-row synthetic evidence fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_RECONCILIATION_EVIDENCE_CONFLICT',error:'The source changed, the row was already used, or the acknowledgment is not eligible.'});
    return reply.code(404).send({code:'HOA_RECONCILIATION_EVIDENCE_NOT_FOUND',error:'Synthetic reconciliation comparison or evidence not found.'});
  }
  request.log.error('HOA synthetic reconciliation evidence operation failed');
  return reply.code(503).send({code:'HOA_RECONCILIATION_EVIDENCE_RETRY',error:'Could not confirm the operation.'});
}

/** Dormant unless explicitly opted in on the actual verified local disposable TCP database. Never applies schema. */
export async function registerPropertyReconciliationEvidenceRoutes(app:FastifyInstance,options:{syntheticTraining?:boolean;environment?:NodeJS.ProcessEnv}={}){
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
  try{await verifyPropertyReconciliationEvidenceSchema(databasePool);}
  catch{return 'schema_unavailable' as const;}
  const service=propertyReconciliationEvidenceService(databasePool);
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.list(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:comparisonId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),comparisonPath.parse(request.params).comparisonId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:comparisonId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const result=await service.propose(actor(request),comparisonPath.parse(request.params).comparisonId,proposal.parse(request.body));
      return reply.code(result.created?201:200).send(result.comparison);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:comparisonId/acknowledge',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const body=acknowledge.parse(request.body);
      return await service.acknowledge(actor(request),comparisonPath.parse(request.params).comparisonId,body.digest,body.outcome,body.reason);
    }catch(error){return sendError(reply,request,error);}
  });
  return 'registered' as const;
}
