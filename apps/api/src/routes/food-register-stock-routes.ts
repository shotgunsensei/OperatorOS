import {readReceiptConfigurationCost} from '../lib/industry/food-stop-item-trace.js';
import type { FastifyInstance,FastifyReply,FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess,type TenantContext } from '../lib/tenant-auth.js';
import {draftFoodReorder,readFoodReorder,reviewFoodReorder,StockReorderError,readReorderDeliveries,receiveReorderDelivery,reorderDeliveryInput,readReorderDeliveryBatchDesk,receiveReorderDeliveryBatch,reorderDeliveryBatchInput,cancelReorderRemainder,reorderCancellationInput} from '../lib/industry/food-stock-reorder.js';
import {reorderDraft,reorderReview} from '../lib/industry/food-stock-reorder-shape.js';
import {prepPlanInput,readFoodPrepPlan,prepCostInput,readPrepCostSources} from '../lib/industry/food-prep-ingredient-plan.js';
import {cancelPrepRun,createPrepRun,listPrepRuns,nextUnfinishedPrepRun,prepRunCancellation,prepRunCreate,prepRunMeasurement,recordPrepRunMeasured} from '../lib/industry/food-prep-runs.js';
import {exceptionRecountInput,readExceptionRecount,readExceptionRecountReceipt,recordExceptionRecount,readExceptionFollowup,recordExceptionFollowup,exceptionFollowupInput} from '../lib/industry/food-stock-exception-recount.js';
import {stockCountBatchInput,recordStockCountBatch} from '../lib/industry/food-stock-count-batch.js';
import {stockWasteBatchInput,recordStockWasteBatch} from '../lib/industry/food-stock-waste-batch.js';
import {paidWasteInput,readPaidWaste,recordPaidWaste} from '../lib/industry/food-paid-waste.js';
import {listModifierRecipeCarryForward,loadModifierRecipe,modifierRecipeInput,modifierRecipeQuery,publishModifierRecipe} from '../lib/industry/food-modifier-recipes.js';
import {
  reviewStockThreshold,reviseStockThreshold,stockThresholdInput,createIngredient,ingredientInput,listIngredients,listStockMovements,readRegisterWasteReview,recordStockMovement,
  listRegisterRecipes,listRecipeCarryForward,listRegisterSaleUsage,publishRegisterRecipe,recipeInput,recipeKey,RegisterStockError,stockId,stockMovementInput,
  readReceiptCostEstimate,recordReceiptCostEvidence,registerCostEvidenceInput,recordReceiptCostBatch,receiptCostBatchInput,
} from '../lib/industry/food-register-stock.js';

const slug='food-truck-ops';
const root='/v1/modules/'+slug+'/register/stations/:stationId/stock';
const ingredientPath=root+'/ingredients';
const recipePath=root+'/menus/:menuId/recipes';
const station=z.object({stationId:stockId}).strict();
const ingredient=station.extend({ingredientId:stockId});
const movement=ingredient.extend({movementId:stockId});
const reorder=ingredient.extend({worksheetId:stockId});
const mark= reorder.extend({reviewId:stockId});
const reorderPath=ingredientPath+'/:ingredientId/reorder-worksheets';
const receiptCost=station.extend({drawerId:stockId,receiptId:stockId});
const componentCost=receiptCost.extend({ingredientId:stockId});
const costRoute=root+'/drawers/:drawerId/receipts/:receiptId/cost-evidence';
const paidWasteRoute=root+'/drawers/:drawerId/receipts/:receiptId/extra-waste';
const paidWasteCommand=receiptCost.extend({commandId:stockId});
const menu=station.extend({menuId:stockId});
const recipe=menu.extend({recipeId:stockId});
const page=z.object({after:stockId.optional()}).strict();
const saleUsagePage=page.extend({outcome:z.literal('exceptions').optional()}).strict();
const recountReceipt=station.extend({receiptId:stockId});
const recountCommand=recountReceipt.extend({commandId:stockId});
const recountRoute=root+'/sale-usage/:receiptId/recount';
const forRecipe=page.extend({itemId:recipeKey,variantId:recipeKey});
const empty=z.object({}).strict();

const failures={
  REGISTER_STOCK_NOT_FOUND:[404,'This stock, menu variant, or station reference is not available.'],
  REGISTER_STOCK_MANAGER_REQUIRED:[403,'Manager access is required to handle stock and recipes.'],
  REGISTER_INGREDIENT_CONFLICT:[409,'This ingredient name or reference is already in use.'],
  REGISTER_STOCK_CONFLICT:[409,'This movement reference already has different details.'],
  REGISTER_STOCK_CHANGED:[409,'Stock changed. Review the latest count before recording another movement.'],
  REGISTER_RECOUNT_UNAVAILABLE:[409,'The exact paid exception and complete ingredient mapping are required. Reopen the count from the current receipt.'],
  REGISTER_STOCK_INITIAL_COUNT_REQUIRED:[409,'Record a physical count before a delivery or waste entry.'],
  REGISTER_STOCK_TOO_LOW:[409,'Waste cannot exceed recorded stock. Do a physical count first if needed.'],
  REGISTER_PAID_WASTE_UNAVAILABLE:[409,'A fully deducted exact paid recipe is required for extra measured waste.'],
  REGISTER_PAID_WASTE_CONFLICT:[409,'This original receipt already has a saved extra-waste batch or the original reference changed. Reopen the saved evidence.'],
  REGISTER_COST_CONFLICT:[409,'Existing purchase evidence is immutable. Reload the saved source.'],
  REGISTER_COST_SOURCE_MISMATCH:[409,'Use the consumed ingredient unit and a purchase date no later than the paid date (UTC).'],
  REGISTER_STOCK_LIMIT:[409,'Stock quantity exceeds the allowed limit.'],
  REGISTER_RECIPE_MENU_CHANGED:[409,'The active menu changed. Reopen it before publishing a recipe.'],
  REGISTER_RECIPE_CONFLICT:[409,'This published recipe reference already has different details.'],
  REGISTER_RECIPE_CHANGED:[409,'A recipe revision changed. Review it before publishing another.'],
} as const satisfies Record<RegisterStockError['code'],readonly [number,string]>;
const reorderFailures={
  STOCK_REORDER_NOT_FOUND:[404,'This private ingredient worksheet is not available.'],
  STOCK_REORDER_CHANGED:[409,'The counted stock changed. Reload and draft a worksheet from the new balance.'],
  STOCK_REORDER_NOT_LOW:[409,'The ingredient must have a physical count and be at or below its configured threshold.'],
  STOCK_REORDER_CONFLICT:[409,'This review reference already belongs to another decision.'],
  STOCK_REORDER_INVALID_TARGET:[409,'Set a whole-unit target greater than the ingredient’s low-stock threshold.'],
} as const satisfies Record<StockReorderError['code'],readonly [number,string]>;
const fail=(request:FastifyRequest,reply:FastifyReply,error:unknown)=>{
  if(error instanceof StockReorderError){
    const [status,message]=reorderFailures[error.code];return reply.code(status).send({code:error.code,error:message});
  }
  if(error instanceof RegisterStockError){
    const [status,message]=failures[error.code];
    return reply.code(status).send({code:error.code,error:message});
  }
  request.log.error('Food Truck stock operation could not be confirmed');
  return reply.code(503).send({code:'REGISTER_STOCK_RETRY',error:'Could not confirm the stock operation. Retry the original reference.'});
};
const invalid=(reply:FastifyReply)=>reply.code(400).send({code:'REGISTER_INVALID_STOCK',error:'Check the stock references, quantities and reason.'});
function scope(request:FastifyRequest,stationId:string){
  const {user,tenantContext}=request as FastifyRequest & {user:{id:string};tenantContext:TenantContext};
  return {tenant:tenantContext.tenantId,actor:user.id,station:stationId};
}
const manager=async(request:FastifyRequest,reply:FastifyReply)=>{
  const r=request as FastifyRequest & {tenantContext:TenantContext;tenantModuleAccessLevel:string};
  if(r.tenantModuleAccessLevel==='manager'||(r.tenantModuleAccessLevel==='user'&&['admin','owner'].includes(r.tenantContext.role)))return;
  return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
};

export async function registerFoodRegisterStockRoutes(app:FastifyInstance) {
  const guard={onRequest:async(_request:FastifyRequest,reply:FastifyReply)=>{reply.header('Cache-Control','no-store');},
    preHandler:[requireTenantMember,requireTenantModuleAccess(slug),requireTenantModuleWriteAccess,manager],bodyLimit:8192};
  app.get(ingredientPath,guard,async(request,reply)=>{
    const path=station.safeParse(request.params),query=page.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{return await listIngredients(scope(request,path.data.stationId),query.data.after);}
    catch(error){return fail(request,reply,error);}
  });
  app.put(ingredientPath+'/:ingredientId',guard,async(request,reply)=>{
    const path=ingredient.safeParse(request.params),body=ingredientInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{
      const out=await createIngredient(scope(request,path.data.stationId),path.data.ingredientId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(error){return fail(request,reply,error);}
  });
  app.get(ingredientPath+'/:ingredientId/threshold',guard,async(request,reply)=>{
    const p=ingredient.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_NOT_FOUND'));
    try{return await reviewStockThreshold(scope(request,p.data.stationId),p.data.ingredientId);}catch(error){return fail(request,reply,error);}
  });
  app.put(ingredientPath+'/:ingredientId/threshold/:commandId',guard,async(request,reply)=>{
    const p=ingredient.extend({commandId:stockId}).safeParse(request.params),b=stockThresholdInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_NOT_FOUND'));
    try{const r=await reviseStockThreshold(scope(request,p.data.stationId),p.data.ingredientId,p.data.commandId,b.data);
      return reply.code(r.created?201:200).send(r.value);}catch(error){return fail(request,reply,error);}
  });
  const reorderScope=(request:FastifyRequest,stationId:string,ingredientId:string)=>{
    if((request as FastifyRequest & {tenantContext:TenantContext}).tenantContext.viaPlatformRole)return null;
    return {...scope(request,stationId),ingredient:ingredientId};
  };
  app.get(root+'/reorder-delivery-batches',guard,async(request,reply)=>{
    const p=station.safeParse(request.params),q=page.safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new StockReorderError('STOCK_REORDER_NOT_FOUND'));
    try{return await readReorderDeliveryBatchDesk(scope(request,p.data.stationId),q.data.after);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/reorder-delivery-batches/:commandId',guard,async(request,reply)=>{
    const p=station.extend({commandId:stockId}).safeParse(request.params),b=reorderDeliveryBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new StockReorderError('STOCK_REORDER_NOT_FOUND'));
    try{const out=await receiveReorderDeliveryBatch(scope(request,p.data.stationId),p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.get(reorderPath+'/:worksheetId/deliveries',guard,async(request,reply)=>{
    const p=reorder.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=reorderScope(request,p.data.stationId,p.data.ingredientId);if(!s)return fail(request,reply,new StockReorderError('STOCK_REORDER_NOT_FOUND'));
    try{return await readReorderDeliveries(s,p.data.worksheetId);}catch(e){return fail(request,reply,e);}
  });
  app.put(reorderPath+'/:worksheetId/deliveries/:movementId',guard,async(request,reply)=>{
    const p=reorder.extend({movementId:stockId}).safeParse(request.params),b=reorderDeliveryInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=reorderScope(request,p.data.stationId,p.data.ingredientId);if(!s)return fail(request,reply,new StockReorderError('STOCK_REORDER_NOT_FOUND'));
    try{const out=await receiveReorderDelivery(s,p.data.worksheetId,p.data.movementId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.put(reorderPath+'/:worksheetId/delivery-cancellations/:commandId',guard,async(request,reply)=>{
    const p=reorder.extend({commandId:stockId}).safeParse(request.params),b=reorderCancellationInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=reorderScope(request,p.data.stationId,p.data.ingredientId);if(!s)return fail(request,reply,new StockReorderError('STOCK_REORDER_NOT_FOUND'));
    try{const out=await cancelReorderRemainder(s,p.data.worksheetId,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.get(reorderPath,guard,async(request,reply)=>{
    const p=ingredient.safeParse(request.params);
    if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=reorderScope(request,p.data.stationId,p.data.ingredientId);
    if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await readFoodReorder(s);}catch(e){return fail(request,reply,e);}
  });
  app.put(reorderPath+'/:worksheetId',guard,async(request,reply)=>{
    const p=reorder.safeParse(request.params),data=reorderDraft.safeParse(request.body);
    if(!p.success||!data.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=reorderScope(request,p.data.stationId,p.data.ingredientId);
    if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{
      const out=await draftFoodReorder(s,p.data.worksheetId,data.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
  app.put(reorderPath+'/:worksheetId/reviews/:reviewId',guard,async(request,reply)=>{
    const p=mark.safeParse(request.params),data=reorderReview.safeParse(request.body);
    if(!p.success||!data.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=reorderScope(request,p.data.stationId,p.data.ingredientId);
    if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{
      const out=await reviewFoodReorder(s,p.data.worksheetId,p.data.reviewId,data.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(e){return fail(request,reply,e);}
  });
  app.get(ingredientPath+'/:ingredientId/movements',guard,async(request,reply)=>{
    const path=ingredient.safeParse(request.params),query=page.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{return await listStockMovements(scope(request,path.data.stationId),path.data.ingredientId,query.data.after);}
    catch(error){return fail(request,reply,error);}
  });
  app.put(ingredientPath+'/:ingredientId/movements/:movementId',guard,async(request,reply)=>{
    const path=movement.safeParse(request.params),body=stockMovementInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{
      const {stationId,ingredientId,movementId}=path.data;
      const out=await recordStockMovement(scope(request,stationId),ingredientId,movementId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(error){return fail(request,reply,error);}
  });
  app.put(root+'/waste-batches/:commandId',guard,async(request,reply)=>{
    const p=station.extend({commandId:stockId}).safeParse(request.params),b=stockWasteBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const out=await recordStockWasteBatch(scope(request,p.data.stationId),p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.put(root+'/count-batches/:commandId',guard,async(request,reply)=>{
    const p=station.extend({commandId:stockId}).safeParse(request.params),b=stockCountBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const out=await recordStockCountBatch(scope(request,p.data.stationId),p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.get(root+'/waste-review',guard,async(request,reply)=>{
    const path=station.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    try{return await readRegisterWasteReview(scope(request,path.data.stationId));}
    catch(error){return fail(request,reply,error);}
  });
  const isPlatform=(request:FastifyRequest)=>(request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole;
  app.get(paidWasteRoute,guard,async(request,reply)=>{
    const p=receiptCost.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    const {stationId,drawerId,receiptId}=p.data;
    try{return await readPaidWaste({...scope(request,stationId),drawer:drawerId,receipt:receiptId});}catch(error){return fail(request,reply,error);}
  });
  app.put(paidWasteRoute+'/:commandId',guard,async(request,reply)=>{
    const p=paidWasteCommand.safeParse(request.params),b=paidWasteInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    const {stationId,drawerId,receiptId,commandId}=p.data;
    try{const result=await recordPaidWaste({...scope(request,stationId),drawer:drawerId,receipt:receiptId},commandId,b.data);return reply.code(result.created?201:200).send(result.value);}
    catch(error){return fail(request,reply,error);}
  });
  app.get(costRoute,guard,async(request,reply)=>{
    const path=receiptCost.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const {stationId,drawerId,receiptId}=path.data;
    try{return await readReceiptCostEstimate({...scope(request,stationId),drawer:drawerId,receipt:receiptId});}
    catch(error){return fail(request,reply,error);}
  });
  app.get(costRoute+'/configurations',guard,async(request,reply)=>{
    const p=receiptCost.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    const {stationId,drawerId,receiptId}=p.data;try{return await readReceiptConfigurationCost({...scope(request,stationId),drawer:drawerId,receipt:receiptId});}catch(error){return fail(request,reply,error);}
  });
  app.put(costRoute+'-batches/:commandId',guard,async(request,reply)=>{
    const p=receiptCost.extend({commandId:stockId}).safeParse(request.params),b=receiptCostBatchInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const out=await recordReceiptCostBatch({...scope(request,p.data.stationId),drawer:p.data.drawerId,receipt:p.data.receiptId},p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}
  });
  app.put(costRoute+'/:ingredientId',guard,async(request,reply)=>{
    const path=componentCost.safeParse(request.params),body=registerCostEvidenceInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const {stationId,drawerId,receiptId,ingredientId}=path.data;
    try{
      const out=await recordReceiptCostEvidence({...scope(request,stationId),drawer:drawerId,receipt:receiptId},ingredientId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(error){return fail(request,reply,error);}
  });
  const recountScope=(request:FastifyRequest,stationId:string,receiptId:string)=>{
    if((request as FastifyRequest & {tenantContext:TenantContext}).tenantContext.viaPlatformRole)return null;
    return {...scope(request,stationId),receipt:receiptId};
  };
  app.get(recountRoute,guard,async(request,reply)=>{
    const path=recountReceipt.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=recountScope(request,path.data.stationId,path.data.receiptId);
    if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await readExceptionRecount(s);}catch(error){return fail(request,reply,error);}
  });
  app.get(recountRoute+'/followup',guard,async(request,reply)=>{const p=recountReceipt.safeParse(request.params),q=z.object({recountCommandId:stockId.optional()}).strict().safeParse(request.query);if(!p.success||!q.success)return invalid(reply);const s=recountScope(request,p.data.stationId,p.data.receiptId);if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));try{return await readExceptionFollowup(s,q.data.recountCommandId);}catch(e){return fail(request,reply,e);}});
  app.put(recountRoute+'/followup/:commandId',guard,async(request,reply)=>{const p=recountCommand.safeParse(request.params),b=exceptionFollowupInput.safeParse(request.body);if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);const s=recountScope(request,p.data.stationId,p.data.receiptId);if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));try{const out=await recordExceptionFollowup(s,p.data.commandId,b.data);return reply.code(out.created?201:200).send(out.value);}catch(e){return fail(request,reply,e);}});
  app.get(recountRoute+'/:commandId',guard,async(request,reply)=>{
    const path=recountCommand.safeParse(request.params);
    if(!path.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=recountScope(request,path.data.stationId,path.data.receiptId);
    if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await readExceptionRecountReceipt(s,path.data.commandId);}catch(error){return fail(request,reply,error);}
  });
  app.put(recountRoute+'/:commandId',guard,async(request,reply)=>{
    const path=recountCommand.safeParse(request.params),body=exceptionRecountInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    const s=recountScope(request,path.data.stationId,path.data.receiptId);
    if(!s)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const out=await recordExceptionRecount(s,path.data.commandId,body.data);return reply.code(out.created?201:200).send(out.value);}
    catch(error){return fail(request,reply,error);}
  });
  app.get(root+'/sale-usage',guard,async(request,reply)=>{
    const path=station.safeParse(request.params),query=saleUsagePage.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{return await listRegisterSaleUsage(scope(request,path.data.stationId),query.data.after,query.data.outcome);}
    catch(error){return fail(request,reply,error);}
  });
  const prepRuns=root+'/prep-runs';
  app.get(prepRuns,guard,async(request,reply)=>{
    const p=station.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await listPrepRuns(scope(request,p.data.stationId));}catch(error){return fail(request,reply,error);}
  });
  app.get(prepRuns+'/next-unfinished',guard,async(request,reply)=>{
    const p=station.safeParse(request.params);if(!p.success||!empty.safeParse(request.query).success)return invalid(reply);
    if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await nextUnfinishedPrepRun(scope(request,p.data.stationId));}catch(error){return fail(request,reply,error);}
  });
  app.put(prepRuns+'/:runId',{...guard,bodyLimit:65536},async(request,reply)=>{
    const p=station.extend({runId:stockId}).safeParse(request.params),body=prepRunCreate.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const v=await createPrepRun(scope(request,p.data.stationId),p.data.runId,body.data);return reply.code(v.created?201:200).send(v.value);}
    catch(error){return fail(request,reply,error);}
  });
  app.put(prepRuns+'/:runId/cancellation/:commandId',{...guard,bodyLimit:2048},async(request,reply)=>{
    const p=station.extend({runId:stockId,commandId:stockId}).safeParse(request.params),body=prepRunCancellation.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const v=await cancelPrepRun(scope(request,p.data.stationId),p.data.runId,p.data.commandId,body.data);return reply.code(v.created?201:200).send(v.value);}catch(error){return fail(request,reply,error);}
  });
  app.put(prepRuns+'/:runId/measurement/:commandId',{...guard,bodyLimit:65536},async(request,reply)=>{
    const p=station.extend({runId:stockId,commandId:stockId}).safeParse(request.params),body=prepRunMeasurement.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    if(isPlatform(request))return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const v=await recordPrepRunMeasured(scope(request,p.data.stationId),p.data.runId,p.data.commandId,body.data);return reply.code(v.created?201:200).send(v.value);}
    catch(error){return fail(request,reply,error);}
  });
  app.post(root+'/menus/:menuId/prep-plan',{...guard,bodyLimit:65536},async(request,reply)=>{
    const p=menu.safeParse(request.params),body=prepPlanInput.safeParse(request.body);
    if(!p.success||!body.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest & {tenantContext:TenantContext}).tenantContext.viaPlatformRole)
      return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await readFoodPrepPlan(scope(request,p.data.stationId),p.data.menuId,body.data);}
    catch(error){return fail(request,reply,error);}
  });
  app.post(root+'/menus/:menuId/prep-cost-sources',guard,async(request,reply)=>{
    const p=menu.safeParse(request.params),b=prepCostInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await readPrepCostSources(scope(request,p.data.stationId),p.data.menuId,b.data);}catch(e){return fail(request,reply,e);}
  });
  const modifierPath=root+'/menus/:menuId/modifier-recipes';
  app.get(modifierPath,guard,async(request,reply)=>{
    const p=menu.safeParse(request.params),q=modifierRecipeQuery.safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)
      return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await loadModifierRecipe(scope(request,p.data.stationId),p.data.menuId,q.data);}catch(error){return fail(request,reply,error);}
  });
  app.get(modifierPath+'/carry-forward',guard,async(request,reply)=>{
    const p=menu.safeParse(request.params),q=modifierRecipeQuery.safeParse(request.query);
    if(!p.success||!q.success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{return await listModifierRecipeCarryForward(scope(request,p.data.stationId),p.data.menuId,q.data);}catch(error){return fail(request,reply,error);}
  });
  app.put(modifierPath+'/:recipeId',guard,async(request,reply)=>{
    const p=recipe.safeParse(request.params),b=modifierRecipeInput.safeParse(request.body);
    if(!p.success||!b.success||!empty.safeParse(request.query).success)return invalid(reply);
    if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)
      return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));
    try{const value=await publishModifierRecipe(scope(request,p.data.stationId),p.data.menuId,p.data.recipeId,b.data);
      return reply.code(value.created?201:200).send(value.value);}catch(error){return fail(request,reply,error);}
  });
  app.get(recipePath+'/carry-forward',guard,async(request,reply)=>{const p=menu.safeParse(request.params),q=z.object({itemId:recipeKey,variantId:recipeKey}).strict().safeParse(request.query);if(!p.success||!q.success)return invalid(reply);if((request as FastifyRequest&{tenantContext:TenantContext}).tenantContext.viaPlatformRole)return fail(request,reply,new RegisterStockError('REGISTER_STOCK_MANAGER_REQUIRED'));try{return await listRecipeCarryForward(scope(request,p.data.stationId),p.data.menuId,q.data.itemId,q.data.variantId);}catch(e){return fail(request,reply,e);}});
  app.get(recipePath,guard,async(request,reply)=>{
    const path=menu.safeParse(request.params),query=forRecipe.safeParse(request.query);
    if(!path.success||!query.success)return invalid(reply);
    try{return await listRegisterRecipes(scope(request,path.data.stationId),path.data.menuId,
      query.data.itemId,query.data.variantId,query.data.after);}
    catch(error){return fail(request,reply,error);}
  });
  app.put(recipePath+'/:recipeId',guard,async(request,reply)=>{
    const path=recipe.safeParse(request.params),body=recipeInput.safeParse(request.body);
    if(!path.success||!body.success||!empty.safeParse(request.query).success)
      return reply.code(400).send({code:'REGISTER_INVALID_RECIPE',error:'Use whole ingredient quantities that divide evenly by the batch yield.'});
    try{
      const out=await publishRegisterRecipe(scope(request,path.data.stationId),path.data.menuId,path.data.recipeId,body.data);
      return reply.code(out.created?201:200).send(out.value);
    }catch(error){return fail(request,reply,error);}
  });
}
