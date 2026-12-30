import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import {z} from 'zod';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {churchGivingLedgerService} from '../lib/industry/church-giving-ledger-service.js';
import {verifyChurchGivingLedgerSchema} from '../lib/industry/church-giving-ledger-schema.js';
import {GivingRefusal,MAX_GIVING_CENTS} from '../lib/industry/church-giving-ledger-domain.js';

const slug='church-ops',base='/v1/modules/'+slug+'/giving-ledger';
const uuid=z.string().uuid().transform(v=>v.toLowerCase());
const code=z.string().regex(/^[A-Z][A-Z0-9_-]{1,31}$/);
const cents=z.number().int().min(0).max(MAX_GIVING_CENTS);
const date=z.string().regex(/^20\d{2}-\d\d-\d\d$/);
const version=z.number().int().min(1).max(100);
const allocation=z.object({fundCode:code,cashCents:cents,checkCents:cents}).strict();
const allocations=z.array(allocation).min(1).max(100);
const draft=z.object({date,source:z.enum(['manual','aggregate-csv']),allocations}).strict();
const command=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('fund'),fundCode:code}).strict(),
 z.object({kind:z.literal('grant'),targetUserId:uuid,role:z.enum(['prepare','review','both','none'])}).strict(),
 z.object({kind:z.literal('create'),batchId:uuid,draft}).strict(),
 z.object({kind:z.literal('correct'),batchId:uuid,expectedVersion:version,
  draft,reason:z.enum(['count-error','allocation-error','date-error','source-revision'])}).strict(),
 z.object({kind:z.literal('review'),batchId:uuid,expectedVersion:version,counted:allocations}).strict(),
 z.object({kind:z.literal('reconcile'),batchId:uuid,expectedVersion:version,reviewEventId:uuid,depositDate:date,depositCents:cents}).strict()
]);
const empty=z.object({}).strict();
function actor(request:FastifyRequest){
 const r=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string};
 return {tenantId:r.tenantContext.tenantId,userId:r.user.id,moduleAccess:r.tenantModuleAccessLevel};
}
function failure(request:FastifyRequest,reply:FastifyReply,error:unknown){
 if(error instanceof GivingRefusal)return reply.code(error.status).send({code:error.code,error:error.message});
 if(error instanceof z.ZodError)return reply.code(400).send({code:'CHURCH_GIVING_INVALID',error:'Check the exact aggregate giving fields.'});
 // Do not emit donor, fund, finance amounts, submitted command or DB text.
 request.log.error('Church giving pilot operation could not be verified');
 return reply.code(503).send({code:'CHURCH_GIVING_RETRY',error:'Could not confirm the ledger operation. Retry the exact original command or refresh the saved batch.'});
}
// Controlled pilot requires an explicit, canonical tenant UUID list. Missing,
 // malformed, wildcard, empty or duplicate entries disable the entire mount.
export function parseChurchGivingPilotTenantIds(raw:string|undefined):ReadonlySet<string>|null{
 if(!raw)return null;
 const parts=raw.split(',');
 if(parts.length>100||parts.some(part=>!uuid.safeParse(part).success))return null;
 const normalized=parts.map(part=>part.toLowerCase());
 const ids=new Set(normalized);
 return ids.size===parts.length?ids:null;
}
const mounted=new WeakSet<FastifyInstance>();
export async function mountChurchGivingLedgerIfEnabled(app:FastifyInstance,environment:NodeJS.ProcessEnv=process.env){
 if(environment.OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_ENABLED!=='1')return 'disabled' as const;
 const allowedTenants=parseChurchGivingPilotTenantIds(environment.OPERATOROS_CHURCH_GIVING_LEDGER_PILOT_TENANT_IDS);
 if(!allowedTenants)return 'scope_unavailable' as const;
 if(mounted.has(app))return 'registered' as const;
 try{await verifyChurchGivingLedgerSchema(databasePool);}catch{return 'schema_unavailable' as const;}
 const service=churchGivingLedgerService(databasePool);
 const requirePilotTenant=async(request:FastifyRequest,reply:FastifyReply)=>{
  // Only the central authenticated tenant context is authority, never a raw header.
  const ctx=(request as FastifyRequest&{tenantContext?:TenantContext}).tenantContext;
  if(!ctx||typeof ctx.tenantId!=='string'||!allowedTenants.has(ctx.tenantId.toLowerCase()))
   return reply.code(404).send({code:'CHURCH_GIVING_NOT_FOUND',error:'Giving pilot not available.'});
 };
 const read={onRequest:async(_req:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
  preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requirePilotTenant]};
 const write={...read,bodyLimit:32768,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
 app.get(base+'/access',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.access(actor(request));}catch(e){return failure(request,reply,e);}
 });
 app.get(base+'/members',read,async(request,reply)=>{
  try{empty.parse(request.query);return await service.members(actor(request));}catch(e){return failure(request,reply,e);}
 });
 app.get(base+'/batches',read,async(request,reply)=>{
  try{
   const q=z.object({before:z.string().regex(/^[1-9]\d{0,18}$/).refine(v=>BigInt(v)<=9223372036854775807n).optional()}).strict().parse(request.query);
   return await service.list(actor(request),q.before??null);
  }catch(e){return failure(request,reply,e);}
 });
 app.get(base+'/batches/:batchId',read,async(request,reply)=>{
  try{empty.parse(request.query);const p=z.object({batchId:uuid}).strict().parse(request.params);
    return await service.read(actor(request),p.batchId);
  }catch(e){return failure(request,reply,e);}
 });
 app.get(base+'/batches/:batchId/review-evidence',read,async(request,reply)=>{
  try{
   const p=z.object({batchId:uuid}).strict().parse(request.params);
   const queryVersion=z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(version);
   const q=z.object({version:queryVersion,latestVersion:queryVersion,sourceEventId:uuid,reviewEventId:uuid,reconciliationEventId:uuid}).strict().parse(request.query);
   return await service.reviewEvidence(actor(request),p.batchId,q);
  }catch(e){return failure(request,reply,e);}
 });
 app.get(base+'/batches/:batchId/aggregate-close',read,async(request,reply)=>{
  try{empty.parse(request.query);const p=z.object({batchId:uuid}).strict().parse(request.params);
   return await service.closeHistory(actor(request),p.batchId);
  }catch(e){return failure(request,reply,e);}
 });
 app.post(base+'/batches/:batchId/aggregate-close',write,async(request,reply)=>{
  try{empty.parse(request.query);const p=z.object({batchId:uuid}).strict().parse(request.params);
   const input=z.object({requestId:uuid,expectedVersion:version,sourceEventId:uuid,reviewEventId:uuid,reconciliationEventId:uuid,confirmed:z.literal(true)}).strict().parse(request.body);
   const result=await service.recordClose(actor(request),p.batchId,input);
   return reply.code(result.replayed?200:201).send(result);
  }catch(e){return failure(request,reply,e);}
 });
 app.get(base+'/commands/:commandId',read,async(request,reply)=>{
  try{empty.parse(request.query);const p=z.object({commandId:uuid}).strict().parse(request.params);
    return await service.original(actor(request),p.commandId);
  }catch(e){return failure(request,reply,e);}
 });
 app.put(base+'/commands/:commandId',write,async(request,reply)=>{
  try{
   empty.parse(request.query);const p=z.object({commandId:uuid}).strict().parse(request.params);
   const result=await service.execute(actor(request),p.commandId,command.parse(request.body));
   return reply.code(result.replayed?200:201).send(result);
  }catch(e){return failure(request,reply,e);}
 });
 mounted.add(app);return 'registered' as const;
}
