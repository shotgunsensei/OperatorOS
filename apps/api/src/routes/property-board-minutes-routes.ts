import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {isPropertyBoardCloseBundleMounted} from '../lib/industry/property-board-close-bundle-capability.js';
import {databasePool} from '../db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {propertyModuleSlug as slug} from '../lib/industry/property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from '../lib/industry/property-cases.js';
import {propertyBoardMinutesService} from '../lib/industry/property-board-minutes.js';

const base='/v1/modules/'+slug+'/board-minutes';
const uuid=z.string().uuid().transform(id=>id.toLowerCase());
const meetingPath=z.object({meetingId:uuid}).strict();
const draftPath=z.object({meetingId:uuid,draftId:uuid}).strict();
const versionPath=z.object({meetingId:uuid,revision:z.coerce.number().int().min(1).max(10000)}).strict();
const empty=z.object({}).strict();
function dateOnly(){
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
    const parsed=new Date(value+'T00:00:00Z');
    return Number.isFinite(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value
      && value>='2000-01-01'&&value<='2099-12-31';
  });
}
const action=z.object({ownerId:uuid,description:z.string().trim().min(5).max(300),dueOn:dateOnly()}).strict();
const agendaItem=z.object({id:uuid,topic:z.string().trim().min(4).max(150),minutes:z.string().trim().min(4).max(600).nullable(),
  decision:z.enum(['none','recorded','deferred']),action:action.nullable()}).strict();
const draft=z.object({meetingOn:dateOnly(),title:z.string().trim().min(4).max(120),
  expectedRevision:z.number().int().min(1).max(9999).nullable(),correctionReason:z.string().trim().min(8).max(300).nullable(),
  items:z.array(agendaItem).min(1).max(20)}).strict().refine(input=>new Set(input.items.map(item=>item.id)).size===input.items.length);
const sign=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),historicalRecordConfirmed:z.literal(true)}).strict();
function actor(request:FastifyRequest):PropertyActor{
  const auth=request as FastifyRequest & {tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;hoaPortalOnly?:boolean};
  const manager=!auth.hoaPortalOnly&&(auth.tenantModuleAccessLevel==='manager'||(auth.tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(auth.tenantContext.membershipRole??'')));
  return {tenantId:auth.tenantContext.tenantId,userId:auth.user.id,manager};
}
function sendError(reply:FastifyReply,request:FastifyRequest,error:unknown){
  if(error instanceof z.ZodError)return reply.code(400).send({code:'HOA_BOARD_INVALID',error:'Check the meeting fields.'});
  if(error instanceof PropertyCaseError){
    if(error.code==='HOA_MANAGER_REQUIRED')return reply.code(403).send({code:error.code,error:'Manager access is required.'});
    if(error.code==='HOA_CASE_CONFLICT')return reply.code(409).send({code:'HOA_BOARD_CONFLICT',error:'The draft changed, is incomplete, or needs an eligible independent review.'});
    return reply.code(404).send({code:'HOA_BOARD_NOT_FOUND',error:'Meeting or draft not found.'});
  }
  request.log.error('HOA board minutes operation failed');
  return reply.code(503).send({code:'HOA_BOARD_RETRY',error:'Could not confirm the operation.'});
}

/** Separate opt-in registrar. Mount only after schema verification and portal fences. */
export function registerPropertyBoardMinutesRoutes(app:FastifyInstance,service=propertyBoardMinutesService(databasePool)){
  const read={
    onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug,'hoa-private-portal')],
  };
  const write={...read,bodyLimit:49152,preHandler:[...read.preHandler,requireTenantModuleWriteAccess]};
  app.get(base,read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.list(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/action-owners',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.options(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/maintenance-agenda-sources',read,async(request,reply)=>{
    try{empty.parse(request.query);return await service.maintenanceAgenda(actor(request));}
    catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/maintenance-agenda-preview',read,async(request,reply)=>{
    try{empty.parse(request.query);const p=z.object({works:z.array(z.object({workId:uuid,workVersion:z.number().int().positive(),unitId:uuid,unitVersion:z.number().int().positive()}).strict()).min(1).max(20)}).strict().parse(request.body);
      return await service.maintenanceAgenda(actor(request),p.works);}
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:meetingId',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const status=await service.read(actor(request),meetingPath.parse(request.params).meetingId);
      return isPropertyBoardCloseBundleMounted(app)&&status.current.signedAt?
        {...status,current:{...status.current,boardCloseBundleAvailable:true as const}}:status;
    }
    catch(error){return sendError(reply,request,error);}
  });
  app.get(base+'/:meetingId/revisions/:revision',read,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {meetingId,revision}=versionPath.parse(request.params);
      const version=await service.readVersion(actor(request),meetingId,revision);
      return isPropertyBoardCloseBundleMounted(app)&&version.signedAt?{...version,boardCloseBundleAvailable:true as const}:version;
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:meetingId/drafts/:draftId',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {meetingId,draftId}=draftPath.parse(request.params);
      const result=await service.save(actor(request),meetingId,draftId,draft.parse(request.body));
      return reply.code(result.created?201:200).send(result.revision);
    }catch(error){return sendError(reply,request,error);}
  });
  app.put(base+'/:meetingId/revisions/:revision/sign',write,async(request,reply)=>{
    try{
      empty.parse(request.query);
      const {meetingId,revision}=versionPath.parse(request.params);
      return await service.sign(actor(request),meetingId,revision,sign.parse(request.body).digest);
    }catch(error){return sendError(reply,request,error);}
  });
}
