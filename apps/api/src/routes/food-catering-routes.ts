import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {z} from 'zod';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext} from '../lib/tenant-auth.js';
import {approveFoodCatering,FoodCateringError,listFoodCatering,readFoodCatering,recordFoodCateringInquiry} from '../lib/industry/food-catering.js';
import {CateringDepositPlanError,cateringDepositPlanInput,readCateringDepositPlan,recordCateringDepositPlan,verifyFoodCateringDepositPlan} from '../lib/industry/food-catering-deposit-plan.js';
import {CateringCostError,cateringCostInput,readCateringCostPlan,recordCateringCostPlan,verifyFoodCateringCostPlan} from '../lib/industry/food-catering-cost-plan.js';
import {CateringCloseError,cateringCloseInput,readCateringPrepClose,recordCateringPrepClose,verifyFoodCateringPrepClose} from '../lib/industry/food-catering-prep-close.js';
import {cateringReadiness} from '../lib/industry/food-catering-readiness-shape.js';
import {CateringReadinessError,readCateringReadiness,recordCateringReadiness} from '../lib/industry/food-catering-readiness.js';
import {CateringHandoffError,listCateringPrepHandoffs,recordCateringPrepHandoff,prepHandoffInput,verifyFoodCateringPrepHandoff} from '../lib/industry/food-catering-prep-handoff.js';
import {cateringApproval,cateringId,cateringInquiry} from '../lib/industry/food-catering-shape.js';

const slug='food-truck-ops',root='/v1/modules/'+slug+'/register/catering';
const inquiry=z.object({id:cateringId}).strict();
const readiness=inquiry.extend({quoteId:cateringId});
const readinessAction=readiness.extend({lineNo:z.string().regex(/^(?:[1-9]|1[0-9]|20)$/).transform(Number),commandId:cateringId});
const depositPath=root+'/:id/quotes/:quoteId/deposit-plan';
const depositAction=readiness.extend({commandId:cateringId});
const costPath=root+'/:id/quotes/:quoteId/estimated-costs';
const prepPath=root+'/:id/quotes/:quoteId/prep-readiness';
const handoffPath=root+'/:id/quotes/:quoteId/prep-handoffs';
const prepClosePath=root+'/:id/quotes/:quoteId/prep-close';
const empty=z.object({}).strict();
const page=empty.extend({after:cateringId.optional()});
const failures={
  CATERING_UNAVAILABLE:[404,'This private catering inquiry is not available.'],
  CATERING_CONFLICT:[409,'This reference is already in use or the quote is already approved. Approved quotes cannot be changed.'],
  CATERING_TIMING:[409,'Use a future service time and a future prep deadline strictly before service.'],
  CATERING_TOTAL:[400,'The quote subtotal must be from 1 cent through $1,000,000.00.'],
} as const satisfies Record<FoodCateringError['code'],readonly [number,string]>;
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'CATERING_INVALID',error:'Check the inquiry reference, UTC times, quantities and integer-cent prices.'});
const prepFailures={
  CATERING_PREP_UNAVAILABLE:[404,'This approved catering brief or line is unavailable.'],
  CATERING_PREP_VERSION:[409,'Readiness changed. Load the current brief before updating.'],
  CATERING_PREP_REPLAY:[409,'This review reference already belongs to another action.'],
  CATERING_PREP_QUANTITY:[409,'The shortage cannot exceed the frozen approved quantity.'],
} as const satisfies Record<CateringReadinessError['code'],readonly [number,string]>;
function fail(request:FastifyRequest,reply:FastifyReply,error:unknown){
  if(error instanceof CateringDepositPlanError){
    const map={DEPOSIT_PLAN_NOT_FOUND:[404,'The exact approved quote is unavailable.'],DEPOSIT_PLAN_CHANGED:[409,'The quote or plan revision changed. Reload before reviewing.'],
      DEPOSIT_PLAN_CONFLICT:[409,'This reference already belongs to different evidence.'],DEPOSIT_PLAN_DUE:[409,'The UTC target must be in the future and before service.']} as const;
    const [status,message]=map[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof CateringCloseError){
    const info={PREP_CLOSE_BLOCKED:[409,'Every approved line needs current counted evidence and exact shortage acknowledgment.'],
      PREP_CLOSE_CHANGED:[409,'Readiness or receiving station evidence changed. Reload before reconciling.'],
      PREP_CLOSE_INDEPENDENT:[403,'A different supervisor must reconcile the counted handoffs.'],
      PREP_CLOSE_CONFLICT:[409,'A supervisor has already recorded a different reconciliation.']} as const;
    const [status,message]=info[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof CateringHandoffError){
    const info={HANDOFF_NOT_FOUND:[404,'The approved line or receiving station is unavailable.'],HANDOFF_CHANGED:[409,'The line quantities or readiness changed.'],
      HANDOFF_INDEPENDENT:[403,'A different manager must record this internal handoff.'],HANDOFF_CONFLICT:[409,'An immutable handoff already exists.']} as const;
    const [status,message]=info[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof CateringCostError){
    const details={COST_NOT_FOUND:[404,'This approved quote line is unavailable.'],COST_CHANGED:[409,'The plan, quantity, or source date changed. Reload the worksheet.'],
      COST_CONFLICT:[409,'This estimate command is already tied to different evidence.']} as const;
    const [status,message]=details[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof CateringReadinessError){
    const [status,message]=prepFailures[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof FoodCateringError){
    const [status,message]=failures[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  request.log.error('Private catering operation could not be confirmed');
  return reply.code(503).send({code:'CATERING_RETRY',error:'Could not confirm this operation. Retry with the same reference.'});
}
function scope(request:FastifyRequest){
  const {tenantContext,user,tenantModuleAccessLevel}=request as FastifyRequest & {
    tenantContext:TenantContext;tenantModuleAccessLevel:string;user:{id:string};
  };
  if(tenantContext.viaPlatformRole||!(tenantModuleAccessLevel==='manager'||(tenantModuleAccessLevel==='user'&&
    ['owner','admin'].includes(tenantContext.membershipRole??''))))return null;
  return {tenant:tenantContext.tenantId,actor:user.id};
}
const forbidden=(reply:FastifyReply)=>reply.code(403).send({code:'CATERING_MANAGER_REQUIRED',error:'Manager access is required for private catering.'});
export async function registerFoodCateringRoutes(app:FastifyInstance){
  let depositPlanEnabled=false;
  if(process.env.OPERATOROS_FOOD_CATERING_DEPOSIT_PLAN_ENABLED==='1'){
    try{await verifyFoodCateringDepositPlan();depositPlanEnabled=true;}
    catch{app.log.warn('Private catering deposit planning remains unavailable until schema verification');}
  }
  let costPlanEnabled=false;
  if(process.env.OPERATOROS_FOOD_CATERING_COST_PLAN_ENABLED==='1'){
    try{await verifyFoodCateringCostPlan();costPlanEnabled=true;}
    catch{app.log.warn('Private estimated catering costs unavailable until schema verification');}
  }
  let handoffEnabled=false;
  if(process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED==='1'){
    try{await verifyFoodCateringPrepHandoff();handoffEnabled=true;}
    catch{app.log.warn('Private catering internal handoff is unavailable until its schema is verified');}
  }
  let prepCloseEnabled=false;
  if(handoffEnabled&&process.env.OPERATOROS_FOOD_CATERING_PREP_CLOSE_ENABLED==='1'){
    try{await verifyFoodCateringPrepClose();prepCloseEnabled=true;}
    catch{app.log.warn('Private catering prep reconciliation unavailable until its schema is verified');}
  }
  const guard={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess],bodyLimit:16384};
  app.get(root,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const q=page.safeParse(request.query);if(!q.success)return invalid(reply);
    try{return await listFoodCatering(s,q.data.after);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/:id',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=inquiry.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{
      const record=await readFoodCatering(s,path.data.id);
      return {...record,...(costPlanEnabled&&record.quote?{costPlanAvailable:true}:{}),
        ...(depositPlanEnabled&&record.quote?{depositPlanAvailable:true}:{})};
    }catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/:id',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=inquiry.safeParse(request.params),body=cateringInquiry.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const out=await recordFoodCateringInquiry(s,path.data.id,body.data);return reply.code(out.created?201:200).send(out.value);}
    catch(e){return fail(request,reply,e);}
  });
  if(handoffEnabled)app.get(handoffPath,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=readiness.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await listCateringPrepHandoffs({...s,inquiry:p.data.id,quote:p.data.quoteId});}catch(e){return fail(request,reply,e);}
  });
  if(handoffEnabled)app.put(handoffPath+'/:lineNo/:commandId',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=readinessAction.safeParse(request.params),b=prepHandoffInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const v=await recordCateringPrepHandoff({...s,inquiry:p.data.id,quote:p.data.quoteId},p.data.lineNo,p.data.commandId,b.data);
      return reply.code(v.created?201:200).send(v.value);
    }catch(e){return fail(request,reply,e);}
  });
  if(prepCloseEnabled)app.get(prepClosePath,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=readiness.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readCateringPrepClose({...s,inquiry:p.data.id,quote:p.data.quoteId});}
    catch(e){return fail(request,reply,e);}
  });
  if(prepCloseEnabled)app.put(prepClosePath+'/:commandId',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=depositAction.safeParse(request.params),b=cateringCloseInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{
      const v=await recordCateringPrepClose({...s,inquiry:p.data.id,quote:p.data.quoteId},p.data.commandId,b.data);
      return reply.code(v.created?201:200).send(v.value);
    }catch(e){return fail(request,reply,e);}
  });
  app.get(prepPath,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=readiness.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const {id,quoteId}=path.data;
    try{
      const report=await readCateringReadiness({...s,inquiry:id,quote:quoteId});
      return handoffEnabled?{...report,internalHandoffEnabled:true}:report;
    }catch(e){return fail(request,reply,e);}
  });
  app.put(prepPath+'/:lineNo/:commandId',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=readinessAction.safeParse(request.params),body=cateringReadiness.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const {id,quoteId,lineNo,commandId}=path.data;
    try{
      const out=await recordCateringReadiness({...s,inquiry:id,quote:quoteId},lineNo,commandId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
  if(costPlanEnabled)app.get(costPath,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=readiness.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readCateringCostPlan({...s,inquiry:p.data.id,quote:p.data.quoteId});}catch(e){return fail(request,reply,e);}
  });
  if(costPlanEnabled)app.put(costPath+'/:lineNo/:commandId',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=readinessAction.safeParse(request.params),b=cateringCostInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const v=await recordCateringCostPlan({...s,inquiry:p.data.id,quote:p.data.quoteId},p.data.lineNo,p.data.commandId,b.data);
      return reply.code(v.created?201:200).send(v.value);
    }catch(e){return fail(request,reply,e);}
  });
  if(depositPlanEnabled)app.get(depositPath,guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=readiness.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readCateringDepositPlan({...s,inquiry:p.data.id,quote:p.data.quoteId});}catch(e){return fail(request,reply,e);}
  });
  if(depositPlanEnabled)app.put(depositPath+'/:commandId',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const p=depositAction.safeParse(request.params),b=cateringDepositPlanInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const v=await recordCateringDepositPlan({...s,inquiry:p.data.id,quote:p.data.quoteId},p.data.commandId,b.data);
      return reply.code(v.created?201:200).send(v.value);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/:id/approval',guard,async(request,reply)=>{
    const s=scope(request);if(!s)return forbidden(reply);
    const path=inquiry.safeParse(request.params),body=cateringApproval.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{const out=await approveFoodCatering(s,path.data.id,body.data);return reply.code(out.created?201:200).send(out.value);}
    catch(e){return fail(request,reply,e);}
  });
}
