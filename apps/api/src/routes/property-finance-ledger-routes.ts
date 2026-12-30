import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {financeCommand,financeDate,financeFund,financeId,financePeriod,financeSeal} from '../lib/industry/property-finance-core.js';
import {propertyFinanceLedger} from '../lib/industry/property-finance-ledger.js';
const base='/v1/modules/'+slug+'/finance-ledger';
const selection=z.object({fund:financeFund,period:financePeriod}).strict();
const command=z.object({requestId:financeId,expectedHead:financeSeal.nullable(),asOf:financeDate,confirmed:z.literal(true),command:financeCommand}).strict();
const query=z.object({asOf:financeDate}).strict();
const empty=z.object({}).strict();
function actor(request:FastifyRequest):PropertyActor{
 const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
 const manager=!auth.hoaPortalOnly&&!auth.tenantContext.viaPlatformRole&&auth.tenantContext.status==='active'&&
  (auth.tenantModuleAccessLevel==='manager'||auth.tenantModuleAccessLevel==='module_admin'||auth.tenantModuleAccessLevel==='user'&&['owner','admin'].includes(auth.tenantContext.membershipRole??''));
 return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function failure(reply:FastifyReply,request:FastifyRequest,error:unknown){
 if(error instanceof z.ZodError)return reply.code(400).send({error:'Check exact finance scope and command fields.'});
 if(error instanceof PropertyCaseError){
  if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({error:'Explicit current finance role and approved scope required.'});
  if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({error:'Current ledger or reviewed source changed; read the exact period before retrying.'});
  return reply.code(404).send({error:'Exact finance record unavailable.'});
 }
 request.log.error('Private HOA finance ledger operation failed');
 return reply.code(503).send({error:'Result could not be confirmed. Recover the exact original request before resubmitting.'});
}
export function registerPropertyFinanceLedgerRoutes(app:FastifyInstance,service=propertyFinanceLedger(databasePool)){
 const read={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','private, no-store');},
  preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')]};
 const write={...read,bodyLimit:524288,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.get(base+'/access',read,async(request,reply)=>{try{empty.parse(request.query);return await service.access(actor(request));}catch(error){return failure(reply,request,error);}});
 app.get(base+'/:fund/:period',read,async(request,reply)=>{
  try{const a=actor(request),p=selection.parse(request.params);return await service.read(a,{...p,tenantId:a.tenantId},query.parse(request.query).asOf);}catch(error){return failure(reply,request,error);}
 });
 app.get(base+'/:fund/:period/options',read,async(request,reply)=>{
  try{empty.parse(request.query);const a=actor(request),p=selection.parse(request.params);return await service.options(a,{...p,tenantId:a.tenantId});}catch(error){return failure(reply,request,error);}
 });
 app.get(base+'/:fund/:period/requests/:requestId',read,async(request,reply)=>{
  try{empty.parse(request.query);const a=actor(request),{requestId,...p}=selection.extend({requestId:financeId}).parse(request.params);return await service.readRequest(a,{...p,tenantId:a.tenantId},requestId);}catch(error){return failure(reply,request,error);}
 });
 app.get(base+'/:fund/:period/budget/:planId/:revision',read,async(request,reply)=>{
  try{const a=actor(request),{planId,revision,...p}=selection.extend({planId:financeId,revision:z.coerce.number().int().min(1).max(10000)}).parse(request.params);
   return await service.budgetComparison(a,{...p,tenantId:a.tenantId},planId,revision,query.parse(request.query).asOf);}catch(error){return failure(reply,request,error);}
 });
 app.post(base+'/:fund/:period',write,async(request,reply)=>{
  try{empty.parse(request.query);const a=actor(request),p=selection.parse(request.params),b=command.parse(request.body);
   const result=await service.execute(a,{...p,tenantId:a.tenantId},b.requestId,b.expectedHead,b.command,b.asOf);
   return reply.code(result.created?201:200).send(result);}catch(error){return failure(reply,request,error);}
 });
}
