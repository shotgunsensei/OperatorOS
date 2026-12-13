import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyAccountingEvidenceService} from '../lib/industry/property-accounting-evidence.js';

const base='/v1/modules/'+slug+'/accounting-evidence';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const unitPath=z.object({unitId:uuid}).strict();
const intakePath=z.object({intakeId:uuid}).strict();
const entryPath=z.object({intakeId:uuid,entryId:uuid}).strict();
const asOfQuery=z.object({asOf:dateOnly()}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const opening=z.object({unitId:uuid,asOf:dateOnly(),receiptId:uuid,syntheticOnlyConfirmed:z.literal(true)}).strict();
const sourceRef=z.string().trim().min(4).max(100).regex(/^[A-Za-z0-9_. -]+$/);
const proposal=z.object({kind:z.enum(['obligation','historical_credit','reversal']),relatedId:uuid.nullable(),
  amountCents:z.number().int().min(1).max(100000000).nullable(),method:z.enum(['cash','check']).nullable(),sourceRef,recordedOn:dateOnly(),
  note:z.string().trim().min(8).max(600),syntheticOnlyConfirmed:z.literal(true)}).strict().refine(input=>
    input.kind==='obligation'?input.relatedId===null&&input.amountCents!==null&&input.method===null:
    input.kind==='historical_credit'?input.relatedId!==null&&input.amountCents!==null&&input.method!==null:
    input.relatedId!==null&&input.amountCents===null&&input.method===null);
const seal=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),internalOnlyConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_ACCOUNTING_EVIDENCE_INVALID',error:'Check the synthetic evidence fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_ACCOUNTING_EVIDENCE_CONFLICT',error:'The owner designation or evidence changed, or this action cannot be sealed.'});
    return reply.code(404).send({code:'HOA_ACCOUNTING_EVIDENCE_NOT_FOUND',error:'Authorized unit, intake or entry not found.'});
  }
  request.log.error('HOA accounting evidence operation failed');
  return reply.code(503).send({code:'HOA_ACCOUNTING_EVIDENCE_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyAccountingEvidenceRoutes(app:FastifyInstance,service=propertyAccountingEvidenceService(databasePool),options:{syntheticTraining?:boolean}={}){
  if(options.syntheticTraining!==true)return;
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.overview(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/designation/:unitId',read,async(request,reply)=>{
    try{return await service.pin(actor(request),unitPath.parse(request.params).unitId,asOfQuery.parse(request.query).asOf);}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:intakeId',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.read(actor(request),intakePath.parse(request.params).intakeId);}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:intakeId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {intakeId}=intakePath.parse(request.params),body=opening.parse(request.body);
      const result=await service.open(actor(request),intakeId,body.unitId,body.asOf,body.receiptId);
      return reply.code(result.created?201:200).send(result.intake);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:intakeId/entries/:entryId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {intakeId,entryId}=entryPath.parse(request.params);
      const result=await service.propose(actor(request),intakeId,entryId,proposal.parse(request.body));
      return reply.code(result.created?201:200).send(result.entry);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:intakeId/entries/:entryId/seal',write,async(request,reply)=>{
    try{
      empty.parse(request.query);const {intakeId,entryId}=entryPath.parse(request.params);
      return await service.seal(actor(request),intakeId,entryId,seal.parse(request.body).digest);
    }catch(error){return sendError(reply,request,error);}
  });
}
