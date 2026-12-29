import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {isPropertyOwnershipEvidenceDeltaMounted} from '../lib/industry/property-ownership-evidence-delta-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyOwnershipService} from '../lib/industry/property-ownership.js';

const base='/v1/modules/'+slug+'/primary-owner-ledger';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const unitPath=z.object({unitId:uuid}).strict();
const transferPath=z.object({unitId:uuid,transferId:uuid}).strict();
const asOfQuery=z.object({asOf:dateOnly()}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const assignment=z.object({ownerAccountId:uuid,effectiveOn:dateOnly(),expectedPriorId:uuid.nullable(),sourceConfirmed:z.literal(true)}).strict();
const importRow=z.object({unitId:uuid,transferId:uuid,ownerAccountId:uuid,effectiveOn:dateOnly()}).strict();
const importPreview=z.object({rows:z.array(importRow).min(1).max(20)}).strict();
const importApply=z.object({rows:z.array(importRow.extend({expectedPriorId:uuid.nullable()}).strict()).min(1).max(20),
  sourceConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_OWNERSHIP_INVALID',error:'Check the designation fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_OWNERSHIP_CONFLICT',error:'The ownership timeline changed or the date is not later than the last entry.'});
    return reply.code(404).send({code:'HOA_OWNERSHIP_NOT_FOUND',error:'Unit or account not found.'});
  }
  request.log.error('HOA ownership operation failed');
  return reply.code(503).send({code:'HOA_OWNERSHIP_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyOwnershipRoutes(app:FastifyInstance,service=propertyOwnershipService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:8192,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base+'/routing-options',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.options(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  // Preview changes nothing. Both endpoints keep the same current-manager,
  // module write and portal-fence checks as the ordinary ledger transfer.
  app.post(base+'/imports/preview',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {rows}=importPreview.parse(request.body);
      return await service.previewImport(actor(request),rows);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/imports',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {rows}=importApply.parse(request.body);
      const result=await service.recordImport(actor(request),rows);
      return reply.code(result.created?201:200).send({events:result.events});
    }catch(error){return sendError(reply,request,error);}
  });
  const occupancyInput=z.object({accountId:uuid,kind:z.enum(['start','end']),effectiveOn:dateOnly(),priorId:uuid.nullable(),sourceConfirmed:z.literal(true)}).strict();
  const occupancyPath=unitPath.extend({eventId:uuid});
  const occupancyCohortInput=z.object({entries:z.array(occupancyInput.omit({sourceConfirmed:true}).extend({id:uuid}).strict()).min(2).max(20),sourceConfirmed:z.literal(true)}).strict();
  const occupancyCohortPath=unitPath.extend({requestId:uuid});
  const movePin=z.object({destinationUnitId:uuid,accountId:uuid,effectiveOn:dateOnly()}).strict();
  const moveCommand=movePin.extend({sourcePriorId:uuid,destinationPriorId:uuid.nullable(),endId:uuid,startId:uuid,sourceDigest:z.string().regex(/^[a-f0-9]{64}$/),sourceConfirmed:z.literal(true)}).strict();
  const householdPin=z.object({destinationUnitId:uuid,effectiveOn:dateOnly(),accountIds:z.array(uuid).min(2).max(8)}).strict();
  const householdCommand=z.object({destinationUnitId:uuid,effectiveOn:dateOnly(),
    entries:z.array(moveCommand.omit({destinationUnitId:true,effectiveOn:true,sourceConfirmed:true})).min(2).max(8),sourceConfirmed:z.literal(true)}).strict();
  const chronologicalHistory=z.object({accountId:uuid,expectedPriorId:uuid.nullable(),events:z.array(z.object({id:uuid,kind:z.enum(['start','end']),effectiveOn:dateOnly()}).strict()).min(2).max(20)}).strict();
  const chronologicalCommand=chronologicalHistory.extend({previewDigest:z.string().regex(/^[a-f0-9]{64}$/),sourceConfirmed:z.literal(true)}).strict();
  app.post(base+'/:unitId/occupancy/history-import/preview',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);return await service.previewOccupancyHistory(actor(request),unitPath.parse(request.params).unitId,chronologicalHistory.parse(request.body));}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:unitId/occupancy/history-import/:requestId',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{previewDigest,sourceConfirmed,...input}=chronologicalCommand.parse(request.body);const {created,...result}=await service.recordOccupancyHistory(actor(request),unitId,requestId,input,previewDigest);return reply.code(created?201:200).send(result);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:unitId/occupancy/history-import/:requestId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{previewDigest,sourceConfirmed,...input}=chronologicalCommand.parse(request.body);const {created,...result}=await service.recordOccupancyHistory(actor(request),unitId,requestId,input,previewDigest,true);return result;}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:unitId/occupancy/household-move-preview',{...read,bodyLimit:8192},async(request,reply)=>{try{empty.parse(request.query);return await service.previewHouseholdMove(actor(request),unitPath.parse(request.params).unitId,householdPin.parse(request.body));}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:unitId/occupancy/household-moves/:requestId',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{sourceConfirmed,...input}=householdCommand.parse(request.body);const {created,...r}=await service.recordHouseholdMove(actor(request),unitId,requestId,input);return reply.code(created?201:200).send(r);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:unitId/occupancy/household-moves/:requestId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{sourceConfirmed,...input}=householdCommand.parse(request.body);const {created:_created,...r}=await service.recordHouseholdMove(actor(request),unitId,requestId,input,true);return r;}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:unitId/occupancy/move-preview',{...read,bodyLimit:4096},async(request,reply)=>{try{empty.parse(request.query);return await service.previewOccupancyMove(actor(request),unitPath.parse(request.params).unitId,movePin.parse(request.body));}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:unitId/occupancy/moves/:requestId',write,async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{sourceConfirmed,...input}=moveCommand.parse(request.body);const {created,...r}=await service.recordOccupancyMove(actor(request),unitId,requestId,input);return reply.code(created?201:200).send(r);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:unitId/occupancy/moves/:requestId/recover',{...read,bodyLimit:4096},async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{sourceConfirmed,...input}=moveCommand.parse(request.body);const {created:_created,...r}=await service.recordOccupancyMove(actor(request),unitId,requestId,input,true);return r;}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:unitId/occupancy/cohorts/:requestId',{...write,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{entries}=occupancyCohortInput.parse(request.body);const {created,...r}=await service.recordOccupancyCohort(actor(request),unitId,requestId,entries);return reply.code(created?201:200).send(r);}catch(error){return sendError(reply,request,error);}});
  app.post(base+'/:unitId/occupancy/cohorts/:requestId/recover',{...read,bodyLimit:16384},async(request,reply)=>{try{empty.parse(request.query);const {unitId,requestId}=occupancyCohortPath.parse(request.params),{entries}=occupancyCohortInput.parse(request.body);const {created:_created,...r}=await service.recordOccupancyCohort(actor(request),unitId,requestId,entries,true);return r;}catch(error){return sendError(reply,request,error);}});
  app.get(base+'/:unitId/occupancy',read,async(request,reply)=>{try{const {unitId}=unitPath.parse(request.params),{asOf}=asOfQuery.parse(request.query);return await service.occupancyTimeline(actor(request),unitId,asOf);}catch(error){return sendError(reply,request,error);}});
  app.put(base+'/:unitId/occupancy/:eventId',write,async(request,reply)=>{try{empty.parse(request.query);const {unitId,eventId}=occupancyPath.parse(request.params);const {sourceConfirmed,...input}=occupancyInput.parse(request.body);const result=await service.recordOccupancy(actor(request),unitId,eventId,input);return reply.code(result.created?201:200).send({unitId,event:result.event});}catch(error){return sendError(reply,request,error);}});
  app.get(base+'/:unitId/occupancy/:eventId',read,async(request,reply)=>{try{empty.parse(request.query);const {unitId,eventId}=occupancyPath.parse(request.params);return await service.occupancyReceipt(actor(request),unitId,eventId);}catch(error){return sendError(reply,request,error);}});
  app.get(base+'/:unitId',read,async(request,reply)=>{
    try{
      const {unitId}=unitPath.parse(request.params),{asOf}=asOfQuery.parse(request.query);
      const result=await service.timeline(actor(request),unitId,asOf);
      return isPropertyOwnershipEvidenceDeltaMounted(app)?{...result,ownershipEvidenceDeltaAvailable:true as const}:result;
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:unitId/transfers/:transferId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {unitId,transferId}=transferPath.parse(request.params);
      const a=assignment.parse(request.body);
      const result=await service.record(actor(request),unitId,transferId,a.ownerAccountId,a.effectiveOn,a.expectedPriorId);
      return reply.code(result.created?201:200).send(result.event);
    }catch(error){return sendError(reply,request,error);}
  });
}
