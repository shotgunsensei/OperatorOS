import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {readShiftDiscrepancy,recordShiftDiscrepancy,ShiftDiscrepancyError} from '../lib/industry/food-shift-discrepancy.js';
import {discrepancyReview} from '../lib/industry/food-shift-discrepancy-basis.js';

const slug='food-truck-ops',path='/v1/modules/'+slug+'/register/stations/:stationId/history/:drawerId/discrepancy';
const id=z.string().uuid().transform(value=>value.toLowerCase());
const base=z.object({stationId:id,drawerId:id}).strict(),review=base.extend({commandId:id});
const empty=z.object({}).strict();
const errors={
  SHIFT_DISCREPANCY_NOT_FOUND:[404,'This sealed drawer close is not available.'],
  SHIFT_DISCREPANCY_BALANCED:[409,'This drawer was balanced. There is no discrepancy to review.'],
  SHIFT_DISCREPANCY_CHANGED:[409,'The selected close or review changed. Reload before adding an audit entry.'],
  SHIFT_DISCREPANCY_CONFLICT:[409,'This review reference is already associated with another decision.'],
} as const satisfies Record<ShiftDiscrepancyError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'SHIFT_DISCREPANCY_INVALID',error:'Check the sealed close, reason and internal reference.'});
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof ShiftDiscrepancyError){const [status,message]=errors[error.code];return reply.code(status).send({code:error.code,error:message});}
  request.log.error('Food Truck blind-close review could not be confirmed');
  return reply.code(503).send({code:'SHIFT_DISCREPANCY_RETRY',error:'Could not confirm the audit entry. Retry the original reference.'});
}
function scope(r:FastifyRequest,station:string,drawer:string){
  const {tenantContext,user,tenantModuleAccessLevel}=r as FastifyRequest & {
    tenantContext:TenantContext;user:{id:string};tenantModuleAccessLevel:string;
  };
  if(tenantContext.viaPlatformRole)return null;
  return {tenant:tenantContext.tenantId,actor:user.id,station,drawer,manager:tenantModuleAccessLevel==='manager'||
    (tenantModuleAccessLevel==='user'&&['admin','owner'].includes(tenantContext.membershipRole??''))};
}

export async function registerFoodShiftDiscrepancyRoutes(app:FastifyInstance){
  const read={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug)]};
  const write={...read,preHandler:[...read.preHandler,requireTenantModuleWriteAccess],bodyLimit:2048};
  app.get(path,read,async(request,reply)=>{
    const p=base.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s)return fail(request,reply,new ShiftDiscrepancyError('SHIFT_DISCREPANCY_NOT_FOUND'));
    try{return await readShiftDiscrepancy(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(path+'/:commandId',write,async(request,reply)=>{
    const p=review.safeParse(request.params),body=discrepancyReview.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.stationId,p.data.drawerId);
    if(!s?.manager)return reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required to document the discrepancy.'});
    try{
      const out=await recordShiftDiscrepancy(s,p.data.commandId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
}
