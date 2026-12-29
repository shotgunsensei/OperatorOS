import type { FastifyInstance,FastifyRequest,FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext } from '../lib/tenant-auth.js';
import { approveRegisterDiscount,listDiscountCandidates,listStationDiscountRequests,readRegisterDiscount,registerDiscountInput,createRegisterDiscountRequest,readRegisterDiscountRequest,declineRegisterDiscountRequest,registerDiscountRequestInput,registerDiscountDeclineInput,RegisterDiscountError } from '../lib/industry/food-register-discounts.js';

import {readVoidRequest,createVoidRequest,listVoidRequests,decideVoidRequest,voidRequestInput,voidDecisionInput,VoidRequestError} from '../lib/industry/food-void-request.js';

const slug='food-truck-ops',root='/v1/modules/'+slug+'/register/drawers/:drawerId';
const id=z.string().uuid().transform(value=>value.toLowerCase());
const drawer=z.object({drawerId:id}).strict(), order=drawer.extend({orderId:id}), approval=order.extend({operationId:id});
const empty=z.object({}).strict(), page=empty.extend({after:id.optional()});
const failures={
  REGISTER_DISCOUNT_NOT_FOUND:[404,'This drawer or ticket is not available.'],
  REGISTER_DISCOUNT_CONFLICT:[409,'This approval reference already has different details.'],
  REGISTER_DISCOUNT_TENDER_PRESENT:[409,'A discount cannot be added after taking any payment.'],
  REGISTER_DISCOUNT_OFFLINE_PENDING:[409,'Reconcile the drawer’s offline cash before applying a discount.'],
  REGISTER_DISCOUNT_DRAWER_CLOSED:[409,'The drawer is closed.'],
  REGISTER_DISCOUNT_VOIDED:[409,'The ticket was voided.'],
  REGISTER_DISCOUNT_ALREADY_APPROVED:[409,'This ticket already has an approved discount. To correct it before payment, void the ticket and start a new one.'],
  REGISTER_DISCOUNT_PRICE_CHANGED:[409,'The ticket changed. Reload it before approving a discount.'],
  REGISTER_DISCOUNT_LIMIT:[409,'A discount can be at most half of the pre-tax subtotal and no more than $50.'],
  REGISTER_COMP_LINE_INVALID:[409,'Comp one eligible single item of no more than $50; another item must remain payable.'],
  REGISTER_DISCOUNT_QUOTE_INVALID:[409,'This ticket has no eligible frozen price.'],
  REGISTER_DISCOUNT_REQUEST_CHANGED:[409,'The cashier request is no longer an exact reviewable request. Reload the ticket.'],
  REGISTER_DISCOUNT_REQUEST_PENDING:[409,'This ticket has a pending cashier request. Review or decline it before authorizing another discount.'],
} as const satisfies Record<RegisterDiscountError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'REGISTER_INVALID_DISCOUNT',error:'Check the discount amount or comp item, reason and ticket version.'});
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof VoidRequestError){
    const status=error.code==='VOID_REQUEST_NOT_FOUND'?404:error.code==='VOID_REQUEST_INDEPENDENT'?403:409;
    return reply.code(status).send({code:error.code,error:'The exact unpaid void request is unavailable or changed. Refresh before proceeding.'});
  }
  if(error instanceof RegisterDiscountError){
    const [status,message]=failures[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  request.log.error('Food Truck manager discount approval could not be confirmed');
  return reply.code(503).send({code:'REGISTER_DISCOUNT_RETRY',error:'Could not confirm this approval. Retry the original reference.'});
}
function scope(request:FastifyRequest,drawerId:string){
  const {tenantContext,tenantModuleAccessLevel,user}=request as FastifyRequest &
    {tenantContext:TenantContext;tenantModuleAccessLevel:string;user:{id:string}};
  if(tenantContext.viaPlatformRole||!(tenantModuleAccessLevel==='manager'||
    (tenantModuleAccessLevel==='user'&&['admin','owner'].includes(tenantContext.membershipRole??''))))return null;
  return {tenant:tenantContext.tenantId,actor:user.id,drawer:drawerId};
}
const forbidden=(reply:FastifyReply)=>reply.code(403).send({code:'REGISTER_MANAGER_REQUIRED',error:'Manager access is required for register discounts.'});

export async function registerFoodRegisterDiscountRoutes(app:FastifyInstance){
  const guards={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:2048};
  const cashierScope=(request:FastifyRequest,drawerId:string)=>{
    const {tenantContext,user}=request as FastifyRequest&{tenantContext:TenantContext;user:{id:string}};
    return tenantContext.viaPlatformRole?null:{tenant:tenantContext.tenantId,actor:user.id,drawer:drawerId};
  };
  app.get('/v1/modules/'+slug+'/register/stations/:stationId/discount-requests',guards,async(request,reply)=>{
    const path=z.object({stationId:id}).strict().safeParse(request.params);if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,path.data.stationId);if(!s)return forbidden(reply);
    try{return await listStationDiscountRequests({tenant:s.tenant,actor:s.actor,station:path.data.stationId});}catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/orders/:orderId/void-request',guards,async(request,reply)=>{
    const p=order.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=cashierScope(request,p.data.drawerId);if(!s)return forbidden(reply);
    try{return await readVoidRequest({...s,manager:false},p.data.orderId);}catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/orders/:orderId/void-request/:operationId',guards,async(request,reply)=>{
    const p=approval.safeParse(request.params),b=voidRequestInput.safeParse(request.body);if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=cashierScope(request,p.data.drawerId);if(!s)return forbidden(reply);
    try{const out=await createVoidRequest({...s,manager:false},p.data.orderId,p.data.operationId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/void-requests',guards,async(request,reply)=>{
    const p=drawer.safeParse(request.params),q=page.safeParse(request.query);if(!p.success||!q.success)return invalid(reply);
    const s=scope(request,p.data.drawerId);if(!s)return forbidden(reply);
    try{return await listVoidRequests({...s,manager:true},q.data.after);}catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/void-requests/:operationId',guards,async(request,reply)=>{
    const p=drawer.extend({operationId:id}).safeParse(request.params),b=voidDecisionInput.safeParse(request.body);if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.drawerId);if(!s)return forbidden(reply);
    try{const out=await decideVoidRequest({...s,manager:true},p.data.operationId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/orders/:orderId/discount-request',guards,async(request,reply)=>{
    const p=order.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=cashierScope(request,p.data.drawerId);if(!s)return forbidden(reply);
    try{return await readRegisterDiscountRequest(s,p.data.orderId);}catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/orders/:orderId/discount-request/:operationId',guards,async(request,reply)=>{
    const p=approval.safeParse(request.params),b=registerDiscountRequestInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=cashierScope(request,p.data.drawerId);if(!s)return forbidden(reply);
    try{const out=await createRegisterDiscountRequest(s,p.data.orderId,p.data.operationId,b.data);return reply.code(out.created?201:200).send(out.value);}
    catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/orders/:orderId/discount-request/:operationId/decline',guards,async(request,reply)=>{
    const p=approval.safeParse(request.params),b=registerDiscountDeclineInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,p.data.drawerId);if(!s)return forbidden(reply);
    try{return await declineRegisterDiscountRequest(s,p.data.orderId,p.data.operationId,b.data);}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/discount-candidates',guards,async(request,reply)=>{
    const path=drawer.safeParse(request.params),query=page.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    const s=scope(request,path.data.drawerId);if(!s)return forbidden(reply);
    try{return await listDiscountCandidates(s,query.data.after);}catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/orders/:orderId/discount',guards,async(request,reply)=>{
    const path=order.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,path.data.drawerId);if(!s)return forbidden(reply);
    try{return await readRegisterDiscount(s,path.data.orderId);}catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/orders/:orderId/discount/:operationId',guards,async(request,reply)=>{
    const path=approval.safeParse(request.params),body=registerDiscountInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=scope(request,path.data.drawerId);if(!s)return forbidden(reply);
    try{
      const out=await approveRegisterDiscount(s,path.data.orderId,path.data.operationId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(error){return fail(request,reply,error);}
  });
}
