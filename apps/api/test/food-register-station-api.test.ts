import assert from 'node:assert/strict';
import { createHash,generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import test from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db.js';
import { tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { ensureFoodRegisterVoids } from '../src/lib/industry/food-register-void-db-init.js';
import { ensureFoodRegisterTables } from '../src/lib/industry/food-register-db-init.js';
import { ensureFoodRegisterStations, verifyFoodRegisterStations } from '../src/lib/industry/food-register-station-db-init.js';
import { ensureFoodRegisterMenus } from '../src/lib/industry/food-register-menu-db-init.js';
import { ensureFoodRegisterOrders } from '../src/lib/industry/food-register-order-db-init.js';
import { ensureFoodRegisterAvailability, verifyFoodRegisterAvailability,ensureFoodRegisterPhysicalCount,verifyFoodRegisterPhysicalCount } from '../src/lib/industry/food-register-availability.js';
import { ensureFoodRegisterKitchenActions, verifyFoodRegisterKitchenActions } from '../src/lib/industry/food-register-kitchen-actions.js';
import { ensureFoodRegisterKitchenStaff, verifyFoodRegisterKitchenStaff } from '../src/lib/industry/food-register-kitchen-access.js';
import { ensureFoodRegisterKitchenTickets, verifyFoodRegisterKitchenTickets } from '../src/lib/industry/food-register-kitchen-db-init.js';
import { ensureFoodRegisterMovements } from '../src/lib/industry/food-register-movement-db-init.js';
import { ensureFoodRegisterCloses } from '../src/lib/industry/food-register-close-db-init.js';
import { deleteFoodRegisterTenantData } from '../src/lib/industry/food-register-lifecycle.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type User = Awaited<ReturnType<typeof createTestUser>>;

test('station cash keeps accepted tickets intact across sold-out, restock and close', async () => {
  await ensureSchemaReady();
  await ensureFoodRegisterTables();
  await ensureFoodRegisterVoids();
  const {ensureFoodVoidReview,verifyFoodVoidReview}=await import('../src/lib/industry/food-void-review.js');
  await ensureFoodVoidReview();await ensureFoodVoidReview();await verifyFoodVoidReview();
  await ensureFoodRegisterStations();
  await verifyFoodRegisterStations();
  await ensureFoodRegisterMenus();
  await ensureFoodRegisterOrders();
  await ensureFoodRegisterCloses();
  const {ensureFoodShiftDiscrepancy,verifyFoodShiftDiscrepancy}=await import('../src/lib/industry/food-shift-discrepancy-schema.js');
  await ensureFoodShiftDiscrepancy();await ensureFoodShiftDiscrepancy();await verifyFoodShiftDiscrepancy();
  const { ensureFoodRegisterCashRefunds, verifyFoodRegisterCashRefunds } = await import('../src/lib/industry/food-register-refunds-db-init.js');
  await ensureFoodRegisterCashRefunds();
  await ensureFoodRegisterCashRefunds();
  await verifyFoodRegisterCashRefunds();
  const {ensureFoodCashRefundSplit,verifyFoodCashRefundSplit}=await import('../src/lib/industry/food-cash-refund-split.js');
  await ensureFoodCashRefundSplit();await ensureFoodCashRefundSplit();await verifyFoodCashRefundSplit();
  const {ensureFoodRegisterStock,verifyFoodRegisterStock}=await import('../src/lib/industry/food-register-stock-schema.js');
  await ensureFoodRegisterStock();
  await ensureFoodRegisterStock();
  await verifyFoodRegisterStock();
  const {ensureFoodStockReorder,verifyFoodStockReorder}=await import('../src/lib/industry/food-stock-reorder-schema.js');
  await ensureFoodStockReorder();await ensureFoodStockReorder();await verifyFoodStockReorder();
  const {ensureFoodRecipeYield,verifyFoodRecipeYield}=await import('../src/lib/industry/food-recipe-yield-schema.js');
  await ensureFoodRecipeYield();
  await ensureFoodRecipeYield();
  await verifyFoodRecipeYield();
  const {ensureFoodRegisterSaleUsage,verifyFoodRegisterSaleUsage}=await import('../src/lib/industry/food-register-sale-usage-schema.js');
  await ensureFoodRegisterSaleUsage();
  await ensureFoodRegisterSaleUsage();
  await verifyFoodRegisterSaleUsage();
  const {ensureFoodPickupCapacity,verifyFoodPickupCapacity}=await import('../src/lib/industry/food-pickup-capacity-schema.js');
  await ensureFoodPickupCapacity();
  await ensureFoodPickupCapacity();
  await verifyFoodPickupCapacity();
  const {ensureFoodPickupMenu,verifyFoodPickupMenu}=await import('../src/lib/industry/food-pickup-menu-schema.js');
  await ensureFoodPickupMenu();
  await ensureFoodPickupMenu();
  await verifyFoodPickupMenu();
  const {ensureFoodPickupAllocation,verifyFoodPickupAllocation}=await import('../src/lib/industry/food-pickup-allocation-schema.js');
  await ensureFoodPickupAllocation();await ensureFoodPickupAllocation();await verifyFoodPickupAllocation();
  const {ensureFoodStopStockCap,verifyFoodStopStockCap}=await import('../src/lib/industry/food-stop-stock-cap.js');
  await ensureFoodStopStockCap();await ensureFoodStopStockCap();await verifyFoodStopStockCap();
  const {ensureFoodRegisterCostEvidence,verifyFoodRegisterCostEvidence}=await import('../src/lib/industry/food-register-cost-evidence-schema.js');
  await ensureFoodRegisterCostEvidence();
  await ensureFoodRegisterCostEvidence();
  await verifyFoodRegisterCostEvidence();
  const {ensureFoodCatering,verifyFoodCatering}=await import('../src/lib/industry/food-catering-schema.js');
  await ensureFoodCatering();
  await ensureFoodCatering();
  await verifyFoodCatering();
  const {ensureFoodCateringReadiness,verifyFoodCateringReadiness}=await import('../src/lib/industry/food-catering-readiness-schema.js');
  await ensureFoodCateringReadiness();
  await ensureFoodCateringReadiness();
  await verifyFoodCateringReadiness();
  const {ensureFoodCateringDepositPlan,verifyFoodCateringDepositPlan}=await import('../src/lib/industry/food-catering-deposit-plan.js');
  await ensureFoodCateringDepositPlan();await ensureFoodCateringDepositPlan();await verifyFoodCateringDepositPlan();
  const {ensureFoodCateringCostPlan,verifyFoodCateringCostPlan}=await import('../src/lib/industry/food-catering-cost-plan.js');
  await ensureFoodCateringCostPlan();await ensureFoodCateringCostPlan();await verifyFoodCateringCostPlan();
  const {ensureFoodCateringPrepHandoff,verifyFoodCateringPrepHandoff}=await import('../src/lib/industry/food-catering-prep-handoff.js');
  await ensureFoodCateringPrepHandoff();await ensureFoodCateringPrepHandoff();await verifyFoodCateringPrepHandoff();
  const {ensureFoodRegisterStopLedger,verifyFoodRegisterStopLedger}=await import('../src/lib/industry/food-register-stop-ledger-schema.js');
  await ensureFoodRegisterStopLedger();
  await ensureFoodRegisterStopLedger();
  await verifyFoodRegisterStopLedger();
  const {ensureFoodRegisterDiscounts,verifyFoodRegisterDiscounts}=await import('../src/lib/industry/food-register-discount-schema.js');
  await ensureFoodRegisterDiscounts();
  await ensureFoodRegisterDiscounts();
  await verifyFoodRegisterDiscounts();
  const {ensureFoodRegisterPickupDisplay,verifyFoodRegisterPickupDisplay}=
    await import('../src/lib/industry/food-register-pickup-schema.js');
  await ensureFoodRegisterPickupDisplay();
  await ensureFoodRegisterPickupDisplay();
  await verifyFoodRegisterPickupDisplay();
  await ensureFoodRegisterMovements();
  const {ensureFoodSafeDropReceipts,verifyFoodSafeDropReceipts}=await import('../src/lib/industry/food-safe-drop-receipt.js');
  await ensureFoodSafeDropReceipts();await ensureFoodSafeDropReceipts();await verifyFoodSafeDropReceipts();
  await ensureFoodRegisterKitchenTickets();
  await ensureFoodRegisterKitchenTickets();
  await verifyFoodRegisterKitchenTickets();
  await ensureFoodRegisterKitchenStaff();
  await verifyFoodRegisterKitchenStaff();
  await ensureFoodRegisterKitchenActions();
  await verifyFoodRegisterKitchenActions();
  const {ensureFoodKitchenExpedite,verifyFoodKitchenExpedite}=await import('../src/lib/industry/food-kitchen-expedite-schema.js');
  await ensureFoodKitchenExpedite();
  await ensureFoodKitchenExpedite();
  await verifyFoodKitchenExpedite();
  const {ensureFoodRegisterKitchenRecovery, verifyFoodRegisterKitchenRecovery} =
    await import('../src/lib/industry/food-register-kitchen-recovery-db-init.js');
  await ensureFoodRegisterKitchenRecovery();
  await ensureFoodRegisterKitchenRecovery();
  await verifyFoodRegisterKitchenRecovery();
  await ensureFoodRegisterAvailability();
  await verifyFoodRegisterAvailability();
  await ensureFoodRegisterPhysicalCount();
  await ensureFoodRegisterPhysicalCount();
  await verifyFoodRegisterPhysicalCount();
  const { ensureFoodRegisterOffline, verifyFoodRegisterOffline } = await import('../src/lib/industry/food-register-offline.js');
  await ensureFoodRegisterOffline();
  await verifyFoodRegisterOffline();
  const { ensureFoodRegisterOfflineCash, verifyFoodRegisterOfflineCash } = await import('../src/lib/industry/food-register-offline-cash.js');
  await ensureFoodRegisterOfflineCash();
  await verifyFoodRegisterOfflineCash();
  const { default: Fastify } = await import('fastify');
  const { default: cookie } = await import('@fastify/cookie');
  const { signToken } = await import('../src/lib/auth.js');
  const { registerModuleShellRoutes } = await import('../src/routes/module-shell-routes.js');
  const app = Fastify(), actors: User[] = [];
  const actor = async () => {
    const user = await createTestUser(); actors.push(user); return user;
  };
  let tenantId: string | undefined, neighborTenantId: string | undefined, moduleId: string | undefined;
  const slug = 'food-truck-ops', base = `/v1/modules/${slug}/register`;
  try {
    const manager = await actor(), cashier = await actor(), coworker = await actor(), outsider = await actor();
    const t = tenantId = manager.currentTenantId;
    neighborTenantId=outsider.currentTenantId;
    const m = moduleId = (await createTestModule(slug)).id;
    for (const u of [cashier, coworker]) {
      await db.insert(tenantUsers).values({ tenantId: t, userId: u.id, role: 'member' });
      await db.insert(tenantUserModuleAccess).values({ tenantId: t, userId: u.id, moduleId: m, accessLevel: 'user' });
    }
    await db.insert(tenantModules).values([t, outsider.currentTenantId].map(tenantId => ({
      tenantId, moduleId: m, status: 'enabled' as const, source: 'admin' as const, allowAllMembers: true,
    })));
    await app.register(cookie);
    // Test-only route registration captures a loopback pilot configuration.
    const unarmed=Fastify();
    try {
      const { registerFoodRegisterRoutes }=await import('../src/routes/food-register-routes.js');
      await registerFoodRegisterRoutes(unarmed);
      assert.equal(unarmed.hasRoute({method:'GET',url:base+'/catering/:id/quotes/:quoteId/prep-handoffs'}),false);
      assert.equal(unarmed.hasRoute({method:'GET',url:base+'/catering/:id/quotes/:quoteId/estimated-costs'}),false);
      assert.equal(unarmed.hasRoute({method:'PUT',url:base+'/drawers/:drawerId/offline/enrollment'}),false);
      assert.equal(unarmed.hasRoute({method:'GET',url:base+'/drawers/:drawerId/offline/setup'}),false);
      const {registerFoodRegisterStationRoutes}=await import('../src/routes/food-register-station-routes.js');
      await registerFoodRegisterStationRoutes(unarmed,{});
      assert.equal(unarmed.hasRoute({method:'GET',url:base+'/stations/:stationId/pickup-display/board'}),false);
      assert.equal(unarmed.hasRoute({method:'PUT',url:base+'/stations/:stationId/pickup-display/receipts/:receiptId'}),false);
      assert.equal(unarmed.hasRoute({method:'PUT',url:base+'/stations/:stationId/pickup-display/entries/:code'}),false);
      const malformed=Fastify();
      try{
        await registerFoodRegisterStationRoutes(malformed,{OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID:t+','+outsider.currentTenantId});
        assert.equal(malformed.hasRoute({method:'GET',url:base+'/stations/:stationId/pickup-display/board'}),false);
      }finally{await malformed.close();}
    } finally { await unarmed.close(); }
    process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID=t;
    process.env.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID=t;
    process.env.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID=t;
    process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED='1';
    process.env.OPERATOROS_FOOD_CATERING_COST_PLAN_ENABLED='1';
    process.env.OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED='1';
    process.env.OPERATOROS_FOOD_STOP_STOCK_CAP_ENABLED='1';
    process.env.OPERATOROS_FOOD_CATERING_DEPOSIT_PLAN_ENABLED='1';
    try { await registerModuleShellRoutes(app); }
    finally {
      delete process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID;
      delete process.env.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID;
      delete process.env.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID;
      delete process.env.OPERATOROS_FOOD_CATERING_PREP_HANDOFF_ENABLED;
      delete process.env.OPERATOROS_FOOD_CATERING_COST_PLAN_ENABLED;
      delete process.env.OPERATOROS_FOOD_CASH_REFUND_SPLIT_ENABLED;
      delete process.env.OPERATOROS_FOOD_STOP_STOCK_CAP_ENABLED;
      delete process.env.OPERATOROS_FOOD_CATERING_DEPOSIT_PLAN_ENABLED;
    }
    assert.equal(app.hasRoute({method:'GET',url:base+'/stations/:stationId/pickup-display/board'}),true);
    assert.equal(app.hasRoute({method:'PUT',url:base+'/stations/:stationId/pickup-display/receipts/:receiptId'}),true);
    assert.equal(app.hasRoute({method:'PUT',url:base+'/stations/:stationId/pickup-display/entries/:code'}),true);
    assert.equal(app.hasRoute({method:'GET',url:base+'/catering/:id/quotes/:quoteId/prep-handoffs'}),true);
    await app.ready();
    const call = (method: 'GET'|'PUT'|'POST', path: string, user: User, payload?: Record<string, unknown>, tenant = t) =>
      app.inject({ method, url: base + path, payload, headers: {
        authorization: 'Bearer ' + signToken({ userId: user.id, email: user.email, role: user.role,
          tokenVersion: user.tokenVersion, sessionType: 'platform' }), 'x-tenant-id': tenant,
      } });
    const check = (r: Awaited<ReturnType<typeof call>>, status: number) => {
      assert.equal(r.statusCode, status, r.body);
      assert.equal(r.headers['cache-control'], 'no-store');
      return r.json();
    };
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'})
      .where(eq(tenantUserModuleAccess.userId,coworker.id));
    const eligible = check(await call('GET','/stations/cashiers',manager),200);
    assert.deepEqual(eligible.cashiers.map((entry: { id: string })=>entry.id).sort(),[manager.id,cashier.id].sort());
    assert.ok(eligible.cashiers.every((entry: Record<string,unknown>) => Object.keys(entry).sort().join(',')==='id,name'));
    assert.equal(eligible.nextCursor,null);
    check(await call('GET','/stations/cashiers',cashier),403);
    check(await call('PUT','/stations/'+randomUUID(),manager,{label:'Read only',cashierId:coworker.id}),404);
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'})
      .where(eq(tenantUserModuleAccess.userId,coworker.id));
    const catering='/catering',catId=randomUUID(),catPath=catering+'/'+catId;
    const inq={reference:'SYN-SERVICE-1',serviceAt:'2090-01-02T14:00:00.000Z',headcount:48};
    check(await call('PUT',catPath,cashier,inq),403);
    check(await call('PUT',catPath,manager,{...inq,contactEmail:'invalid-synthetic@example.invalid'}),400);
    const inqSaved=check(await call('PUT',catPath,manager,inq),201);
    assert.deepEqual(check(await call('PUT',catPath,manager,inq),200),inqSaved);
    check(await call('PUT',catPath,manager,{...inq,headcount:50}),409);
    check(await call('PUT',catering+'/'+randomUUID(),manager,inq),409);
    assert.equal(check(await call('GET',catPath,manager),200).prepBrief,null);
    assert.deepEqual(check(await call('GET',catering,outsider,undefined,outsider.currentTenantId),200).entries,[]);
    check(await call('GET',catPath,outsider,undefined,outsider.currentTenantId),404);
    const approval={requestId:randomUUID(),managerApproved:true,prepDueAt:'2090-01-02T10:00:00.000Z',
      lines:[{item:'Bean trays',lane:'hot',quantity:3,unitCents:1234},{item:'Iced tea carafes',lane:'cold',quantity:2,unitCents:417}]};
    check(await call('PUT',catPath+'/approval',manager,{...approval,managerApproved:false}),400);
    check(await call('PUT',catPath+'/approval',manager,{...approval,prepDueAt:inq.serviceAt}),409);
    check(await call('PUT',catPath+'/approval',cashier,approval),403);
    const quoteRace=await Promise.all([call('PUT',catPath+'/approval',manager,approval),call('PUT',catPath+'/approval',manager,approval)]);
    assert.deepEqual(quoteRace.map(response=>response.statusCode).sort(),[200,201]);
    assert.deepEqual(quoteRace[0].json(),quoteRace[1].json());
    check(await call('PUT',catPath+'/approval',manager,{...approval,requestId:randomUUID()}),409);
    check(await call('PUT',catPath+'/approval',manager,{...approval,lines:[{...approval.lines[0],quantity:4}]}),409);
    const cateringRead=check(await call('GET',catPath,manager),200);
    assert.equal(cateringRead.quote.subtotalCents,4536);
    await(async()=>{
      assert.equal(cateringRead.depositPlanAvailable,true);
      const path=catPath+'/quotes/'+approval.requestId+'/deposit-plan',key=path+'/'+randomUUID();
      const draft={expectedRevision:0,expectedSubtotalCents:4536,depositTargetCents:1501,dueAt:'2090-01-01T18:00:00.000Z',
        reference:'SYN-DEPOSIT-1',reviewOnly:true};
      const initial=check(await call('GET',path,manager),200);
      assert.equal(initial.status,'not_reviewed');assert.equal(initial.plan,null);
      check(await call('GET',path,cashier),403);
      check(await call('PUT',key,outsider,draft,outsider.currentTenantId),404);
      check(await call('PUT',catPath+'/quotes/'+randomUUID()+'/deposit-plan/'+randomUUID(),manager,draft),404);
      check(await call('PUT',key,manager,{...draft,depositTargetCents:4537}),409);
      check(await call('PUT',key,manager,{...draft,dueAt:inq.serviceAt}),409);
      check(await call('PUT',key,manager,{...draft,actualReceivedCents:1501}),400);
      const race=await Promise.all([call('PUT',key,manager,draft),call('PUT',key,manager,draft)]);
      assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);
      const first=race[0].json();
      assert.deepEqual(race[1].json(),first);
      assert.equal(first.postTargetSubtotalCents,3035);
      const revised={...draft,expectedRevision:1,depositTargetCents:2036,reference:'SYN-DEPOSIT-2'};
      const second=check(await call('PUT',path+'/'+randomUUID(),manager,revised),201);
      assert.equal(second.postTargetSubtotalCents,2500);
      check(await call('PUT',path+'/'+randomUUID(),manager,draft),409);
      assert.deepEqual(check(await call('PUT',key,manager,draft),200),first);
      const got=check(await call('GET',path,manager),200);
      assert.deepEqual(got.plan,second);assert.deepEqual(got.priorRevisions,[first]);
      assert.equal(got.recordedReceivedCents,null);assert.equal(got.actualOutstandingCents,null);
      assert.deepEqual(check(await call('GET',catPath,manager),200),cateringRead);
    })();
    assert.equal(cateringRead.costPlanAvailable,true);
    await(async()=>{
      const path=catPath+'/quotes/'+approval.requestId+'/estimated-costs', first=path+'/1/'+randomUUID();
      const partial={plannedQty:3,laborCents:1250,materialCents:null,sourceRef:'SYN-MATERIAL-1',sourceDate:'2025-01-01',
        expectedRevision:0,estimateOnly:true};
      check(await call('GET',path,cashier),403);
      check(await call('PUT',first,outsider,partial,outsider.currentTenantId),404);
      check(await call('PUT',catPath+'/quotes/'+randomUUID()+'/estimated-costs/1/'+randomUUID(),manager,partial),404);
      check(await call('PUT',first,manager,{...partial,plannedQty:4}),409);
      check(await call('PUT',first,manager,{...partial,sourceDate:'2099-01-01'}),409);
      const race=await Promise.all([call('PUT',first,manager,partial),call('PUT',first,manager,partial)]);
      assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);
      assert.deepEqual(race[0].json(),race[1].json());
      assert.equal(check(await call('GET',path,manager),200).totals,null);
      check(await call('PUT',first,manager,{...partial,materialCents:200}),409);
      check(await call('PUT',path+'/1/'+randomUUID(),manager,{...partial,expectedRevision:1,materialCents:301}),201);
      assert.equal(check(await call('GET',path,manager),200).totals,null);
      check(await call('PUT',path+'/2/'+randomUUID(),manager,{...partial,plannedQty:2,laborCents:0,materialCents:405}),201);
      const plan=check(await call('GET',path,manager),200);
      assert.deepEqual(plan.totals,{laborCents:1250,materialCents:706});
      assert.equal(plan.lines[0].estimate.revision,2);
      assert.deepEqual(check(await call('GET',catPath,manager),200),cateringRead);
    })();
    assert.deepEqual(cateringRead.prepBrief,{reference:inq.reference,headcount:48,serviceAt:inq.serviceAt,dueAt:approval.prepDueAt,
      lines:[{item:'Bean trays',lane:'hot',quantity:3},{item:'Iced tea carafes',lane:'cold',quantity:2}]});
    const readinessPath=catPath+'/quotes/'+approval.requestId+'/prep-readiness', shortRef=readinessPath+'/2/'+randomUUID();
    const shortInput={state:'shortage',shortfall:1,revision:0};
    const matchCode=createHash('sha256').update('operatoros:approved-catering-prep-match:v1:'+approval.requestId).digest('hex').slice(0,12);
    const sheetPath=readinessPath+'/lane-sheet/cold';
    check(await call('GET',sheetPath,cashier),403);
    check(await call('GET',sheetPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',readinessPath+'/lane-sheet/all',manager),400);
    check(await call('GET',readinessPath+'/lane-sheet/pack',manager),404);
    assert.deepEqual(check(await call('GET',sheetPath,manager),200),{lane:'cold',matchCode,dueAt:approval.prepDueAt,serviceAt:inq.serviceAt,
      lines:[{lineNo:2,quantity:2,state:'needs_review',shortfall:null}]});

    const unreviewedFood=check(await call('GET',readinessPath,manager),200);
    assert.deepEqual(unreviewedFood,{matchCode,serviceAt:inq.serviceAt,dueAt:approval.prepDueAt,headcount:48,internalHandoffEnabled:true,
      lines:[{lineNo:1,item:'Bean trays',lane:'hot',quantity:3,review:null},{lineNo:2,item:'Iced tea carafes',lane:'cold',quantity:2,review:null}]});
    assert.notEqual(matchCode,approval.requestId);
    check(await call('GET',readinessPath,cashier),403);
    check(await call('PUT',shortRef,cashier,shortInput),403);
    check(await call('GET',readinessPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',catPath+'/quotes/'+randomUUID()+'/prep-readiness',manager),404);
    check(await call('PUT',shortRef,manager,{...shortInput,shortfall:3}),409);
    check(await call('PUT',shortRef,manager,{...shortInput,reason:'Do not carry contact info'}),400);
    const shortRace=await Promise.all([call('PUT',shortRef,manager,shortInput),call('PUT',shortRef,manager,shortInput)]);
    assert.deepEqual(check(await call('GET',sheetPath,manager),200).lines,[{lineNo:2,quantity:2,state:'shortage',shortfall:1}]);
    assert.deepEqual(shortRace.map(r=>r.statusCode).sort(),[200,201]);
    assert.deepEqual(shortRace[0].json(),shortRace[1].json());
    assert.equal('actorId' in shortRace[0].json(),false);
    check(await call('PUT',shortRef,manager,{...shortInput,shortfall:2}),409);
    check(await call('PUT',readinessPath+'/2/'+randomUUID(),manager,{state:'ready',revision:0}),409);
    check(await call('PUT',readinessPath+'/2/'+randomUUID(),manager,{state:'ready',revision:1}),201);
    check(await call('PUT',readinessPath+'/1/'+randomUUID(),manager,{state:'ready',revision:0}),201);
    const cateringReady=check(await call('GET',readinessPath,manager),200);
    assert.deepEqual(cateringReady.lines.map((row:{review:{state:string;revision:number}})=>[row.review.state,row.review.revision]),
      [['ready',1],['ready',2]]);
    check(await call('PUT',readinessPath+'/2/'+randomUUID(),manager,{state:'needs_review',revision:2}),201);
    assert.equal(check(await call('GET',readinessPath,manager),200).lines[1].review.state,'needs_review');
    assert.deepEqual(check(await call('GET',catPath,manager),200),cateringRead);
    assert.equal((await db.execute(sql`SELECT COUNT(*)::int AS n FROM food_catering_prep_reviews
      WHERE tenant_id=${t} AND inquiry_id=${catId}::uuid`)).rows[0]?.n,4);
    const cateringPage=check(await call('GET',catering,manager),200);
    assert.deepEqual(cateringPage.entries.map(({id,approved}:{id:string;approved:boolean})=>[id,approved]),[[catId,true]]);
    assert.deepEqual(check(await call('GET',catering+'?after='+catId,manager),200).entries,[]);
    check(await call('GET',catering+'?after='+randomUUID(),manager),404);
    check(await call('GET',catPath,cashier),403);

    const s = randomUUID(), spot = '/stations/' + s;
    const setup = { label: 'Truck 12 · Side window', cashierId: cashier.id };
    check(await call('PUT', spot, coworker, setup), 403);
    check(await call('PUT', spot, manager, { ...setup, cashierId: outsider.id }), 404);
    const configured = check(await call('PUT', spot, manager, setup), 201);
    assert.deepEqual(configured, { id: s, ...setup });
    // Manager planning is durable and cashier-readable, but never a physical opening.
    {
      const plan=spot+'/opening-float-plan',cmd=plan+'/'+randomUUID();
      const draft={expectedActorId:manager.id,expectedRevision:0,counts:[0,0,1,2,4,0,20,0,0,8,0,0,0],reviewed:true};
      assert.deepEqual(check(await call('GET',plan,cashier),200),{stationId:s,currentActorId:cashier.id,revision:0,counts:null,configured:false,canManage:false});
      check(await call('PUT',cmd,cashier,draft),403);
      check(await call('GET',plan,coworker),404);
      check(await call('GET',plan,outsider,undefined,outsider.currentTenantId),404);
      check(await call('PUT',cmd,manager,{...draft,counts:[1]}),400);
      const saved=check(await call('PUT',cmd,manager,draft),201);
      assert.deepEqual(saved.input,draft);
      assert.deepEqual(check(await call('PUT',cmd,manager,draft),200),saved);
      check(await call('PUT',plan+'/'+randomUUID(),manager,draft),409);
      assert.deepEqual(check(await call('GET',plan,cashier),200).counts,draft.counts);
      const current=check(await call('GET','/stations',cashier),200).stations.find((r:any)=>r.id===s);
      assert.equal(current.activeDrawer,null);
    }

    await(async()=>{
      const handoff=catPath+'/quotes/'+approval.requestId+'/prep-handoffs',path=handoff+'/1/'+randomUUID();
      const input={stationId:s,reviewRevision:1,readyUnits:3,shortfall:0,reference:'SYN-PREP-021',internalOnly:true};
      check(await call('PUT',path,cashier,input),403);
      check(await call('PUT',path,outsider,input,outsider.currentTenantId),404);
      assert.equal(check(await call('PUT',path,manager,input),403).code,'HANDOFF_INDEPENDENT');
      await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(eq(tenantUserModuleAccess.userId,coworker.id));
      try{
        check(await call('PUT',path,coworker,{...input,readyUnits:2}),409);
        check(await call('PUT',path,coworker,{...input,stationId:randomUUID()}),404);
        check(await call('PUT',path,coworker,{...input,reviewRevision:2}),409);
        assert.deepEqual(check(await call('GET',handoff,coworker),200).eligible,[1]);
        const race=await Promise.all([call('PUT',path,coworker,input),call('PUT',path,coworker,input)]);
        assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);
        const saved=race[0].json();assert.deepEqual(race[1].json(),saved);
        assert.equal(saved.stationLabel,setup.label);assert.equal(saved.readyUnits,3);
        assert.equal('actorId' in saved,false);
        assert.deepEqual(check(await call('GET',handoff,manager),200).handoffs,[saved]);
        const secondRead=readinessPath+'/2/'+randomUUID();
        check(await call('PUT',secondRead,manager,{state:'shortage',shortfall:1,revision:3}),201);
        const partial=check(await call('PUT',handoff+'/2/'+randomUUID(),coworker,{...input,reviewRevision:4,readyUnits:1,shortfall:1,
          reference:'SYN-PREP-022'}),201);
        assert.equal(partial.shortfall,1);assert.equal(partial.readyUnits,1);
        const dispatch=catPath+'/quotes/'+approval.requestId+'/internal-dispatch',closeout=catPath+'/quotes/'+approval.requestId+'/internal-closeout';
        const beforeCloseout=check(await call('GET',closeout,manager),200);assert.equal(beforeCloseout.eligible,false);assert.deepEqual(beforeCloseout.blocked,[1,2]);
        const d=check(await call('GET',dispatch,manager),200),dispatchInput={stationId:s,reference:'SYN-DISPATCH-62',physicallyChecked:true,lines:d.lines.map((l:any)=>({lineNo:l.lineNo,basis:l.basis,dispatchedUnits:l.lineNo===1?2:1,reason:l.lineNo===1?'One portion retained internally':''}))};
        check(await call('PUT',dispatch+'/'+randomUUID(),coworker,dispatchInput),403);check(await call('PUT',dispatch+'/'+randomUUID(),manager,dispatchInput),201);
        const review=check(await call('GET',closeout,manager),200);assert.equal(review.eligible,true);assert.deepEqual(review.blocked,[]);
        assert.deepEqual(review.lines.map((l:any)=>[l.plannedUnits,l.preparedUnits,l.shortfall,l.dispatchedUnits,l.retainedUnits]),[[3,3,0,2,1],[2,1,1,1,0]]);
        const closeCmd=closeout+'/'+randomUUID(),closeInput={basis:review.basis,confirmedInternalOnly:true};
        check(await call('PUT',closeCmd,cashier,closeInput),403);check(await call('PUT',closeCmd,outsider,closeInput,outsider.currentTenantId),404);
        check(await call('PUT',closeCmd,manager,{...closeInput,basis:'0'.repeat(64)}),409);
        const closed=check(await call('PUT',closeCmd,manager,closeInput),201);assert.deepEqual(closed.lines,review.lines);
        assert.deepEqual(check(await call('PUT',closeCmd,manager,closeInput),200),closed);
        check(await call('PUT',closeout+'/'+randomUUID(),manager,closeInput),409);
        assert.equal(check(await call('GET',readinessPath,manager),200).internalCloseout,true);
        check(await call('PUT',readinessPath+'/1/'+randomUUID(),manager,{state:'needs_review',revision:1}),409);
        assert.deepEqual(check(await call('GET',closeout,manager),200).recorded,closed);
        assert.deepEqual(check(await call('GET',catPath,manager),200),cateringRead);
      }finally{await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(eq(tenantUserModuleAccess.userId,coworker.id));}
    })();
    assert.deepEqual(check(await call('PUT', spot, manager, setup), 200), configured);
    check(await call('PUT', spot, manager, { ...setup, label: 'Different setup' }), 409);
    assert.deepEqual(check(await call('GET','/stations', coworker),200), { stations: [], nextCursor: null });
    assert.deepEqual(check(await call('GET','/stations', outsider, undefined, outsider.currentTenantId),200), { stations: [], nextCursor: null });
    for(const selected of [manager,cashier]){
      assert.equal(check(await call('GET','/stations',selected),200).stations[0].pickupDisplayAvailable,true);
    }
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(eq(tenantUserModuleAccess.userId,cashier.id));
    const viewerStation=check(await call('GET','/stations',cashier),200).stations[0];
    assert.ok(viewerStation.assignedToYou);
    assert.equal('pickupDisplayAvailable' in viewerStation,false);
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(eq(tenantUserModuleAccess.userId,cashier.id));
    // A fully authorized owner/cashier in another workspace still cannot
    // discover or reach any pickup endpoint. Malformed values must remain
    // 404 there, not disclose pilot validators or state.
    const outside=outsider.currentTenantId;
    const outsideDesk='/stations/'+randomUUID();
    check(await call('PUT',outsideDesk,outsider,{...setup,label:'Non-pilot register',cashierId:outsider.id},outside),201);
    const otherStation=check(await call('GET','/stations',outsider,undefined,outside),200).stations[0];
    assert.equal('quickPickWritesAvailable' in otherStation,false);
    assert.equal(check(await call('GET','/stations',manager),200).stations[0].quickPickWritesAvailable,true);
    const deniedBadge={label:'Synthetic unselected workspace',taxBasisPoints:0,effectiveAt:null,favoriteItemIds:['test-item'],
      items:[{id:'test-item',name:'Synthetic item',allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:100}],
        modifierGroups:[],quickPickBadge:{kind:'number',value:7}}]};
    assert.equal(check(await call('PUT',outsideDesk+'/menus/'+randomUUID(),outsider,deniedBadge,outside),409).code,
      'REGISTER_MENU_QUICK_PICK_READ_ONLY');
    assert.ok(otherStation.assignedToYou);
    assert.equal('pickupDisplayAvailable' in otherStation,false);
    assert.equal(check(await call('GET',outsideDesk+'/pickup-display/board?unknown=1',outsider,undefined,outside),404).code,'REGISTER_PICKUP_NOT_FOUND');
    assert.equal(check(await call('PUT',outsideDesk+'/pickup-display/receipts/not-a-receipt',outsider,{unverified:true},outside),404).code,'REGISTER_PICKUP_NOT_FOUND');
    assert.equal(check(await call('PUT',outsideDesk+'/pickup-display/entries/not-a-code',outsider,{unverified:true},outside),404).code,'REGISTER_PICKUP_NOT_FOUND');
    assert.equal(check(await call('GET',spot+'/pickup-display/board',outsider,undefined,outside),404).code,'REGISTER_PICKUP_NOT_FOUND');
    const open = (user: User, drawer: string, cash: number, tenant = t) =>
      call('PUT', spot + '/drawers/' + drawer, user, { floatCents: cash }, tenant);
    const d = randomUUID();
    check(await open(coworker, d, 5000),404);
    check(await open(outsider, d, 5000, outsider.currentTenantId),404);
    check(await open(cashier, d, 4999.5),400);
    const opening = await Promise.all([open(cashier,d,5000),open(cashier,d,5000)]);
    assert.deepEqual(opening.map(r=>r.statusCode).sort(),[200,201]);
    const session = opening[0].json();
    assert.deepEqual(opening[1].json(),session);
    assert.equal(session.id,d);
    assert.equal(session.stationId,s);
    assert.equal(session.floatCents,5000);
    assert.equal(session.closedAt,null);
    check(await open(cashier,d,5001),409);
    assert.equal(check(await open(cashier, randomUUID(), 5000),409).code,'REGISTER_STATION_HAS_OPEN_DRAWER');
    const list = check(await call('GET','/stations', cashier),200);
    assert.deepEqual(list,{ stations:[{ ...configured, assignedToYou:true, activeDrawer:session, pickupDisplayAvailable:true }], nextCursor: null });
    const totals = await db.execute(sql`SELECT count(*)::int AS count FROM food_register_drawers WHERE tenant_id=${t}`);
    assert.deepEqual(totals.rows,[{ count:1 }]);
    const stationTwo = randomUUID(), second = '/stations/' + stationTwo;
    check(await call('PUT',second,manager,{...setup,label:'Truck 14'}),201);
    const race = await Promise.all([randomUUID(),randomUUID()].map(drawerId =>
      call('PUT',second+'/drawers/'+drawerId,cashier,{floatCents:25})));
    assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
    assert.equal(race.find(r=>r.statusCode===409)?.json().code,'REGISTER_STATION_HAS_OPEN_DRAWER');
    const taco = {
      id: 'taco', name: 'Taco combo', allergyNotes: 'Contains wheat', prepLane: 'hot',
      variants: [{ id: 'regular', name: 'Regular', priceCents: 400 }],
      modifierGroups: [{ id: 'side', name: 'Pick a side', minimum: 1, maximum: 1,
        options: [{ id: 'beans', name: 'Beans', cents: 25 }, { id: 'rice', name: 'Rice', cents: 0 }] }],
    };
    const salsa = { ...taco, id:'salsa', name:'Cold salsa', allergyNotes:'', prepLane:'cold',
      variants:[{id:'regular',name:'Regular',priceCents:100}], modifierGroups:[] };
    const v1 = randomUUID(), v2 = randomUUID(), menus = spot + '/menus/';
    const definition = { label: 'Lunch specials', taxBasisPoints: 800, effectiveAt: null,
      favoriteItemIds: ['taco'], items: [taco,salsa] };
    check(await call('GET',menus+'active',cashier),404);
    check(await call('PUT',menus+v1,cashier,definition),403);
    check(await call('PUT',menus+v1,manager,{...definition,favoriteItemIds:['missing']}),400);
    check(await call('PUT',menus+v1,manager,{...definition,items:[taco,taco]}),400);
    check(await call('PUT',menus+v1,manager,{...definition,items:[{...taco,priceCents:500}]}),400);
    const first = check(await call('PUT',menus+v1,manager,definition),201);
    assert.deepEqual(check(await call('PUT',menus+v1,manager,definition),200),first);
    check(await call('PUT',menus+v1,manager,{...definition,taxBasisPoints:900}),409);
    assert.equal(check(await call('GET',menus+'active',cashier),200).id,v1);
    check(await call('GET',menus+'active',coworker),404);
    check(await call('GET',menus+'active',outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',second+'/menus/active',cashier),404);
    const future = new Date(Date.now()+24*3600_000).toISOString();
    const scheduled = check(await call('PUT',menus+v2,manager,{...definition,effectiveAt:future,taxBasisPoints:900}),201);
    assert.equal(scheduled.effectiveAt,future);
    assert.equal(check(await call('GET',menus+'active',cashier),200).id,v1);
    check(await call('PUT',menus+randomUUID(),manager,{...definition,effectiveAt:future}),409);
    check(await call('PUT',menus+randomUUID(),manager,{...definition,effectiveAt:'2020-01-01T00:00:00Z'}),409);
    const orderId = randomUUID(), orderBase = '/drawers/'+d+'/orders', orderPath = orderBase+'/'+orderId;
    const orderInput = { expectedMenuId:v1, channel:'pickup', note:'Collect at side window', tipCents:0,
      lines:[{ itemId:'taco', variantId:'regular', quantity:1, modifierIds:['beans'] },
        { itemId:'salsa', variantId:'regular', quantity:1, modifierIds:[] }] };
    check(await call('PUT',orderPath,coworker,orderInput),404);
    check(await call('PUT',orderPath,outsider,orderInput,outsider.currentTenantId),404);
    check(await call('PUT',orderPath,cashier,{...orderInput,totalCents:1}),400);
    check(await call('PUT',orderPath,cashier,{...orderInput,lines:[{...orderInput.lines[0],modifierIds:[]}]}),400);
    check(await call('PUT',orderPath,cashier,{...orderInput,lines:[{...orderInput.lines[0],variantId:'missing'}]}),400);
    check(await call('PUT',orderPath,cashier,{...orderInput,expectedMenuId:v2}),409);
    const saves = await Promise.all([call('PUT',orderPath,cashier,orderInput),call('PUT',orderPath,cashier,orderInput)]);
    assert.deepEqual(saves.map(r=>r.statusCode).sort(),[200,201]);
    const order = saves[0].json();
    assert.deepEqual(saves[1].json(),order);
    assert.equal(order.quote.subtotalCents,525);
    assert.equal(order.quote.taxCents,42);
    assert.equal(order.quote.totalCents,567);
    assert.equal(order.quote.lines[0].allergyNotes,'Contains wheat');
    assert.equal(order.quote.lines[0].prepLane,'hot');
    assert.equal(order.channel,'pickup');
    assert.deepEqual(check(await call('GET',orderBase,cashier),200),{orders:[order],nextCursor:null});
    assert.deepEqual(check(await call('GET',orderPath,cashier),200),order);
    check(await call('GET',orderPath,coworker),404);
    check(await call('GET',orderPath,outsider,undefined,outsider.currentTenantId),404);
    const availability = spot+'/availability/taco';
    const sellOut = { expectedMenuId:v1, soldOut:true, revision:0, commandId:randomUUID() };
    assert.deepEqual(check(await call('GET',menus+'active',cashier),200).availability,[]);
    check(await call('PUT',availability,cashier,sellOut),403);
    check(await call('PUT',availability,outsider,sellOut,outsider.currentTenantId),404);
    check(await call('PUT',second+'/availability/taco',manager,sellOut),409);
    check(await call('PUT',spot+'/availability/missing',manager,sellOut),404);
    const contender = {...sellOut,commandId:randomUUID()};
    const [flag, competing] = await Promise.all([sellOut,contender]
      .map(cmd=>call('PUT',availability,manager,cmd)));
    assert.deepEqual([flag.statusCode,competing.statusCode].sort(),[200,409]);
    const winning = flag.statusCode===200?sellOut:contender;
    const soldState = (flag.statusCode===200?flag:competing).json();
    assert.deepEqual(soldState,{itemId:'taco',soldOut:true,revision:1});
    assert.deepEqual(check(await call('GET',menus+'active',cashier),200).availability,[soldState]);
    const secondMenuId=randomUUID();
    check(await call('PUT',second+'/menus/'+secondMenuId,manager,definition),201);
    assert.deepEqual(check(await call('GET',second+'/menus/active',cashier),200).availability,[]);
    assert.equal(check(await call('PUT',orderBase+'/'+randomUUID(),cashier,orderInput),409).code,'REGISTER_ITEM_SOLD_OUT');
    assert.deepEqual(check(await call('PUT',orderPath,cashier,orderInput),200),order);
    const next = randomUUID();
    check(await call('PUT',menus+next+'?base=none',manager,{...definition,taxBasisPoints:850}),409);
    const changedDefinition = { ...definition, taxBasisPoints:850, items:[{...taco, prepLane:'cold',quickPickBadge:{kind:'number',value:7}},
      {...salsa,quickPickBadge:{kind:'letter',value:'T'}},{...taco,id:'hot-taco',quickPickBadge:{kind:'icon',value:'meal'}}] };
    check(await call('PUT',menus+randomUUID(),cashier,changedDefinition),403);
    check(await call('PUT',menus+randomUUID(),manager,{...changedDefinition,items:[changedDefinition.items[0],
      {...salsa,quickPickBadge:{kind:'number',value:7}}],favoriteItemIds:['taco']}),400);
    check(await call('PUT',menus+randomUUID(),manager,{...changedDefinition,items:[{...taco,quickPickBadge:{kind:'icon',value:'external-svg'}},salsa]}),400);
    check(await call('PUT',menus+next+'?base='+v1,manager,changedDefinition),201);
    check(await call('PUT',menus+next+'?base='+v1,manager,changedDefinition),200);
    const stale = check(await call('PUT',menus+randomUUID()+'?base='+v1,manager,definition),409);
    assert.equal(stale.code,'REGISTER_MENU_BASE_CHANGED');
    const styled=check(await call('GET',menus+'active',cashier),200);
    assert.equal(styled.id,next);
    assert.deepEqual(styled.definition.items.map((x:{quickPickBadge:unknown})=>x.quickPickBadge),
      [{kind:'number',value:7},{kind:'letter',value:'T'},{kind:'icon',value:'meal'}]);
    assert.ok(check(await call('GET',second+'/menus/active',cashier),200).definition.items.every((x:Record<string,unknown>)=>!('quickPickBadge'in x)));
    const writer=await import('../src/lib/industry/food-register-menu.js');
    const normalized=writer.registerMenuDefinition.parse(changedDefinition);
    const disabledReplay=await writer.publishRegisterMenu(t,manager.id,s,next,normalized,undefined,undefined,false);
    assert.equal(disabledReplay.created,false);
    await assert.rejects(writer.publishRegisterMenu(t,manager.id,s,randomUUID(),normalized,undefined,undefined,false),
      {code:'REGISTER_MENU_QUICK_PICK_READ_ONLY'});
    assert.deepEqual((await writer.readActiveRegisterMenu(t,cashier.id,false,s)).definition.items.map(item=>item.quickPickBadge),
      [{kind:'number',value:7},{kind:'letter',value:'T'},{kind:'icon',value:'meal'}]);
    const clearStation=randomUUID(),markedEdition=randomUUID(),clearedEdition=randomUUID();
    check(await call('PUT','/stations/'+clearStation,manager,{...setup,label:'Synthetic disabled markers edit station'}),201);
    assert.equal((await writer.publishRegisterMenu(t,manager.id,clearStation,markedEdition,normalized,null,undefined,true)).created,true);
    const stripped=writer.registerMenuDefinition.parse({...normalized,label:'Synthetic ordinary menu price correction',
      items:normalized.items.map(({quickPickBadge:_,...item})=>({...item,
        variants:item.variants.map(variant=>({...variant,priceCents:variant.priceCents+1}))}))});
    await assert.rejects(writer.publishRegisterMenu(t,manager.id,clearStation,clearedEdition,{...normalized,label:stripped.label},
      markedEdition,undefined,false),{code:'REGISTER_MENU_QUICK_PICK_READ_ONLY'});
    assert.equal((await writer.readActiveRegisterMenu(t,cashier.id,false,clearStation)).id,markedEdition);
    assert.equal((await writer.publishRegisterMenu(t,manager.id,clearStation,clearedEdition,stripped,markedEdition,undefined,false)).created,true);
    const cleared=await writer.readActiveRegisterMenu(t,cashier.id,false,clearStation);
    assert.equal(cleared.id,clearedEdition);assert.ok(cleared.definition.items.every(item=>!item.quickPickBadge));
    assert.deepEqual((await db.execute(sql`SELECT definition FROM food_register_menus
      WHERE tenant_id=${t} AND station_id=${clearStation} AND id=${markedEdition}`)).rows,[{definition:normalized}]);
    assert.deepEqual(check(await call('GET',orderPath,cashier),200),order);
    await(async()=>{
      const reviewedStation='/stations/'+randomUUID();
      check(await call('PUT',reviewedStation,manager,{label:'Synthetic modifier review window',cashierId:cashier.id}),201);
      const m=reviewedStation+'/menus/', original=randomUUID(),revision=randomUUID(),rival=randomUUID();
      check(await call('PUT',m+original,manager,definition),201);
      const draft={...definition,items:[{...taco,modifierGroups:taco.modifierGroups.map(group=>({...group,
        minimum:0,options:group.options.map(o=>({...o,cents:o.cents+25}))}))},salsa]};
      const preview=(menu:string)=>m+menu+'/modifier-review?base='+original;
      check(await call('POST',preview(revision),cashier,draft),403);
      check(await call('POST',preview(revision),outsider,draft,outsider.currentTenantId),404);
      const reviewed=check(await call('POST',preview(revision),manager,draft),200);
      assert.equal(reviewed.base,original);assert.equal(reviewed.draftId,revision);
      assert.equal(reviewed.changeCount,1);assert.equal(reviewed.canPublishReviewed,true);
      assert.equal(reviewed.changes[0].before.minimum,1);assert.equal(reviewed.changes[0].after.minimum,0);
      assert.equal(reviewed.changes[0].after.options[0].cents-reviewed.changes[0].before.options[0].cents,25);
      assert.equal(check(await call('GET',m+'active',cashier),200).id,original);
      const other=check(await call('POST',preview(rival),manager,draft),200);
      const publish=(menu:string,digest:string)=>m+menu+'?base='+original+'&review='+digest;
      assert.equal(check(await call('PUT',publish(revision,reviewed.digest),manager,{...draft,label:'Tampered draft'}),409).code,'REGISTER_MENU_REVIEW_CHANGED');
      const race=await Promise.all([call('PUT',publish(revision,reviewed.digest),manager,draft),call('PUT',publish(rival,other.digest),manager,draft)]);
      assert.deepEqual(race.map(response=>response.statusCode).sort(),[201,409]);
      const winner=race.find(response=>response.statusCode===201)!.json().id;
      assert.equal(race.find(response=>response.statusCode===409)!.json().code,'REGISTER_MENU_BASE_CHANGED');
      const digest=winner===revision?reviewed.digest:other.digest;
      check(await call('PUT',publish(winner,digest),manager,draft),200);
      assert.deepEqual(check(await call('GET',orderPath,cashier),200),order);
    })();
    const earlier = await db.execute(sql`SELECT definition FROM food_register_menus WHERE tenant_id=${t} AND station_id=${s} AND id=${v1}`);
    assert.deepEqual(earlier.rows,[{ definition }]);
    assert.deepEqual(check(await call('PUT',orderPath,cashier,orderInput),200),order);
    check(await call('PUT',orderPath,cashier,{...orderInput,note:'Changed retry'}),409);
    assert.equal(check(await call('PUT',orderBase+'/'+randomUUID(),cashier,orderInput),409).code,'REGISTER_MENU_CHANGED');
    assert.deepEqual(check(await call('GET',menus+'active',cashier),200).availability,[soldState]);
    assert.deepEqual(check(await call('PUT',availability,manager,winning),200),soldState);
    assert.equal(check(await call('PUT',availability,manager,{...winning,soldOut:false}),409).code,'REGISTER_AVAILABILITY_COMMAND_CONFLICT');
    assert.equal(check(await call('PUT',availability,manager,{...sellOut,revision:1,commandId:randomUUID()}),409).code,'REGISTER_AVAILABILITY_MENU_CHANGED');
    assert.equal(check(await call('PUT',orderBase+'/'+randomUUID(),cashier,{...orderInput,expectedMenuId:next}),409).code,'REGISTER_ITEM_SOLD_OUT');
    const restock = {expectedMenuId:next,revision:1,soldOut:false,commandId:randomUUID()};
    const available = check(await call('PUT',availability,manager,restock),200);
    assert.deepEqual(available,{itemId:'taco',soldOut:false,revision:2});
    assert.deepEqual(check(await call('PUT',availability,manager,winning),200),soldState);
    assert.deepEqual(check(await call('GET',menus+'active',cashier),200).availability,[available]);
    await(async()=>{
      const countPath=spot+'/availability/hot-taco';
      const count={expectedMenuId:next,revision:0,soldOut:false,countedUnits:0,commandId:randomUUID()};
      check(await call('PUT',countPath,cashier,count),403);
      check(await call('PUT',countPath,outsider,count,outsider.currentTenantId),404);
      check(await call('PUT',countPath,manager,{...count,countedUnits:0.5}),400);
      check(await call('PUT',countPath,manager,{...count,soldOut:true}),409);
      const commands=[count,{...count,countedUnits:2,commandId:randomUUID()}];
      const race=await Promise.all(commands.map(body=>call('PUT',countPath,manager,body)));
      assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409]);
      const winner=commands[race[0].statusCode===200?0:1];
      const snapshot=check(await call('GET',menus+'active',cashier),200).availability.find((r:{itemId:string})=>r.itemId==='hot-taco');
      assert.equal(snapshot.countedUnits,winner.countedUnits);
      assert.equal(snapshot.soldOut,false);assert.ok(Number.isFinite(Date.parse(snapshot.countedAt)));
      assert.equal(check(await call('PUT',countPath,manager,winner),200).revision,1);
      assert.equal(check(await call('PUT',countPath,manager,{...winner,countedUnits:3}),409).code,'REGISTER_AVAILABILITY_COMMAND_CONFLICT');
      assert.deepEqual(check(await call('GET',second+'/menus/active',cashier),200).availability,[]);
      assert.deepEqual(check(await call('GET',orderPath,cashier),200),order);
    })();
    const stock=spot+'/stock', beansId=randomUUID(), coldId=randomUUID(), foreignId='00000000-0000-4000-8000-000000000002';
    const beans=stock+'/ingredients/'+beansId, coldIngredient=stock+'/ingredients/'+coldId;
    const ingredient={name:'Prepared beans',unit:'g',lowStockAt:500};
    check(await call('PUT',beans,cashier,ingredient),403);
    check(await call('GET',stock+'/ingredients',outsider,undefined,outsider.currentTenantId),404);
    const createdIngredient=check(await call('PUT',beans,manager,ingredient),201);
    assert.deepEqual(check(await call('PUT',beans,manager,ingredient),200),createdIngredient);
    assert.equal(createdIngredient.revision,0);
    assert.equal(createdIngredient.onHand,null);
    check(await call('PUT',beans,manager,{...ingredient,unit:'mL'}),409);
    check(await call('PUT',stock+'/ingredients/'+randomUUID(),manager,{...ingredient,name:'prepared BEANS'}),409);
    check(await call('PUT',coldIngredient,manager,{name:'Cold salsa',unit:'mL',lowStockAt:null}),201);
    check(await call('PUT',second+'/stock/ingredients/'+foreignId,manager,{name:'Other station beans',unit:'g',lowStockAt:0}),201);
    const move=(path:string,id=randomUUID())=>path+'/movements/'+id;
    const countPath=move(beans), wastePath=move(beans), receivePath=move(beans);
    const countStock={kind:'count',quantity:1200,revision:0,reason:'Opening shelf count'};
    const waste={kind:'waste',quantity:300,revision:1,reason:'Dropped container'};
    check(await call('PUT',wastePath,manager,{...waste,revision:0}),409);
    check(await call('PUT',countPath,manager,{...countStock,quantity:1.5}),400);
    const countRecorded=check(await call('PUT',countPath,manager,countStock),201);
    assert.equal(countRecorded.delta,1200);
    assert.equal(countRecorded.onHand,1200);
    const wastePair=await Promise.all([call('PUT',wastePath,manager,waste),call('PUT',wastePath,manager,waste)]);
    assert.deepEqual(wastePair.map(r=>r.statusCode).sort(),[200,201]);
    const wasteRecorded=wastePair[0].json();
    assert.deepEqual(wastePair[1].json(),wasteRecorded);
    assert.equal(wasteRecorded.delta,-300);
    assert.equal(wasteRecorded.onHand,900);
    assert.equal(wasteRecorded.recordedBy,manager.id);
    check(await call('PUT',wastePath,manager,{...waste,quantity:301}),409);
    assert.equal(check(await call('PUT',move(beans),manager,{...waste,revision:2,quantity:901}),409).code,'REGISTER_STOCK_TOO_LOW');
    const receive={kind:'receive',quantity:250,revision:2,reason:'Commissary delivery'};
    assert.equal(check(await call('PUT',receivePath,manager,receive),201).onHand,1150);
    assert.equal(check(await call('PUT',move(beans),manager,{...receive,revision:1}),409).code,'REGISTER_STOCK_CHANGED');
    assert.deepEqual(check(await call('GET',beans+'/movements',manager),200).movements.map((entry:{delta:number})=>entry.delta),[250,-300,1200]);
    assert.deepEqual(check(await call('PUT',countPath,manager,countStock),200),countRecorded);
    check(await call('GET',beans+'/movements?after='+randomUUID(),manager),404);
    check(await call('GET',beans+'/movements',cashier),403);
    const wasteReview=stock+'/waste-review',oldWasteIngredient=randomUUID(),oldWastePath=stock+'/ingredients/'+oldWasteIngredient;
    const prepWasteIngredient=randomUUID(),prepWastePath=stock+'/ingredients/'+prepWasteIngredient;
    const emptyWaste=check(await call('GET',second+'/stock/waste-review',manager),200);
    assert.equal(emptyWaste.ingredientCount,'0');
    assert.deepEqual(emptyWaste.ingredients,[]);
    assert.equal(Date.parse(emptyWaste.through)-Date.parse(emptyWaste.from),168*60*60*1000);
    check(await call('PUT',oldWastePath,manager,{name:'Old waste fixture',unit:'each',lowStockAt:100}),201);
    check(await call('PUT',move(oldWastePath),manager,{...countStock,quantity:8}),201);
    const oldWasteId=randomUUID();
    check(await call('PUT',move(oldWastePath,oldWasteId),manager,{...waste,quantity:2}),201);
    await db.execute(sql`UPDATE food_register_stock_movements SET recorded_at=statement_timestamp()-INTERVAL '169 hours'
      WHERE tenant_id=${t} AND station_id=${s} AND ingredient_id=${oldWasteIngredient} AND id=${oldWasteId}`);
    check(await call('PUT',prepWastePath,manager,{name:'Prep sauce',unit:'mL',lowStockAt:90}),201);
    check(await call('PUT',move(prepWastePath),manager,{...countStock,quantity:100}),201);
    check(await call('PUT',move(prepWastePath),manager,{...waste,quantity:10}),201);
    const wasteSummary=check(await call('GET',wasteReview,manager),200);
    assert.equal(wasteSummary.ingredientCount,'2');
    assert.deepEqual(wasteSummary.ingredients.map(({name,unit,wastedQuantity,entries,onHand,lowStockAt,lowStock}:Record<string,unknown>)=>
      ({name,unit,wastedQuantity,entries,onHand,lowStockAt,lowStock})),[
      {name:'Prep sauce',unit:'mL',wastedQuantity:'10',entries:'1',onHand:90,lowStockAt:90,lowStock:true},
      {name:'Prepared beans',unit:'g',wastedQuantity:'300',entries:'1',onHand:1150,lowStockAt:500,lowStock:false},
    ]);
    assert.ok(wasteSummary.ingredients.every((row:Record<string,unknown>)=>!('reason' in row)&&!('recordedBy' in row)));
    check(await call('GET',wasteReview,cashier),403);
    check(await call('GET',wasteReview,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',wasteReview+'?tenant='+t,manager),400);
    await (async()=>{
    const reorderList=prepWastePath+'/reorder-worksheets',reorderId=randomUUID(),reorderPath=reorderList+'/'+reorderId;
    const reorderBasis=check(await call('GET',reorderList,manager),200);
    assert.equal(reorderBasis.eligible,true);
    assert.equal(reorderBasis.basis.countedQuantity,100);
    assert.equal(reorderBasis.current.onHand,90);
    assert.equal(reorderBasis.current.revision,2);
    const ordering={stockRevision:2,targetQuantity:500,sourceRef:'INT-SAUCE-REF',note:'Review storeroom replenishment'};
    check(await call('GET',reorderList,cashier),403);
    check(await call('PUT',reorderPath,cashier,ordering),403);
    check(await call('GET',reorderList,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',reorderList.replace(spot,second),manager),404);
    check(await call('PUT',beans+'/reorder-worksheets/'+randomUUID(),manager,{...ordering,stockRevision:3}),409);
    check(await call('PUT',reorderPath,manager,{...ordering,targetQuantity:90}),409);
    check(await call('PUT',reorderPath,manager,{...ordering,unit:'g'}),400);
    check(await call('PUT',reorderPath,manager,{...ordering,stockRevision:1}),409);
    const reorderRace=await Promise.all([call('PUT',reorderPath,manager,ordering),call('PUT',reorderPath,manager,ordering)]);
    assert.deepEqual(reorderRace.map(response=>response.statusCode).sort(),[200,201]);
    assert.deepEqual(reorderRace[0].json(),reorderRace[1].json());
    const reorderSaved=reorderRace[0].json();
    assert.equal(reorderSaved.reorderQuantity,410);
    assert.equal(reorderSaved.unit,'mL');
    assert.equal(reorderSaved.status,'draft');
    assert.equal(reorderSaved.physicalCountId,reorderBasis.basis.id);
    const reorderReviewPath=reorderPath+'/reviews/'+randomUUID();
    const reviewedInput={reason:'Verified physical count and worksheet reference',reviewed:true};
    check(await call('PUT',reorderReviewPath,manager,{...reviewedInput,reviewed:false}),400);
    const markedRace=await Promise.all([call('PUT',reorderReviewPath,manager,reviewedInput),call('PUT',reorderReviewPath,manager,reviewedInput)]);
    assert.deepEqual(markedRace.map(response=>response.statusCode).sort(),[200,201]);
    assert.deepEqual(markedRace[0].json(),markedRace[1].json());
    assert.equal(markedRace[0].json().status,'reviewed');
    assert.equal(markedRace[0].json().reviewedBy,manager.id);
    assert.equal(check(await call('GET',prepWastePath+'/movements',manager),200).movements.length,2);
    const staleReorder=reorderList+'/'+randomUUID();
    check(await call('PUT',staleReorder,manager,{...ordering,targetQuantity:600}),201);
    check(await call('PUT',move(prepWastePath),manager,{...receive,quantity:10,revision:2}),201);
    const afterReorder=check(await call('GET',reorderList,manager),200);
    assert.equal(afterReorder.eligible,false);
    assert.ok(afterReorder.worksheets.every((row:{status:string})=>row.status==='stale'));
    check(await call('PUT',staleReorder+'/reviews/'+randomUUID(),manager,reviewedInput),409);
    const replayMarked=check(await call('PUT',reorderReviewPath,manager,reviewedInput),200);
    assert.equal(replayMarked.reviewedAt,markedRace[0].json().reviewedAt);
    assert.equal(replayMarked.status,'stale');
    })();
    const recipeId=randomUUID(), recipePath=stock+'/menus/'+next+'/recipes';
    const recipe={baseRecipeId:null,itemId:'taco',variantId:'regular',
      ingredients:[{ingredientId:beansId,quantity:120},{ingredientId:coldId,quantity:45}]};
    check(await call('PUT',recipePath+'/'+recipeId,cashier,recipe),403);
    check(await call('PUT',stock+'/menus/'+v1+'/recipes/'+recipeId,manager,recipe),409);
    check(await call('PUT',recipePath+'/'+recipeId,manager,{...recipe,variantId:'unpublished'}),404);
    check(await call('PUT',recipePath+'/'+recipeId,manager,{...recipe,ingredients:[{ingredientId:foreignId,quantity:120}]}),404);
    const firstRecipe=check(await call('PUT',recipePath+'/'+recipeId,manager,recipe),201);
    assert.equal(firstRecipe.revision,1);
    assert.deepEqual(check(await call('PUT',recipePath+'/'+recipeId,manager,{...recipe,ingredients:[...recipe.ingredients].reverse()}),200),firstRecipe);
    check(await call('PUT',recipePath+'/'+recipeId,manager,{...recipe,ingredients:[{ingredientId:beansId,quantity:130}]}),409);
    const secondRecipe=check(await call('PUT',recipePath+'/'+randomUUID(),manager,
      {...recipe,baseRecipeId:recipeId,ingredients:[{ingredientId:beansId,quantity:130}]}),201);
    assert.equal(secondRecipe.revision,2);
    assert.equal(check(await call('PUT',recipePath+'/'+randomUUID(),manager,{...recipe,baseRecipeId:recipeId}),409).code,'REGISTER_RECIPE_CHANGED');
    assert.deepEqual(check(await call('GET',recipePath+'?itemId=taco&variantId=regular',manager),200).recipes,[secondRecipe,firstRecipe]);
    // A separate synthetic drawer proves recipe pinning and leaves original
    // sale, cash close, pickup, refund, and offline scenarios unchanged.
    const usageDrawer=race.find(r=>r.statusCode===201)?.json().id;
    const usageStock=second+'/stock', usageList=usageStock+'/sale-usage';
    const supply=usageStock+'/ingredients/'+foreignId;
    check(await call('PUT',move(supply),manager,{kind:'count',quantity:1200,revision:0,reason:'Opening measured stock'}),201);
    const companionId='00000000-0000-4000-8000-000000000001', companion=usageStock+'/ingredients/'+companionId;
    check(await call('PUT',companion,manager,{name:'Recipe liquid',unit:'mL',lowStockAt:null}),201);
    check(await call('PUT',move(companion),manager,{kind:'count',quantity:1000,revision:0,reason:'Opening measured liquid'}),201);
    const usageRecipe=usageStock+'/menus/'+secondMenuId+'/recipes', pinnedId=randomUUID();
    const usageDefinition={baseRecipeId:null,itemId:'salsa',variantId:'regular',
      ingredients:[{ingredientId:foreignId,quantity:200},{ingredientId:companionId,quantity:100}]};
    const batchRecipe={...usageDefinition,batchYield:4,
      ingredients:[{ingredientId:foreignId,quantity:800},{ingredientId:companionId,quantity:400}]};
    check(await call('PUT',usageRecipe+'/'+pinnedId,manager,{...batchRecipe,
      ingredients:[{ingredientId:foreignId,quantity:801},{ingredientId:companionId,quantity:400}]}),400);
    check(await call('PUT',usageRecipe+'/'+pinnedId,cashier,batchRecipe),403);
    const batchPublished=check(await call('PUT',usageRecipe+'/'+pinnedId,manager,batchRecipe),201);
    assert.equal(batchPublished.batchYield,4);
    assert.deepEqual(batchPublished.ingredients.map(({ingredientId,quantity}:{ingredientId:string;quantity:number})=>[ingredientId,quantity]),
      [[companionId,100],[foreignId,200]]);
    assert.deepEqual(check(await call('PUT',usageRecipe+'/'+pinnedId,manager,{...batchRecipe,ingredients:[...batchRecipe.ingredients].reverse()}),200),batchPublished);
    check(await call('PUT',usageRecipe+'/'+pinnedId,manager,{...usageDefinition,batchYield:1}),409);
    assert.equal(check(await call('GET',usageRecipe+'?itemId=salsa&variantId=regular',manager),200).recipes[0].batchYield,4);
    const salsaOrder=(quantity:number)=>({...orderInput,expectedMenuId:secondMenuId,
      lines:[{itemId:'salsa',variantId:'regular',quantity,modifierIds:[]}]});
    const usagePath='/drawers/'+usageDrawer+'/orders/', soldId=randomUUID(), useOrder=usagePath+soldId;
    check(await call('PUT',useOrder,cashier,salsaOrder(2)),201);
    const partialUsage=check(await call('POST',useOrder+'/cash',cashier,{operationId:'usage-partial',expectedVersion:1,receivedCents:100}),200);
    assert.equal(partialUsage.receiptId,null);
    assert.deepEqual(check(await call('GET',usageList,manager),200).entries,[]);
    assert.equal(check(await call('GET',supply+'/movements',manager),200).movements[0].onHand,1200);
    const newerId=randomUUID();
    check(await call('PUT',usageRecipe+'/'+newerId,manager,{...usageDefinition,baseRecipeId:pinnedId,
      ingredients:[{ingredientId:foreignId,quantity:300},{ingredientId:companionId,quantity:50}]}),201);
    assert.deepEqual(check(await call('PUT',useOrder,cashier,salsaOrder(2)),200).quote.totalCents,216);
    const finalUse={operationId:'usage-final',expectedVersion:2,receivedCents:200};
    const receiptsUse=(await Promise.all([call('POST',useOrder+'/cash',cashier,finalUse),call('POST',useOrder+'/cash',cashier,finalUse)]))
      .map(result=>check(result,200));
    assert.deepEqual(receiptsUse[0],receiptsUse[1]);
    const usedReceipt=receiptsUse[0].receiptId;
    const entries=check(await call('GET',usageList,manager),200).entries;
    assert.deepEqual(entries.map(({receiptId,status}:{receiptId:string;status:string})=>[receiptId,status]),[[usedReceipt,'deducted']]);
    const purchasePath=usageStock+'/drawers/'+usageDrawer+'/receipts/'+usedReceipt+'/cost-evidence';
    const paidStock=check(await call('GET',purchasePath,manager),200);
    assert.equal(paidStock.status,'missing_evidence');
    assert.equal(paidStock.estimatedCents,null);
    assert.equal(paidStock.components.length,2);
    const beansCost={commandId:randomUUID(),unit:'g',purchaseDate:'2000-01-01',sourceRef:'SYN-REF-1',netCents:100,netQuantity:320};
    check(await call('PUT',purchasePath+'/'+foreignId,cashier,beansCost),403);
    check(await call('GET',purchasePath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',purchasePath.replace(usageStock,stock),manager),404);
    check(await call('PUT',purchasePath+'/'+randomUUID(),manager,beansCost),404);
    check(await call('PUT',purchasePath+'/'+foreignId,manager,{...beansCost,unit:'mL'}),409);
    check(await call('PUT',purchasePath+'/'+foreignId,manager,{...beansCost,purchaseDate:'2099-01-01'}),409);
    check(await call('PUT',purchasePath+'/'+foreignId,manager,{...beansCost,purchaseDate:'2001-02-29'}),400);
    const costReplay=await Promise.all([call('PUT',purchasePath+'/'+foreignId,manager,beansCost),
      call('PUT',purchasePath+'/'+foreignId,manager,beansCost)]);
    assert.deepEqual(costReplay.map(response=>response.statusCode).sort(),[200,201]);
    assert.deepEqual(costReplay[0].json(),costReplay[1].json());
    assert.equal(costReplay[0].json().recordedBy,manager.id);
    check(await call('PUT',purchasePath+'/'+foreignId,manager,{...beansCost,netCents:101}),409);
    check(await call('PUT',purchasePath+'/'+companionId,manager,{...beansCost,unit:'mL'}),409);
    const incompleteCost=check(await call('GET',purchasePath,manager),200);
    assert.equal(incompleteCost.estimatedCents,null);
    assert.ok(incompleteCost.components.every((row:{estimatedCents:unknown})=>row.estimatedCents===null));
    check(await call('PUT',purchasePath+'/'+companionId,manager,{...beansCost,commandId:randomUUID(),unit:'mL',
      sourceRef:'SYN-REF-2',netCents:3,netQuantity:400}),201);
    const completeCost=check(await call('GET',purchasePath,manager),200);
    assert.equal(completeCost.status,'complete');
    assert.equal(completeCost.estimatedCents,'127');
    assert.deepEqual(completeCost.components.map(({estimatedCents}:{estimatedCents:string})=>estimatedCents).sort(),['125','2']);
    const pinned=await db.execute(sql`SELECT recipe_lines,requirements FROM food_register_sale_recipe_snapshots
      WHERE tenant_id=${t} AND drawer_id=${usageDrawer} AND order_id=${soldId}`);
    assert.deepEqual(pinned.rows[0].recipe_lines,[{itemId:'salsa',variantId:'regular',quantity:2,recipeId:pinnedId,recipeRevision:1}]);
    assert.deepEqual(pinned.rows[0].requirements,[
      {ingredientId:companionId,unit:'mL',quantity:200},{ingredientId:foreignId,unit:'g',quantity:400},
    ]);
    const usedMovements=check(await call('GET',supply+'/movements',manager),200).movements;
    assert.deepEqual(usedMovements.map(({kind,delta,onHand}:{kind:string;delta:number;onHand:number})=>[kind,delta,onHand]),
      [['sale',-400,800],['count',1200,1200]]);
    const dry=usagePath+randomUUID();
    check(await call('PUT',dry,cashier,salsaOrder(3)),201);
    const dryReceipt=check(await call('POST',dry+'/cash',cashier,{operationId:'usage-shortage',expectedVersion:1,receivedCents:400}),200).receiptId;
    const dryStatus=check(await call('GET',usageList,manager),200).entries.find((e:{receiptId:string})=>e.receiptId===dryReceipt);
    assert.equal(dryStatus.status,'insufficient_stock');
    const reviewOnly=usageList+'?outcome=exceptions';
    assert.deepEqual(check(await call('GET',reviewOnly,manager),200).entries.map(
      ({receiptId,status}:{receiptId:string;status:string})=>[receiptId,status]),[[dryReceipt,'insufficient_stock']]);
    check(await call('GET',reviewOnly+'&after='+usedReceipt,manager),404);
    assert.deepEqual(check(await call('GET',reviewOnly+'&after='+dryReceipt,manager),200).entries,[]);
    check(await call('GET',usageList+'?outcome=paid',manager),400);
    check(await call('GET',reviewOnly,cashier),403);
    check(await call('GET',reviewOnly,outsider,undefined,outsider.currentTenantId),404);

    const dryPurchase=usageStock+'/drawers/'+usageDrawer+'/receipts/'+dryReceipt+'/cost-evidence';
    assert.deepEqual(check(await call('GET',dryPurchase,manager),200),
      {status:'untracked',reason:'insufficient_stock',estimatedCents:null,components:[]});
    check(await call('PUT',dryPurchase+'/'+foreignId,manager,beansCost),404);
    // The well-stocked mL component sorts before the short g component.
    // It was deducted only on the covered sale, never alone on the shortage.
    const liquidMovements=check(await call('GET',companion+'/movements',manager),200).movements;
    assert.deepEqual(liquidMovements.map(({kind,delta,onHand}:{kind:string;delta:number;onHand:number})=>[kind,delta,onHand]),
      [['sale',-200,800],['count',1000,1000]]);
    const canceled=usagePath+randomUUID();
    check(await call('PUT',canceled,cashier,salsaOrder(1)),201);
    check(await call('PUT',canceled+'/void',cashier,{expectedVersion:1,reason:'Unpaid order canceled'}),201);
    assert.equal(check(await call('GET',usageList,manager),200).entries.length,2);
    check(await call('PUT','/drawers/'+usageDrawer+'/receipts/'+usedReceipt+'/cash-refunds/'+randomUUID(),manager,
      {amountCents:1,reason:'Refund has no stock effect'}),201);
    assert.deepEqual(check(await call('GET',supply+'/movements',manager),200).movements,usedMovements);
    const recountPath=usageList+'/'+dryReceipt+'/recount', commandId=randomUUID(), recountWrite=recountPath+'/'+commandId;
    const recountPlan=check(await call('GET',recountPath,manager),200);
    assert.deepEqual(recountPlan,{receiptId:dryReceipt,state:'countable',usageStatus:'insufficient_stock',ingredients:[
      {ingredientId:companionId,name:'Recipe liquid',unit:'mL',requiredQuantity:150,onHand:800,revision:2},
      {ingredientId:foreignId,name:'Other station beans',unit:'g',requiredQuantity:900,onHand:800,revision:2},
    ]});
    check(await call('GET',recountPath,cashier),403);
    check(await call('GET',recountPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',recountPath.replace(usageStock,stock),manager),404);
    assert.equal(check(await call('GET',usageList+'/'+usedReceipt+'/recount',manager),200).state,'unavailable');
    const recountInput={confirmed:true,counts:[
      {ingredientId:companionId,unit:'mL',revision:2,quantity:0},
      {ingredientId:foreignId,unit:'g',revision:2,quantity:625},
    ]};
    assert.deepEqual(check(await call('GET',recountWrite,manager),200),{state:'not_recorded',receiptId:dryReceipt,commandId});
    check(await call('PUT',recountWrite,cashier,recountInput),403);
    check(await call('PUT',recountWrite,outsider,recountInput,outsider.currentTenantId),404);
    check(await call('PUT',recountWrite,manager,{...recountInput,confirmed:false}),400);
    check(await call('PUT',move(companion),manager,{kind:'count',quantity:1,revision:2,reason:'Physical recount for paid stock exception '+dryReceipt}),400);
    check(await call('PUT',recountWrite,manager,{...recountInput,counts:[recountInput.counts[0]]}),409);
    const staleRecount=check(await call('PUT',recountWrite,manager,{...recountInput,
      counts:[recountInput.counts[0],{...recountInput.counts[1],revision:1}]}),409);
    assert.equal(staleRecount.code,'REGISTER_STOCK_CHANGED');
    assert.deepEqual(check(await call('GET',recountPath,manager),200),recountPlan);
    // Missing one frozen ingredient is not a valid count basis, even if the remaining ingredient is measurable.
    const dryRequirements=await db.execute(sql`SELECT requirements FROM food_register_sale_recipe_snapshots
      WHERE tenant_id=${t} AND drawer_id=${usageDrawer} AND order_id=${dry.split('/').at(-1)}`);
    const originalRequirements=dryRequirements.rows[0].requirements;
    await db.execute(sql`UPDATE food_register_sale_recipe_snapshots SET requirements=${JSON.stringify([{ingredientId:foreignId,unit:'g',quantity:900}])}::jsonb
      WHERE tenant_id=${t} AND drawer_id=${usageDrawer} AND order_id=${dry.split('/').at(-1)}`);
    try{
      assert.equal(check(await call('GET',recountPath,manager),200).state,'unavailable');
      check(await call('PUT',recountWrite,manager,recountInput),409);
    }finally{await db.execute(sql`UPDATE food_register_sale_recipe_snapshots SET requirements=${JSON.stringify(originalRequirements)}::jsonb
      WHERE tenant_id=${t} AND drawer_id=${usageDrawer} AND order_id=${dry.split('/').at(-1)}`);}
    const beforeRecountPosting=await db.execute(sql`SELECT count(*)::int AS n FROM food_register_cash_postings WHERE tenant_id=${t} AND drawer_id=${usageDrawer}`);
    const batchRace=await Promise.all([call('PUT',recountWrite,manager,recountInput),call('PUT',recountWrite,manager,recountInput)]);
    assert.deepEqual(batchRace.map(x=>x.statusCode).sort(),[200,201]);
    const recordedRecount=batchRace[0].json();
    assert.deepEqual(batchRace[1].json(),recordedRecount);
    assert.deepEqual(recordedRecount,{state:'recorded',receiptId:dryReceipt,commandId,
      counts:recountInput.counts.map((row,index)=>({...row,revision:row.revision+1,movementId:recordedRecount.counts[index].movementId}))});
    assert.ok(recordedRecount.counts.every((row:{movementId:string})=>/^[0-9a-f-]{36}$/.test(row.movementId)));
    assert.deepEqual(check(await call('GET',recountWrite,manager),200),recordedRecount);
    assert.deepEqual(check(await call('GET',companion+'/movements',manager),200).movements[0].onHand,0);
    assert.deepEqual(check(await call('GET',supply+'/movements',manager),200).movements[0].onHand,625);
    assert.equal(check(await call('GET',supply+'/movements',manager),200).movements[0].id,recordedRecount.counts[1].movementId);
    check(await call('PUT',recountWrite,manager,{...recountInput,counts:[recountInput.counts[0],{...recountInput.counts[1],quantity:626}]}),409);
    check(await call('PUT',move(companion),manager,{kind:'receive',quantity:10,revision:3,reason:'Later actual delivery'}),201);
    assert.deepEqual(check(await call('PUT',recountWrite,manager,recountInput),200),recordedRecount);
    assert.deepEqual(check(await call('GET',recountWrite,manager),200),recordedRecount);
    const followupPath=recountPath+'/followup',followupCommand=randomUUID(),followupWrite=followupPath+'/'+followupCommand;
    assert.equal(check(await call('GET',followupPath,manager),200).state,'awaiting_recount_reference');check(await call('GET',followupPath,cashier),403);check(await call('GET',followupPath,outsider,undefined,outsider.currentTenantId),404);
    const witness=check(await call('GET',followupPath+'?recountCommandId='+commandId,manager),200);assert.equal(witness.state,'reviewable');assert.deepEqual(witness.counts,recordedRecount.counts);check(await call('GET',followupPath+'?recountCommandId='+randomUUID(),manager),409);
    const followupInput={recountCommandId:commandId,basis:witness.basis,outcome:'recipe_process_followup_required',reason:'Reviewed measured physical stock and missing original deduction',reviewed:true};
    check(await call('PUT',followupWrite,cashier,followupInput),403);check(await call('PUT',followupWrite,manager,{...followupInput,basis:'0'.repeat(64)}),409);
    const followup=check(await call('PUT',followupWrite,manager,followupInput),201);assert.deepEqual(followup.counts,recordedRecount.counts);assert.deepEqual(check(await call('PUT',followupWrite,manager,followupInput),200),followup);check(await call('PUT',followupPath+'/'+randomUUID(),manager,followupInput),409);assert.deepEqual(check(await call('GET',followupPath,manager),200).review,followup);
    assert.equal(check(await call('GET',companion+'/movements',manager),200).movements[0].onHand,10);
    assert.equal(check(await call('GET',usageList,manager),200).entries.find((e:{receiptId:string})=>e.receiptId===dryReceipt).status,'insufficient_stock');
    assert.deepEqual((await db.execute(sql`SELECT count(*)::int AS n FROM food_register_sale_stock_components
      WHERE tenant_id=${t} AND drawer_id=${usageDrawer} AND receipt_id=${dryReceipt}`)).rows,[{n:0}]);
    assert.deepEqual((await db.execute(sql`SELECT count(*)::int AS n FROM food_register_cash_postings
      WHERE tenant_id=${t} AND drawer_id=${usageDrawer}`)).rows,beforeRecountPosting.rows);
    check(await call('GET',usageList,cashier),403);
    check(await call('GET',usageList,outsider,undefined,outsider.currentTenantId),404);
    const receipts = '/drawers/'+d+'/receipts';
    const closePath = '/drawers/'+d+'/close', countInput = { countedCents:5550 };
    check(await call('GET',closePath,cashier),404);
    check(await call('PUT',closePath,cashier,{...countInput,expectedCents:5567}),400);
    check(await call('PUT',closePath,coworker,countInput),404);
    check(await call('PUT',closePath,outsider,countInput,outsider.currentTenantId),404);
    const unpaid = check(await call('PUT',closePath,cashier,countInput),409);
    assert.equal(unpaid.code,'REGISTER_DRAWER_ORDERS_PENDING');
    assert.equal('expectedCents' in unpaid,false);

    const abandonedId = randomUUID(), abandoned = orderBase+'/'+abandonedId;
    const voidRoute = abandoned+'/void', reason = { expectedVersion:1, reason:'Customer canceled' };
    check(await call('PUT',abandoned,cashier,{...orderInput,expectedMenuId:next}),201);
    check(await call('PUT',voidRoute,coworker,reason),404);
    check(await call('PUT',voidRoute,outsider,reason,outsider.currentTenantId),404);
    check(await call('PUT',voidRoute,cashier,{...reason,reason:' '}),400);
    const voidRace = await Promise.all([call('PUT',voidRoute,manager,reason),call('PUT',voidRoute,manager,reason)]);
    assert.deepEqual(voidRace.map(r=>r.statusCode).sort(),[200,201],voidRace[0].body);
    const voided = voidRace[0].json();
    assert.deepEqual(voidRace[1].json(),voided);
    assert.equal(voided.reason,reason.reason);
    assert.equal(voided.actorId,manager.id);
    assert.equal(voided.version,2);
    assert.equal(check(await call('GET',abandoned,cashier),200).voidedAt,voided.voidedAt);
    assert.ok(check(await call('GET',abandoned,cashier),200).remainingCents > 0);
    assert.deepEqual(check(await call('GET',orderBase,cashier),200).orders.map((o: { id: string })=>o.id),[orderId]);
    check(await call('PUT',voidRoute,manager,{...reason,reason:'Changed reason'}),409);
    assert.equal(check(await call('POST',abandoned+'/cash',cashier,{
      operationId:'cannot-pay-void', expectedVersion:2, receivedCents:700 }),409).code,'REGISTER_ORDER_VOIDED');
    assert.deepEqual(check(await call('GET',receipts+'?orderId='+abandonedId,cashier),200).receipts,[]);

    const prep = () => db.execute(sql`SELECT lane, lines FROM food_register_kitchen_tickets
      WHERE tenant_id=${t} AND drawer_id=${d} AND order_id=${orderId} ORDER BY lane`);
    assert.deepEqual((await prep()).rows,[]);
    const pendingCash = check(await call('POST',orderPath+'/cash',cashier,{ operationId:'first-cash', expectedVersion:1, receivedCents:200 }),200);
    assert.equal(pendingCash.receiptId,null);
    assert.equal(check(await call('PUT',orderPath+'/void',cashier,{...reason,expectedVersion:2}),409).code,'REGISTER_ORDER_HAS_TENDER');
    check(await call('PUT',closePath,cashier,countInput),409);
    assert.deepEqual(check(await call('GET',receipts+'?orderId='+orderId,cashier),200),{ receipts:[], nextCursor:null });
    assert.deepEqual((await prep()).rows,[]);
    const finish = { operationId:'actual-checkout', expectedVersion:2, receivedCents:500 };
    // Deliberate failure in the synthetic tenant proves a queue failure does
    // not leave a receipt/partial lane behind or consume the payment reference.
    await db.execute(sql`CREATE FUNCTION food_register_test_reject_hot() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN IF NEW.lane = 'hot' THEN RAISE EXCEPTION 'synthetic prep queue failure';
      END IF; RETURN NEW; END; $$`);
    try {
      await db.execute(sql`CREATE TRIGGER food_register_test_reject_hot BEFORE INSERT ON food_register_kitchen_tickets
        FOR EACH ROW EXECUTE FUNCTION food_register_test_reject_hot()`);
      const failed = await call('POST',orderPath+'/cash',cashier,finish);
      assert.equal(check(failed,503).code,'REGISTER_CASH_RETRY');
      assert.deepEqual((await prep()).rows,[]);
      assert.equal(check(await call('GET',orderPath,cashier),200).remainingCents,367);
      assert.deepEqual(check(await call('GET',receipts+'?orderId='+orderId,cashier),200).receipts,[]);
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS food_register_test_reject_hot ON food_register_kitchen_tickets`);
      await db.execute(sql`DROP FUNCTION food_register_test_reject_hot()`);
    }
    const [result, replay] = await Promise.all([call('POST',orderPath+'/cash',cashier,finish),call('POST',orderPath+'/cash',cashier,finish)]);
    const final = check(result,200);
    assert.deepEqual(check(replay,200),final);
    const repeatPath=receipts+'/'+final.receiptId+'/repeat-selections';
    assert.deepEqual(check(await call('GET',repeatPath,cashier),200),{orderId,drawerId:d,stationId:s,receiptId:final.receiptId,sourceMenuId:v1,lines:orderInput.lines});
    check(await call('GET',repeatPath,coworker),404);check(await call('GET',repeatPath,manager),404);
    check(await call('GET',repeatPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',receipts+'/'+randomUUID()+'/repeat-selections',cashier),404);

    const manualBalances=check(await call('GET',stock+'/ingredients',manager),200).ingredients;
    assert.equal(manualBalances.find((i:{id:string})=>i.id===beansId).onHand,1150,'unsupported modifier orders never deduct stock');
    const modifierGap=check(await call('GET',stock+'/sale-usage',manager),200).entries.find((e:{receiptId:string})=>e.receiptId===final.receiptId);
    assert.equal(modifierGap.status,'unsupported_modifiers');
    assert.equal(manualBalances.find((i:{id:string})=>i.id===coldId).onHand,null,'unmeasured stock stays unknown');
    assert.deepEqual((await prep()).rows,[
      {lane:'cold',lines:[{name:'Cold salsa',variantName:'Regular',quantity:1,allergyNotes:'',modifiers:[]}]},
      {lane:'hot',lines:[{name:'Taco combo',variantName:'Regular',quantity:1,allergyNotes:'Contains wheat',modifiers:['Beans']}]},
    ]);
    const kitchen='/stations/kitchen';
    const hot=spot+'/kitchen/hot', cold=spot+'/kitchen/cold';
    assert.deepEqual(check(await call('GET',kitchen,cashier),200),{lanes:[],nextCursor:null});
    check(await call('GET',hot,cashier),404);
    check(await call('GET',cold,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',hot+'/assignment',coworker),403);
    const staff=(staffId:string|null,revision:number)=>({staffId,revision,commandId:randomUUID()});
    const hotAssignment=staff(cashier.id,0),coldAssignment=staff(coworker.id,0);
    check(await call('PUT',hot+'/assignment',cashier,hotAssignment),403);
    check(await call('PUT',hot+'/assignment',manager,staff(outsider.id,0)),404);
    assert.deepEqual(check(await call('PUT',hot+'/assignment',manager,hotAssignment),200),{staffId:cashier.id,revision:1});
    assert.deepEqual(check(await call('PUT',hot+'/assignment',manager,hotAssignment),200),{staffId:cashier.id,revision:1});
    check(await call('PUT',hot+'/assignment',manager,{...hotAssignment,staffId:coworker.id}),409);
    check(await call('PUT',hot+'/assignment',manager,staff(null,0)),409);
    check(await call('PUT',cold+'/assignment',manager,coldAssignment),200);
    assert.deepEqual(check(await call('GET',kitchen+'?station='+s,cashier),200).lanes.map((l:{stationId:string;lane:string})=>[l.stationId,l.lane]),[[s,'hot']]);
    assert.deepEqual(check(await call('GET',kitchen+'?station='+s,coworker),200).lanes.map((l:{stationId:string;lane:string})=>[l.stationId,l.lane]),[[s,'cold']]);
    assert.deepEqual(check(await call('GET',kitchen+'?station='+s,manager),200).lanes.map((l:{stationId:string;lane:string})=>[l.stationId,l.lane]),[[s,'cold'],[s,'hot']]);
    assert.deepEqual(check(await call('GET',kitchen+'?station='+s,outsider,undefined,outsider.currentTenantId),200),{lanes:[],nextCursor:null});
    check(await call('GET',kitchen+'?station='+s+'&after='+s,manager),400);

    const hotQueue=check(await call('GET',hot,cashier),200);
    const ticketPath=hot+'/tickets/'+d+'/'+orderId+'/action';
    const readyCommand={action:'ready',revision:0,commandId:randomUUID()};
    check(await call('PUT',ticketPath,coworker,readyCommand),404);
    const results=await Promise.all([call('PUT',ticketPath,cashier,readyCommand),call('PUT',ticketPath,cashier,readyCommand)]);
    const ready=check(results[0],200);
    assert.deepEqual(check(results[1],200),ready);
    assert.match(ready.readyAt,/Z$/);
    assert.deepEqual(ready,{revision:1,readyAt:ready.readyAt,stationId:s,lane:'hot',drawerId:d,orderId,
      action:'ready',commandId:readyCommand.commandId});
    assert.deepEqual(check(await call('GET',hot,cashier),200).tickets,[]);
    const completed=check(await call('GET',hot+'?state=ready',cashier),200);
    assert.equal(completed.tickets[0].readyAt,ready.readyAt);
    assert.equal(completed.tickets[0].queuedAt,hotQueue.tickets[0].queuedAt);
    assert.deepEqual(completed.tickets[0].lines,hotQueue.tickets[0].lines);
    check(await call('GET',hot+'?drawerId='+d+'&orderId='+orderId,cashier),404);
    check(await call('PUT',ticketPath,cashier,{...readyCommand,action:'recall'}),409);
    check(await call('PUT',ticketPath,cashier,{action:'recall',revision:0,commandId:randomUUID()}),409);
    const recallCommand={action:'recall',revision:1,commandId:randomUUID()};
    const recalled=check(await call('PUT',ticketPath,cashier,recallCommand),200);
    assert.deepEqual(recalled,{revision:2,readyAt:null,stationId:s,lane:'hot',drawerId:d,orderId,
      action:'recall',commandId:recallCommand.commandId});
    assert.deepEqual(check(await call('PUT',ticketPath,cashier,readyCommand),200),ready);
    assert.deepEqual(check(await call('GET',hot+'?state=ready',cashier),200).tickets,[]);
    const liveHotQueue=check(await call('GET',hot,cashier),200);
    assert.deepEqual(liveHotQueue.tickets,[{...hotQueue.tickets[0],revision:2}]);
    check(await call('PUT',ticketPath,manager,readyCommand),409);
    check(await call('PUT',ticketPath,outsider,readyCommand,outsider.currentTenantId),404);
    const auditActions=await db.execute(sql`SELECT action,revision,actor_id AS "actorId" FROM food_register_kitchen_actions
      WHERE tenant_id=${t} AND drawer_id=${d} AND order_id=${orderId} AND lane='hot' ORDER BY revision`);
    assert.deepEqual(auditActions.rows,[{action:'ready',revision:1,actorId:cashier.id},{action:'recall',revision:2,actorId:cashier.id}]);

    assert.equal(hotQueue.tickets.length,1);
    assert.equal(hotQueue.tickets[0].lines[0].name,'Taco combo');
    assert.deepEqual(Object.keys(hotQueue.tickets[0]).sort(),['drawerId','lines','orderId','queuedAt','readyAt','revision']);
    assert.equal(check(await call('GET',cold,coworker),200).tickets[0].lines[0].name,'Cold salsa');
    const suffix=orderId.slice(-6).toUpperCase();
    assert.deepEqual(check(await call('GET',hot+'?ticketSuffix='+suffix,cashier),200),{tickets:liveHotQueue.tickets,next:null});
    assert.deepEqual(check(await call('GET',hot+'?state=ready&ticketSuffix='+suffix,cashier),200),{tickets:[],next:null});
    check(await call('GET',hot+'?ticketSuffix='+suffix,coworker),404);
    check(await call('GET',hot+'?ticketSuffix='+suffix+'&drawerId='+d+'&orderId='+orderId,cashier),400);
    const validAnchor='?drawerId='+d+'&orderId='+orderId;
    assert.deepEqual(check(await call('GET',hot+validAnchor,cashier),200),{tickets:[],next:null});
    check(await call('GET',hot+'?drawerId='+d+'&orderId='+randomUUID(),cashier),404);
    check(await call('GET',hot+'?drawerId='+d,cashier),400);
    check(await call('GET',hot,coworker),404);
    check(await call('GET',cold,cashier),404);
    check(await call('GET',second+'/kitchen/cold',coworker),404);
    assert.deepEqual(check(await call('GET',kitchen,coworker),200).lanes,[{stationId:s,label:setup.label,lane:'cold'}]);
    // Account access and lane assignment remain independently necessary.
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(eq(tenantUserModuleAccess.userId,coworker.id));
    check(await call('GET',cold,coworker),403);
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(eq(tenantUserModuleAccess.userId,coworker.id));
    const contenders=await Promise.all([
      call('PUT',cold+'/assignment',manager,staff(null,1)),
      call('PUT',cold+'/assignment',manager,staff(coworker.id,1)),
    ]);
    assert.deepEqual(contenders.map(r=>r.statusCode).sort(),[200,409]);
    const current=check(await call('GET',cold+'/assignment',manager),200);
    if(current.staffId)check(await call('PUT',cold+'/assignment',manager,staff(null,current.revision)),200);
    check(await call('GET',cold,coworker),404);
    assert.deepEqual(check(await call('GET',kitchen,coworker),200),{lanes:[],nextCursor:null});
    assert.deepEqual(check(await call('GET',hot,cashier),200),liveHotQueue);
    assert.equal(check(await call('GET',cold,manager),200).tickets[0].lines[0].name,'Cold salsa');
    const unassigned=check(await call('GET',cold+'/assignment',manager),200);
    check(await call('PUT',cold+'/assignment',manager,staff(coworker.id,unassigned.revision)),200);
    await db.execute(sql`DELETE FROM tenant_users WHERE tenant_id=${t} AND user_id=${coworker.id}`);
    await db.insert(tenantUsers).values({tenantId:t,userId:coworker.id,role:'member'});
    assert.equal(check(await call('GET',cold+'/assignment',manager),200).staffId,null);
    check(await call('GET',cold,coworker),404);


    const forbidden = await db.execute(sql`SELECT count(*)::int AS count FROM food_register_kitchen_tickets
      WHERE tenant_id=${t} AND drawer_id=${d} AND order_id=${abandonedId}`);
    assert.deepEqual(forbidden.rows,[{count:0}]);
    assert.equal(final.changeCents,133);
    assert.ok(final.receiptId);
    const receiptPath = receipts+'/'+final.receiptId;
    const receipt = check(await call('GET',receiptPath,cashier),200);
    assert.deepEqual(check(await call('GET',receiptPath,manager),200),receipt);
    assert.equal(receipt.orderId,orderId);
    assert.equal(receipt.menuId,v1);
    assert.equal(receipt.channel,'pickup');
    assert.deepEqual(receipt.quote,order.quote);
    assert.deepEqual(receipt.tenders.map(({kind,receivedCents,appliedCents,changeCents}: Record<string,unknown>) =>
      ({kind,receivedCents,appliedCents,changeCents})),[
      {kind:'cash',receivedCents:200,appliedCents:200,changeCents:0},
      {kind:'cash',receivedCents:500,appliedCents:367,changeCents:133},
    ]);
    assert.ok(receipt.tenders.every((row: Record<string,unknown>)=>!('operationId' in row)&&!('actorId' in row)));
    assert.equal('note' in receipt,false);
    const pickup=spot+'/pickup-display', board=pickup+'/board', admit=pickup+'/receipts/'+receipt.id;
    const publicGet=await app.inject({method:'GET',url:base+board});
    assert.equal(publicGet.statusCode,401);
    assert.equal(publicGet.headers['cache-control'],'no-store');
    check(await call('GET',board,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',board,coworker),404);
    check(await call('GET',board+'?tenantId='+t,cashier),400);
    check(await call('PUT',second+'/pickup-display/receipts/'+receipt.id,manager,{}),404);
    check(await call('PUT',admit,coworker,{}),404);
    check(await call('PUT',admit,cashier,{code:'CUSTOMER_NAME'}),400);
    const admissions=await Promise.all([call('PUT',admit,cashier,{}),call('PUT',admit,cashier,{})]);
    assert.deepEqual(admissions.map(r=>r.statusCode).sort(),[200,201]);
    const assigned=admissions[0].json();
    assert.deepEqual(admissions[1].json(),assigned);
    assert.deepEqual(Object.keys(assigned),['code']);
    assert.deepEqual(check(await call('PUT',admit+'?current=1',cashier,{}),200),assigned);
    check(await call('PUT',admit+'?current=0',cashier,{}),400);
    check(await call('PUT',admit+'?current=1',coworker,{}),404);
    assert.match(assigned.code,/^[2-9A-HJKMNP-Z]{6}$/);
    assert.deepEqual(check(await call('GET',board,cashier),200),{ready:[]});
    const remove=pickup+'/entries/'+assigned.code, done={action:'collected',commandId:randomUUID()};
    assert.equal(check(await call('PUT',remove,cashier,done),409).code,'REGISTER_PICKUP_NOT_READY');
    const status=await call('GET',remove,cashier);
    assert.equal(status.headers['cache-control'],'no-store');
    assert.deepEqual(check(status,200),{state:'preparing'});
    assert.equal((await app.inject({method:'GET',url:base+remove})).statusCode,401);
    const missingPickup=check(await call('GET',pickup+'/entries/AAAAAA',cashier),404);
    assert.deepEqual(check(await call('GET',second+'/pickup-display/entries/'+assigned.code,manager),404),missingPickup);
    assert.deepEqual(check(await call('GET',remove,coworker),404),missingPickup);
    assert.deepEqual(check(await call('GET',remove,outsider,undefined,outsider.currentTenantId),404),missingPickup);
    check(await call('GET',remove+'?extra=1',cashier),400);
    const coldAction=cold+'/tickets/'+d+'/'+orderId+'/action';
    check(await call('PUT',ticketPath,cashier,{action:'ready',revision:2,commandId:randomUUID()}),200);
    assert.deepEqual(check(await call('GET',board,cashier),200),{ready:[]});
    check(await call('PUT',coldAction,manager,{action:'ready',revision:0,commandId:randomUUID()}),200);
    assert.deepEqual(check(await call('GET',board,manager),200),{ready:[assigned.code]});
    assert.deepEqual(check(await call('GET',remove,cashier),200),{state:'ready'});
    assert.deepEqual(check(await call('GET',second+'/pickup-display/board',manager),200),{ready:[]});
    check(await call('PUT',coldAction,manager,{action:'recall',revision:1,commandId:randomUUID()}),200);
    assert.deepEqual(check(await call('GET',remove,cashier),200),{state:'preparing'});
    assert.deepEqual(check(await call('GET',board,cashier),200),{ready:[]});
    assert.equal(check(await call('PUT',remove,cashier,done),409).code,'REGISTER_PICKUP_NOT_READY');
    check(await call('PUT',coldAction,manager,{action:'ready',revision:2,commandId:randomUUID()}),200);
    await db.update(tenantUserModuleAccess).set({accessLevel:'viewer'}).where(eq(tenantUserModuleAccess.userId,cashier.id));
    check(await call('GET',board,cashier),403);
    check(await call('GET',remove,cashier),403);
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(eq(tenantUserModuleAccess.userId,cashier.id));
    const collects=await Promise.all([call('PUT',remove,cashier,done),call('PUT',remove,cashier,done)]);
    assert.deepEqual(collects.map(r=>r.statusCode).sort(),[200,201]);
    assert.deepEqual(collects[0].json(),{code:assigned.code,action:'collected'});
    assert.deepEqual(collects[1].json(),collects[0].json());
    assert.deepEqual(check(await call('GET',remove,cashier),200),{state:'collected'});
    assert.deepEqual(check(await call('GET',board,cashier),200),{ready:[]});
    check(await call('PUT',remove,cashier,{...done,action:'dismissed'}),409);
    assert.deepEqual(check(await call('PUT',admit,manager,{}),200),assigned);
    assert.equal(check(await call('PUT',admit+'?current=1',cashier,{}),404).code,'REGISTER_PICKUP_NOT_FOUND');
    const collectedRecall=await call('PUT',coldAction,manager,{action:'recall',revision:3,commandId:randomUUID()});
    assert.equal(check(collectedRecall,409).code,'KITCHEN_TICKET_CHANGED');
    assert.deepEqual(check(await call('PUT',remove,cashier,done),200),{code:assigned.code,action:'collected'});
    const neighborDrawer=race.find(r=>r.statusCode===201)?.json().id;
    const neighborOrder=randomUUID(), neighborTicket='/drawers/'+neighborDrawer+'/orders/'+neighborOrder;
    check(await call('PUT',neighborTicket,cashier,{...orderInput,expectedMenuId:secondMenuId}),201);
    const neighborReceipt=check(await call('POST',neighborTicket+'/cash',cashier,
      {operationId:'pickup-privacy-refund-fixture',expectedVersion:1,receivedCents:700}),200).receiptId;
    const neighborPickup=second+'/pickup-display', neighborBoard=neighborPickup+'/board';
    const neighborCode=check(await call('PUT',neighborPickup+'/receipts/'+neighborReceipt,cashier,{}),201).code;
    for(const lane of ['hot','cold']){
      check(await call('PUT',second+'/kitchen/'+lane+'/tickets/'+neighborDrawer+'/'+neighborOrder+'/action',manager,
        {action:'ready',revision:0,commandId:randomUUID()}),200);
    }
    assert.deepEqual(check(await call('GET',neighborBoard,cashier),200),{ready:[neighborCode]});
    await db.execute(sql`UPDATE food_register_pickup_display SET admitted_at=statement_timestamp()-interval '5 hours'
      WHERE tenant_id=${t} AND station_id=${stationTwo} AND receipt_id=${neighborReceipt}`);
    assert.deepEqual(check(await call('GET',neighborBoard,cashier),200),{ready:[]});
    check(await call('PUT',neighborPickup+'/receipts/'+neighborReceipt+'?current=1',cashier,{}),404);
    const neighborStatus=neighborPickup+'/entries/'+neighborCode;
    assert.deepEqual(check(await call('GET',neighborStatus,cashier),404),missingPickup);
    await db.execute(sql`UPDATE food_register_pickup_display SET admitted_at=statement_timestamp()
      WHERE tenant_id=${t} AND station_id=${stationTwo} AND receipt_id=${neighborReceipt}`);
    assert.deepEqual(check(await call('GET',neighborBoard,cashier),200),{ready:[neighborCode]});
    // Reproduce the stale-snapshot window with a disposable drawer holder. Wait
    // for the independently signed pickup request to really block in PostgreSQL,
    // then commit the exact row a one-cent native refund would have appended.
    let contestedPickup:ReturnType<typeof call>|undefined;
    await db.transaction(async tx=>{
      await tx.execute(sql`SELECT id FROM food_register_drawers WHERE tenant_id=${t} AND id=${neighborDrawer} FOR UPDATE`);
      contestedPickup=call('PUT',neighborPickup+'/entries/'+neighborCode,cashier,{action:'collected',commandId:randomUUID()});
      const deadline=Date.now()+5000;
      let waiting=false;
      while(Date.now()<deadline){
        const activity=(await db.execute<{waiting:boolean}>(sql`SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE 'SELECT d.id /* pickup_handoff_drawer_fence */%') AS waiting`)).rows[0];
        if(activity?.waiting){waiting=true;break;}
        await new Promise(resolve=>setTimeout(resolve,30));
      }
      assert.equal(waiting,true,'signed collection must wait on the synthetic drawer holder');
      await tx.execute(sql`INSERT INTO food_register_cash_refunds (tenant_id,drawer_id,receipt_id,operation_id,actor_id,amount_cents,reason)
        VALUES (${t},${neighborDrawer},${neighborReceipt},${randomUUID()}::uuid,${manager.id},1,'Synthetic pickup privacy check')`);
    });
    assert.ok(contestedPickup);
    assert.equal(check(await contestedPickup,409).code,'REGISTER_PICKUP_NOT_READY');
    assert.deepEqual(check(await call('GET',neighborStatus,cashier),404),missingPickup);
    check(await call('PUT',neighborPickup+'/receipts/'+neighborReceipt+'?current=1',cashier,{}),404);
    assert.deepEqual(check(await call('GET',neighborBoard,cashier),200),{ready:[]});
    assert.equal(check(await call('PUT',neighborPickup+'/entries/'+neighborCode,cashier,
      {action:'collected',commandId:randomUUID()}),409).code,'REGISTER_PICKUP_NOT_READY');
    check(await call('PUT',neighborPickup+'/entries/'+neighborCode,manager,
      {action:'dismissed',commandId:randomUUID()}),201);
    assert.deepEqual(check(await call('GET',neighborStatus,cashier),200),{state:'dismissed'});
    assert.equal(check(await call('GET',receipts+'?orderId='+orderId,cashier),200).receipts[0].id,receipt.id);
    assert.deepEqual(check(await call('GET',receipts+'?after='+receipt.id,cashier),200),{ receipts:[], nextCursor:null });
    const missing = check(await call('GET',receipts+'/'+randomUUID(),cashier),404);
    assert.deepEqual(check(await call('GET',receiptPath,coworker),404),missing);
    assert.deepEqual(check(await call('GET',receiptPath,outsider,undefined,outsider.currentTenantId),404),missing);
    assert.deepEqual(check(await call('GET','/drawers/'+race.find(r=>r.statusCode===201)?.json().id+'/receipts/'+receipt.id,cashier),404),missing);
    check(await call('GET',receipts,coworker),404);
    check(await call('GET',receipts+'?after='+randomUUID(),cashier),404);
    assert.deepEqual(check(await call('GET',orderBase,cashier),200),{orders:[],nextCursor:null});
    const paid = check(await call('GET',orderPath,cashier),200);
    assert.deepEqual(paid.quote,order.quote);
    assert.equal(paid.version,3);
    assert.equal(paid.remainingCents,0);
    const count = await db.execute(sql`SELECT count(*)::int AS count FROM food_register_orders WHERE tenant_id=${t} AND drawer_id=${d}`);
    assert.deepEqual(count.rows,[{ count:2 }]);
    const movements = '/drawers/'+d+'/movements';
    const payIn = { kind:'pay-in', amountCents:1000, reason:'Change from manager' };
    const drop = { kind:'drop', amountCents:2500, reason:'Moved to safe' };
    const moveId = randomUUID(), payInPath = movements+'/'+moveId, dropPath = movements+'/'+randomUUID();
    check(await call('PUT',payInPath,coworker,payIn),404);
    check(await call('PUT',payInPath,outsider,payIn,outsider.currentTenantId),404);
    check(await call('PUT',payInPath,cashier,{...payIn,amountCents:-1000}),400);
    check(await call('PUT',payInPath,cashier,{...payIn,expectedCents:5567}),400);
    const moves = await Promise.all([call('PUT',payInPath,cashier,payIn),call('PUT',payInPath,cashier,payIn)]);
    assert.deepEqual(moves.map(r=>r.statusCode).sort(),[200,201],moves[0].body);
    const sameMove = moves[0].json();
    assert.deepEqual(moves[1].json(),sameMove);
    assert.equal('expectedCents' in sameMove,false);
    check(await call('PUT',payInPath,cashier,{...payIn,amountCents:1001}),409);
    check(await call('PUT',dropPath,cashier,drop),201);
    check(await call('PUT',movements+'/'+randomUUID(),cashier,{...drop,kind:'pay-out',amountCents:50,reason:'Ice'}),201);
    const overdraft = check(await call('PUT',movements+'/'+randomUUID(),cashier,{...drop,amountCents:4018}),409);
    assert.equal(overdraft.code,'REGISTER_MOVEMENT_EXCEEDS_CASH');
    assert.equal('expectedCents' in overdraft,false);
    const listed = check(await call('GET',movements,manager),200);
    assert.equal(listed.movements.length,3);
    assert.equal('expectedCents' in listed,false);
    check(await call('GET',movements,coworker),404);
    const refundPath=receiptPath+'/cash-refunds', refundId=randomUUID(), refundUrl=refundPath+'/'+refundId;
    const refundInput={amountCents:200,reason:'Duplicate side was not served'};
    check(await call('PUT',refundUrl,cashier,refundInput),403);
    check(await call('PUT',refundUrl,coworker,refundInput),403);
    check(await call('PUT',refundUrl,manager,{...refundInput,amountCents:0}),400);
    check(await call('PUT',refundUrl,manager,{...refundInput,amountCents:568}),409);
    check(await call('PUT',refundUrl.replace(receipt.id,randomUUID()),manager,refundInput),404);
    check(await call('GET',refundPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('PUT',movements+'/'+randomUUID(),cashier,{...drop,amountCents:3900}),201);
    assert.equal(check(await call('PUT',refundUrl,manager,refundInput),409).code,'REGISTER_REFUND_EXCEEDS_DRAWER_CASH');
    check(await call('PUT',movements+'/'+randomUUID(),cashier,{...payIn,amountCents:3900}),201);
    const refundRace=await Promise.all([call('PUT',refundUrl,manager,refundInput),call('PUT',refundUrl,manager,refundInput)]);
    assert.deepEqual(refundRace.map(r=>r.statusCode).sort(),[200,201]);
    const refund=refundRace[0].json();
    assert.deepEqual(refundRace[1].json(),refund);
    assert.equal(refund.receiptId,receipt.id);
    assert.equal(refund.recordedBy,manager.id);
    assert.equal(refund.amountCents,200);
    assert.equal(refund.reason,refundInput.reason);
    assert.deepEqual(check(await call('GET',refundUrl,manager),200),refund);
    check(await call('GET',refundUrl,cashier),403);check(await call('GET',refundUrl,coworker),403);
    check(await call('GET',refundUrl,outsider,undefined,outsider.currentTenantId),404);check(await call('GET',refundUrl.replace(refundId,randomUUID()),manager),404);

    check(await call('PUT',refundUrl,manager,{...refundInput,reason:'Changed reason'}),409);
    assert.equal(check(await call('PUT',refundPath+'/'+randomUUID(),manager,{...refundInput,amountCents:368}),409).code,
      'REGISTER_REFUND_EXCEEDS_RECEIPT');
    assert.equal(check(await call('PUT',movements+'/'+randomUUID(),cashier,{...drop,amountCents:3818}),409).code,
      'REGISTER_MOVEMENT_EXCEEDS_CASH');
    const refunds=check(await call('GET',refundPath,cashier),200);
    assert.deepEqual(refunds,{refunds:[refund],totalRefundedCents:200,remainingRefundableCents:367,canRecord:false,nextCursor:null});
    assert.deepEqual(check(await call('GET',refundPath,manager),200),{...refunds,canRecord:true,splitEvidenceAvailable:true});
    await(async()=>{
      const split=spot+refundPath+'/'+refund.id+'/split-evidence',command=split+'/'+randomUUID();
      const initial=check(await call('GET',split,manager),200);
      assert.equal(initial.split,null);assert.equal(initial.allRefundCategories,null);
      const input={expectedRefundCents:200,itemsCents:180,taxCents:20,tipCents:0,
        sourceDate:refund.recordedAt.slice(0,10),sourceRef:'SYN-RETURN-12',evidenceConfirmed:true};
      assert.ok(initial.original.taxCents>=20);
      check(await call('GET',split,cashier),403);
      check(await call('PUT',command,outsider,input,outsider.currentTenantId),404);
      check(await call('PUT',command.replace(spot,second),manager,input),404);
      check(await call('PUT',command,manager,{...input,itemsCents:181}),409);
      assert.equal(check(await call('PUT',command,manager,{...input,itemsCents:0,taxCents:200}),409).code,'REFUND_SPLIT_EXCEEDS');
      assert.equal(check(await call('PUT',command,manager,{...input,itemsCents:179,tipCents:1}),409).code,'REFUND_SPLIT_EXCEEDS');
      check(await call('PUT',command,manager,{...input,sourceDate:'2000-01-01'}),409);
      const racing=await Promise.all([call('PUT',command,manager,input),call('PUT',command,manager,input)]);
      assert.deepEqual(racing.map(r=>r.statusCode).sort(),[200,201]);
      assert.deepEqual(racing[0].json(),racing[1].json());
      const got=check(await call('GET',split,manager),200);
      assert.deepEqual(got.allRefundCategories,{itemsCents:180,taxCents:20,tipCents:0});
      assert.equal(got.split.sourceRef,input.sourceRef);
      check(await call('PUT',command,manager,{...input,sourceRef:'SYN-RETURN-13'}),409);
      assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
      assert.deepEqual(check(await call('GET',refundPath,cashier),200),refunds);
    })();
    check(await call('GET',refundPath+'?after='+randomUUID(),manager),404);
    check(await call('GET',refundPath,coworker),404);
    assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
    check(await call('PUT',orderPath+'/void',manager,reason),409);
    const closeRace = await Promise.all([call('PUT',closePath,cashier,countInput),call('PUT',closePath,cashier,countInput)]);
    assert.deepEqual(closeRace.map(r=>r.statusCode).sort(),[200,201]);
    const closed = closeRace[0].json();
    assert.deepEqual(closeRace[1].json(),closed);
    assert.deepEqual(closed,{ drawerId:d, cashierId:cashier.id, closedAt:closed.closedAt,
      openingFloatCents:5000, appliedCashCents:567, movementNetCents:-1550, refundedCashCents:200, expectedCents:3817, countedCents:5550, varianceCents:1733 });
    assert.match(closed.closedAt,/Z$/);
    assert.deepEqual(check(await call('PUT',refundUrl,manager,refundInput),200),refund);
    assert.equal(check(await call('PUT',refundPath+'/'+randomUUID(),manager,refundInput),409).code,'REGISTER_DRAWER_CLOSED');
    assert.deepEqual(check(await call('GET',refundPath,manager),200),{...refunds,splitEvidenceAvailable:true});
    assert.deepEqual(check(await call('GET',refundUrl,manager),200),refund);
    assert.deepEqual(check(await call('PUT',payInPath,cashier,payIn),200),sameMove);
    assert.equal(check(await call('PUT',movements+'/'+randomUUID(),cashier,payIn),409).code,'REGISTER_DRAWER_CLOSED');
    check(await call('PUT',closePath,cashier,{countedCents:5551}),409);
    assert.deepEqual(check(await call('GET',closePath,manager),200),closed);
    check(await call('GET',closePath,coworker),404);
    assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
    const refused = check(await call('POST',orderPath+'/cash',cashier,
      {operationId:'after-close',expectedVersion:3,receivedCents:50}),409);
    assert.equal(refused.code,'REGISTER_DRAWER_CLOSED');
    const alreadyPosted = check(await call('POST',orderPath+'/cash',cashier,
      {operationId:'actual-checkout',expectedVersion:2,receivedCents:500}),200);
    assert.deepEqual(alreadyPosted,final);
    assert.deepEqual(check(await call('PUT',voidRoute,manager,reason),200),voided);
    const nextDrawer = check(await open(cashier,randomUUID(),4500),201).id;
    const history = spot+'/history', lookup = spot+'/receipt-lookup';
    const dayClose=history+'/daily-close?day='+closed.closedAt.slice(0,10);
    await(async()=>{
      check(await call('GET',dayClose,cashier),403);
      check(await call('GET',dayClose,coworker),403);
      check(await call('GET',dayClose,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',history+'/daily-close?day=2026-02-29',manager),400);
      const report=check(await call('GET',dayClose,manager),200);
      assert.equal(report.stationId,s);assert.equal(report.status,'sealed_only');
      assert.equal(report.start,closed.closedAt.slice(0,10)+'T00:00:00.000Z');
      assert.deepEqual(report.open.map((row:{drawerId:string})=>row.drawerId),[nextDrawer]);
      assert.deepEqual(report.sealed.map((row:{drawerId:string})=>row.drawerId),[d]);
      assert.equal(report.totals.expected,String(closed.expectedCents));
      assert.equal(report.totals.counted,String(closed.countedCents));
      assert.equal(report.totals.variance,String(closed.varianceCents));
      assert.equal(report.totals.refunds,String(closed.refundedCashCents));
      const localDay=new Date(Date.parse(closed.closedAt)-5*3600000).toISOString().slice(0,10);
      const localClose=check(await call('GET',history+'/daily-close?day='+localDay+'&timezone=Etc%2FGMT%2B5',manager),200);
      assert.equal(localClose.localDay,localDay);assert.equal(localClose.start,localDay+'T05:00:00.000Z');
      assert.deepEqual(localClose.sealed.map((r:{drawerId:string})=>r.drawerId),[d]);
      assert.equal(localClose.totals.expected,report.totals.expected);
      const dstClose=check(await call('GET',history+'/daily-close?day=2027-03-14&timezone=America%2FNew_York',manager),200);
      assert.equal(dstClose.start,'2027-03-14T05:00:00.000Z');assert.equal(dstClose.end,'2027-03-15T04:00:00.000Z');
      check(await call('GET',history+'/daily-close?day=2027-03-14&timezone=Invalid%2FZone',manager),400);
      const other=check(await call('GET',dayClose.replace(spot,second),manager),200);
      assert.ok(![...other.sealed,...other.open].some((row:{drawerId:string})=>[d,nextDrawer].includes(row.drawerId)));
      try{
        await db.execute(sql`UPDATE food_register_closes SET movement_net_cents=movement_net_cents+1 WHERE tenant_id=${t} AND drawer_id=${d}`);
        const bad=check(await call('GET',dayClose,manager),200);
        assert.equal(bad.status,'unverified_drawers');
        assert.deepEqual(bad.unverified.map((row:{drawerId:string})=>row.drawerId),[d]);assert.equal(bad.totals,null);
      }finally{await db.execute(sql`UPDATE food_register_closes SET movement_net_cents=${closed.movementNetCents} WHERE tenant_id=${t} AND drawer_id=${d}`);}
    })();
    await(async()=>{
      const path=history+'/'+d+'/void-review',target=path+'/'+voided.orderId+'/'+randomUUID();
      const report=check(await call('GET',path,cashier),200);
      const source=report.entries.find((row:{id:string})=>row.id===voided.orderId);
      assert.equal(source.reason,null);assert.equal(source.basis,null);assert.equal(source.canReview,false);
      const original=check(await call('GET',path,manager),200).entries.find((row:{id:string})=>row.id===voided.orderId);
      assert.equal(original.reason,reason.reason);
      assert.equal(report.entries.some((row:{id:string})=>row.id===orderId),false);
      const input={basis:original.basis,outcome:'confirmed_unpaid',sourceRef:'SYN-VOID-01',internalOnly:true};
      check(await call('PUT',target,cashier,input),403);
      check(await call('PUT',target,manager,input),403);
      check(await call('GET',path,coworker),404);
      check(await call('GET',path,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',second+'/history/'+d+'/void-review',manager),404);
      check(await call('GET',history+'/'+nextDrawer+'/void-review',manager),404);
      await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(eq(tenantUserModuleAccess.userId,coworker.id));
      try{
        check(await call('PUT',target,coworker,{...input,basis:'a'.repeat(64)}),409);
        check(await call('PUT',path+'/'+orderId+'/'+randomUUID(),coworker,input),404);
        const race=await Promise.all([call('PUT',target,coworker,input),call('PUT',target,coworker,input)]);
        assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);
        const saved=race[0].json();
        assert.deepEqual(race[1].json(),saved);
        assert.deepEqual(check(await call('GET',path,cashier),200).entries.find((row:{id:string})=>row.id===voided.orderId).review,{...saved,basis:null,sourceRef:null});
        check(await call('PUT',target,coworker,{...input,sourceRef:'SYN-VOID-02'}),409);
        assert.deepEqual(check(await call('PUT',voidRoute,manager,reason),200),voided);
        assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
      }finally{await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(eq(tenantUserModuleAccess.userId,coworker.id));}
    })();
    await(async()=>{
      const safe=history+'/'+d+'/safe-drops';
      const handoff=safe+'/handoff-summary';
      const proof=(seen:number,cents:number)=>({
        drawerId:d,sealedAt:closed.closedAt,recordedDrops:2,receivedDrops:seen,waitingDrops:2-seen,
        recordedCents:6400,receivedCents:cents,waitingCents:6400-cents,
      });
      check(await call('GET',handoff,cashier),403);
      check(await call('GET',handoff,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',handoff.replace(spot,second),manager),404);
      check(await call('GET',handoff.replace(d,nextDrawer),manager),404);
      check(await call('GET',handoff+'?movementId='+randomUUID(),manager),400);
      assert.deepEqual(check(await call('GET',handoff,manager),200),proof(0,0));
      const before=check(await call('GET',safe,cashier),200);
      const movement=before.drops.find((row:{amountCents:number})=>row.amountCents===2500);
      assert.ok(movement&&!movement.canAccept&&!movement.evidence);
      assert.equal('actor' in movement,false);
      const source={amountCents:2500,movedAt:movement.movedAt,sourceRef:'SYN-DROP-01',independentlyReceived:true};
      const op=safe+'/'+movement.id+'/'+randomUUID();
      check(await call('PUT',op,cashier,source),403);
      check(await call('PUT',op,outsider,source,outsider.currentTenantId),404);
      check(await call('GET',safe,coworker),404);
      check(await call('GET',second+'/history/'+d+'/safe-drops',manager),404);
      check(await call('GET',history+'/'+nextDrawer+'/safe-drops',manager),404);
      check(await call('PUT',safe+'/'+moveId+'/'+randomUUID(),manager,source),404);
      check(await call('PUT',op,manager,{...source,amountCents:2499}),409);
      const originalCommand=op.split('/').at(-1);
      const commandBasis={actorId:manager.id,stationId:s,drawerId:d,movementId:movement.id,commandId:originalCommand,amountCents:source.amountCents,movedAt:source.movedAt};
      assert.deepEqual(check(await call('GET',op,manager),200),{...commandBasis,state:'absent',evidence:null});
      check(await call('GET',op,cashier),404);
      check(await call('PUT',op,manager,{...source,expectedActorId:cashier.id}),404);
      const done=await Promise.all([call('PUT',op,manager,source),call('PUT',op,manager,source)]);
      assert.deepEqual(done.map(r=>r.statusCode).sort(),[200,201]);
      const accepted=done[0].json();
      assert.deepEqual(done[1].json(),accepted);
      assert.equal(accepted.sourceRef,source.sourceRef);
      assert.deepEqual(check(await call('GET',op,manager),200),{...commandBasis,state:'matched',evidence:accepted});
      check(await call('GET',safe+'/'+movement.id+'/'+randomUUID(),manager),409);
      check(await call('GET',op,outsider,undefined,outsider.currentTenantId),404);
      check(await call('PUT',op,manager,{...source,sourceRef:'SYN-DROP-02'}),409);
      assert.deepEqual(check(await call('GET',safe,cashier),200).drops.find((row:{id:string})=>row.id===movement.id).evidence,accepted);
      const refreshed=await call('GET',handoff,manager);
      assert.match(String(refreshed.headers['cache-control']),/no-store/);
      assert.deepEqual(check(refreshed,200),proof(1,2500));
      assert.equal(refreshed.body.includes(source.sourceRef),false);
      assert.equal(refreshed.body.includes(cashier.id),false);
      try{
        await db.execute(sql`UPDATE food_safe_drop_receipts SET amount_cents=2499 WHERE tenant_id=${t}
          AND drawer_id=${d} AND movement_id=${movement.id}`);
        const invalid=check(await call('GET',handoff,manager),409);
        assert.equal(invalid.code,'DROP_BASIS_CHANGED');
        assert.equal(Object.hasOwn(invalid,'receivedCents'),false);
      }finally{
        await db.execute(sql`UPDATE food_safe_drop_receipts SET amount_cents=2500 WHERE tenant_id=${t}
          AND drawer_id=${d} AND movement_id=${movement.id}`);
      }
      assert.deepEqual(check(await call('GET',handoff,manager),200),proof(1,2500));
      assert.deepEqual(check(await call('GET',closePath,manager),200),closed);
      assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
    })();
    await (async()=>{
      const audit=history+'/'+d+'/discrepancy',reviewPath=audit+'/'+randomUUID();
      const original=check(await call('GET',audit,manager),200);
      assert.equal(original.operator.id,cashier.id);
      assert.equal(original.close.expectedCents,String(closed.expectedCents));
      assert.equal(original.close.countedCents,closed.countedCents);
      assert.equal(original.close.varianceCents,String(closed.varianceCents));
      assert.equal(original.nonzero,true);
      assert.equal(original.canReview,true);
      assert.deepEqual(original.reviews,[]);
      const own=check(await call('GET',audit,cashier),200);
      assert.equal(own.canReview,false);
      assert.equal(own.basisDigest,original.basisDigest);
      check(await call('GET',audit,coworker),404);
      check(await call('GET',audit,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',second+'/history/'+d+'/discrepancy',manager),404);
      check(await call('GET',history+'/'+nextDrawer+'/discrepancy',manager),404);
      const command={revision:0,basisDigest:original.basisDigest,outcome:'followup_required',reason:'Count deviation requires second review',
        sourceRef:'INTERNAL-TILL-42',reviewed:true};
      check(await call('PUT',reviewPath,cashier,command),403);
      check(await call('PUT',reviewPath,manager,{...command,basisDigest:'0'.repeat(64)}),409);
      check(await call('PUT',reviewPath,manager,{...command,varianceCents:0}),400);
      const auditRace=await Promise.all([call('PUT',reviewPath,manager,command),call('PUT',reviewPath,manager,command)]);
      assert.deepEqual(auditRace.map(response=>response.statusCode).sort(),[200,201]);
      const firstAudit=auditRace[0].json();
      assert.deepEqual(firstAudit,auditRace[1].json());
      assert.deepEqual(firstAudit.frozenClose,original.close);
      assert.equal(firstAudit.cashierId,cashier.id); assert.equal(firstAudit.reviewedBy,manager.id);
      check(await call('PUT',reviewPath,manager,{...command,sourceRef:'CHANGED'}),409);
      check(await call('PUT',audit+'/'+randomUUID(),manager,command),409);
      check(await call('PUT',audit+'/'+randomUUID(),manager,{...command,revision:1,outcome:'explained',reason:'Verified internal count log'}),201);
      const trail=check(await call('GET',audit,cashier),200);
      assert.deepEqual(trail.reviews.map((entry:{revision:number;outcome:string})=>[entry.revision,entry.outcome]),
        [[2,'explained'],[1,'followup_required']]);
      assert.equal(trail.close.varianceCents,String(closed.varianceCents));
      assert.deepEqual(check(await call('GET',closePath,cashier),200),closed);
      assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
      assert.deepEqual(check(await call('PUT',reviewPath,manager,command),200),firstAudit);
    })();
    check(await call('GET',repeatPath,cashier),404);
    const historyResult = { shifts:[{ ...closed, openedAt:session.openedAt }], nextCursor:null };
    for(const authorized of [cashier,manager]){
      const matched=check(await call('GET',receipts+'?orderId='+orderId,authorized),200).receipts;
      assert.equal(matched.length,1);
      assert.deepEqual([matched[0].id,matched[0].drawerId,matched[0].stationId,matched[0].totalCents],
        [receipt.id,d,s,receipt.totalCents]);
      assert.deepEqual(check(await call('GET',spot+'/receipt-lookup?receiptId='+receipt.id+'&cashRefund=1',authorized),200).receipt,receipt);
    }
    check(await call('GET',receipts,coworker),404);
    check(await call('GET',second+'/receipt-lookup?receiptId='+receipt.id+'&cashRefund=1',manager),404);
    check(await call('GET',receipts,outsider,undefined,outsider.currentTenantId),404);
    assert.deepEqual(check(await call('GET',history,cashier),200),historyResult);
    assert.deepEqual(check(await call('GET',history,manager),200),historyResult);
    assert.deepEqual(check(await call('GET',history+'?after='+d,cashier),200),{shifts:[],nextCursor:null});
    check(await call('GET',history+'?after='+nextDrawer,manager),404);
    check(await call('GET',history,coworker),404);
    check(await call('GET',history,outsider,undefined,outsider.currentTenantId),404);
    const exportPath=history+'/'+d+'/close-export';
    await(async()=>{
      const path='/drawers/'+d+'/receipts/'+receipt.id+'/cash-refunds/'+refund.id+'/acknowledgment';
      const ack=spot+path;
      const expected={stationId:s,drawerId:d,receiptId:receipt.id,refundId:refund.id,currency:'USD',amountCents:200,
        originalTotalCents:567,recordedAt:refund.recordedAt,issuedAt:receipt.issuedAt};
      assert.deepEqual(check(await call('GET',ack,cashier),200),expected);
      assert.deepEqual(check(await call('GET',ack,manager),200),expected);
      check(await call('GET',ack,coworker),404);
      check(await call('GET',ack,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',second+path,manager),404);
      check(await call('GET',ack.replace(receipt.id,randomUUID()),manager),404);
      check(await call('GET',ack.replace(refund.id,randomUUID()),manager),404);
      assert.equal(check(await call('GET',ack+'?include=reason',manager),400).code,'REGISTER_INVALID_REFUND');
      const frozen=(await db.execute<{quote:unknown}>(sql`SELECT receipt_quote AS quote FROM food_register_cash_postings
        WHERE tenant_id=${t} AND drawer_id=${d} AND receipt_id=${receipt.id}`)).rows[0].quote;
      try{
        await db.execute(sql`UPDATE food_register_cash_postings SET receipt_quote=jsonb_set(receipt_quote,'{totalCents}','566')
          WHERE tenant_id=${t} AND drawer_id=${d} AND receipt_id=${receipt.id}`);
        assert.equal(check(await call('GET',ack,manager),404).code,'REGISTER_REFUND_ACK_UNAVAILABLE');
      }finally{await db.execute(sql`UPDATE food_register_cash_postings SET receipt_quote=${JSON.stringify(frozen)}::jsonb
        WHERE tenant_id=${t} AND drawer_id=${d} AND receipt_id=${receipt.id}`);}
      assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
    })();
    const exported={stationId:s,drawerId:d,openedAt:session.openedAt,closedAt:closed.closedAt,
      openingFloatCents:closed.openingFloatCents,appliedCashCents:closed.appliedCashCents,movementNetCents:closed.movementNetCents,
      refundedCashCents:closed.refundedCashCents,expectedCents:closed.expectedCents,countedCents:closed.countedCents,varianceCents:closed.varianceCents};
    for(const actor of [cashier,manager]){
      const response=await call('GET',exportPath,actor);
      assert.deepEqual(check(response,200),exported);
      assert.match(String(response.headers['cache-control']),/no-store/);
    }
    check(await call('GET',exportPath,coworker),404);
    check(await call('GET',exportPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',second+'/history/'+d+'/close-export',manager),404);
    check(await call('GET',history+'/'+nextDrawer+'/close-export',manager),404);
    check(await call('GET',exportPath+'?drawerId='+nextDrawer,manager),400);
    for (const [field,value] of [['receiptId',receipt.id],['orderId',orderId]]) {
      const receiptWithStatus={receipt,cashRefund:{status:'partial',refundedCents:200,recordedCashAfterRefundsCents:367}};
      for(const viewer of [cashier,manager]){
        const legacy=await call('GET',lookup+'?'+field+'='+value,viewer);
        assert.deepEqual(check(legacy,200),receipt,'existing station receipt response is unchanged');
        const response=await call('GET',lookup+'?'+field+'='+value+'&cashRefund=1',viewer);
        assert.deepEqual(check(response,200),receiptWithStatus);
        assert.match(String(response.headers['cache-control']),/no-store/);
      }
      for(const suffix of ['', '&cashRefund=1']){
        check(await call('GET',lookup+'?'+field+'='+value+suffix,coworker),404);
        check(await call('GET',lookup+'?'+field+'='+value+suffix,outsider,undefined,outsider.currentTenantId),404);
        check(await call('GET',second+'/receipt-lookup?'+field+'='+value+suffix,manager),404);
      }
      check(await call('GET',lookup+'?'+field+'='+value+'&cashRefund=0',manager),400);
    }
    check(await call('GET',lookup+'?receiptId='+receipt.id+'&orderId='+orderId,cashier),400);
    const auditPath = (stationPath: string, drawer:string) => stationPath+'/history/'+drawer+'/movements';
    const audit = auditPath(spot,d);
    const auditItems = check(await call('GET',audit,manager),200);
    assert.equal(auditItems.nextCursor,null);
    assert.deepEqual(auditItems.movements.map((movement: {kind:string})=>movement.kind),['pay-in','drop','pay-out','drop','pay-in']);
    assert.ok(auditItems.movements.every((movement: {actorName:string;actorId:string;movedAt:string})=>
      movement.actorId===cashier.id && movement.actorName.length>0 && /Z$/.test(movement.movedAt)));
    assert.ok(auditItems.movements.every((movement:Record<string,unknown>)=>!('expectedCents' in movement) && !('email' in movement)));
    assert.deepEqual(check(await call('GET',audit+'?after='+moveId,manager),200).movements,
      auditItems.movements.slice(1));
    check(await call('GET',audit+'?after='+randomUUID(),manager),404);
    check(await call('GET',audit,cashier),404);
    check(await call('GET',audit,coworker),404);
    check(await call('GET',audit,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',auditPath(second,d),manager),404);
    check(await call('GET',auditPath(spot,nextDrawer),manager),404);
    {
      const nativeDrops=auditItems.movements.filter((movement:{kind:string})=>movement.kind==='drop');
      assert.equal(nativeDrops.length,2);
      const target=nativeDrops[1],dropsPath=spot+'/history/'+d+'/safe-drops',exactDrop=dropsPath+'?movementId='+target.id;
      const list=check(await call('GET',dropsPath,manager),200);
      assert.equal(list.drops.length,2);
      const exact=await call('GET',exactDrop,manager);
      assert.match(String(exact.headers['cache-control']),/no-store/);
      assert.deepEqual(check(exact,200),{drops:list.drops.filter((entry:{id:string})=>entry.id===target.id),nextCursor:null});
      assert.deepEqual(check(await call('GET',exactDrop,cashier),200),{drops:[{
        id:target.id,amountCents:target.amountCents,movedAt:target.movedAt,evidence:null,canAccept:false,
      }],nextCursor:null});
      check(await call('GET',exactDrop+'&after='+nativeDrops[0].id,manager),400);
      check(await call('GET',dropsPath+'?movementId='+moveId,manager),404);
      check(await call('GET',exactDrop,coworker),404);
      check(await call('GET',exactDrop,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',second+'/history/'+d+'/safe-drops?movementId='+target.id,manager),404);
      check(await call('GET',dropsPath+'?movementId='+randomUUID(),manager),404);
    }
    await(async()=>{
      const suffix=receipt.id.slice(-6).toLowerCase(),original='/drawers/'+d+'/receipts/sealed-'+suffix;
      const exact=await call('GET',original,cashier);
      assert.match(String(exact.headers['cache-control']),/no-store/);
      assert.deepEqual(check(exact,200),receipt);
      assert.deepEqual(check(await call('GET',original,manager),200),receipt);
      check(await call('GET',original+'x',cashier),400);
      const notFound=check(await call('GET',original.replace(suffix,suffix==='000000'?'ffffff':'000000'),cashier),404);
      assert.deepEqual(check(await call('GET',original,coworker),404),notFound);
      assert.deepEqual(check(await call('GET',original,outsider,undefined,outsider.currentTenantId),404),notFound);
      check(await call('PUT',original+'/cash-refunds/'+randomUUID(),manager,refundInput),400);

      try{
        await db.execute(sql`UPDATE food_register_closes SET closed_at=closed_at+interval '1 millisecond' WHERE tenant_id=${t} AND drawer_id=${d}`);
        assert.deepEqual(check(await call('GET',original,cashier),404),notFound);
      }finally{
        await db.execute(sql`UPDATE food_register_closes c SET closed_at=d.closed_at FROM food_register_drawers d
          WHERE c.tenant_id=${t} AND c.drawer_id=${d} AND d.tenant_id=c.tenant_id AND d.id=c.drawer_id`);
      }

      // Synthetic, disposable collision only: two shape-valid immutable
      // originals in the same history with identical printed suffixes.
      const duplicateOrder=randomUUID(), duplicateReceipt=randomUUID().slice(0,-6)+suffix;
      try{
        await db.execute(sql`INSERT INTO food_register_orders
          (tenant_id,drawer_id,id,total_cents,remaining_cents,version,quote,station_id,menu_id,create_request)
          SELECT tenant_id,drawer_id,${duplicateOrder},total_cents,remaining_cents,version,quote,station_id,menu_id,create_request
          FROM food_register_orders WHERE tenant_id=${t} AND drawer_id=${d} AND id=${receipt.orderId}`);
        const copied=await db.execute(sql`INSERT INTO food_register_cash_postings
          (tenant_id,drawer_id,order_id,operation_id,actor_id,expected_version,received_cents,applied_cents,remaining_cents,receipt_id,receipt_quote,posted_at)
          SELECT tenant_id,drawer_id,${duplicateOrder},operation_id,actor_id,expected_version,received_cents,applied_cents,remaining_cents,
          ${duplicateReceipt},receipt_quote,posted_at FROM food_register_cash_postings
          WHERE tenant_id=${t} AND drawer_id=${d} AND receipt_id=${receipt.id} RETURNING receipt_id`);
        assert.deepEqual(copied.rows,[{receipt_id:duplicateReceipt}]);
        const collision=await call('GET',original,cashier);
        assert.deepEqual(check(collision,404),notFound);
        assert.equal(collision.body.includes(duplicateReceipt)||collision.body.includes(receipt.id),false);
        assert.deepEqual(check(await call('GET',receiptPath,cashier),200),receipt);
      }finally{
        await db.execute(sql`DELETE FROM food_register_cash_postings WHERE tenant_id=${t} AND drawer_id=${d} AND order_id=${duplicateOrder}`);
        await db.execute(sql`DELETE FROM food_register_orders WHERE tenant_id=${t} AND drawer_id=${d} AND id=${duplicateOrder}`);
      }
      assert.deepEqual(check(await call('GET',original,cashier),200),receipt);
      assert.deepEqual(check(await call('GET',closePath,manager),200),closed);
    })();
    const contestedId = randomUUID(), contested = '/drawers/'+nextDrawer+'/orders/'+contestedId;
    check(await call('PUT',contested,cashier,{...orderInput,expectedMenuId:next}),201);
    const [voidAttempt,cashAttempt] = await Promise.all([
      call('PUT',contested+'/void',cashier,reason),
      call('POST',contested+'/cash',cashier,{operationId:'void-versus-pay',expectedVersion:1,receivedCents:700}),
    ]);
    const state = check(await call('GET',contested,cashier),200);
    if (voidAttempt.statusCode === 201) {
      check(voidAttempt,201);
      assert.equal(check(cashAttempt,409).code,'REGISTER_ORDER_VOIDED');
      assert.ok(state.voidedAt);
      assert.ok(state.remainingCents > 0);
    } else {
      assert.equal(check(voidAttempt,409).code,'REGISTER_VERSION_CONFLICT');
      assert.ok(check(cashAttempt,200).receiptId);
      assert.equal(state.voidedAt,null);
      assert.equal(state.remainingCents,0);
    }
    const nextBase = '/drawers/'+nextDrawer;
    const [lastMovement,nextClose] = await Promise.all([
      call('PUT',nextBase+'/movements/'+randomUUID(),cashier,payIn),
      call('PUT',nextBase+'/close',cashier,{countedCents:4500}),
    ]);
    const recorded = check(nextClose,201);
    if (lastMovement.statusCode === 201) check(lastMovement,201);
    else assert.equal(check(lastMovement,409).code,'REGISTER_DRAWER_CLOSED');
    assert.equal(recorded.movementNetCents,lastMovement.statusCode === 201 ? 1000 : 0);
    assert.equal(recorded.expectedCents,4500+recorded.appliedCashCents+recorded.movementNetCents);
    assert.equal(recorded.varianceCents,4500-recorded.expectedCents);
    if(recorded.closedAt.slice(0,10)===closed.closedAt.slice(0,10)){
      const rollup=check(await call('GET',dayClose,manager),200);
      assert.deepEqual(rollup.sealed.map((row:{drawerId:string})=>row.drawerId),[d,nextDrawer]);
      assert.deepEqual(rollup.open,[]);
      assert.equal(rollup.totals.counted,String(closed.countedCents+recorded.countedCents));
      assert.equal(rollup.totals.expected,String(closed.expectedCents+recorded.expectedCents));
      assert.equal(rollup.totals.variance,String(closed.varianceCents+recorded.varianceCents));
    }
    const { enrollOfflineDrawer, offlineEnrollmentMessage } =
      await import('../src/lib/industry/food-register-offline.js');

    const offlineDrawer=check(await open(cashier,randomUUID(),2500),201).id;
    const offlineScope={tenant:t,actor:cashier.id,drawer:offlineDrawer};
    const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    function enrollment(grantId:string,scope=offlineScope,device={privateKey,publicKey}) {
      const command={grantId,expectedMenuId:next,devicePublicKey:device.publicKey.export({type:'spki',format:'der'}).toString('base64url')};
      return {...command,signature:sign('sha256',offlineEnrollmentMessage(scope,command),
        {key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')};
    }
    const request=enrollment(randomUUID());
    await assert.rejects(enrollOfflineDrawer(offlineScope,request),{code:'REGISTER_OFFLINE_UNAVAILABLE'});
    process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID=t;
    try {
      await assert.rejects(enrollOfflineDrawer({...offlineScope,tenant:outsider.currentTenantId},request),{code:'REGISTER_OFFLINE_UNAVAILABLE'});
      const invalidSignature=Buffer.alloc(64).toString('base64url');
      await assert.rejects(enrollOfflineDrawer(offlineScope,{...request,signature:invalidSignature}),{code:'REGISTER_OFFLINE_DEVICE_PROOF'});
      const url='/drawers/'+offlineDrawer, clientOrder={...orderInput,expectedMenuId:next,lines:orderInput.lines.slice(0,1)};
      const setupPath=url+'/offline/setup';
      assert.equal((await app.inject({method:'GET',url:base+setupPath})).statusCode,401);
      check(await call('GET',setupPath,coworker),404);
      check(await call('GET',setupPath,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',setupPath+'?other=true',cashier),400);
      assert.deepEqual(check(await call('GET',setupPath,cashier),200),
        {...offlineScope,station:s,menu:next});
      const salsaFlag=spot+'/availability/salsa';
      check(await call('PUT',salsaFlag,manager,{expectedMenuId:next,soldOut:true,revision:0,commandId:randomUUID()}),200);
      await assert.rejects(enrollOfflineDrawer({...offlineScope,actor:coworker.id},request),{code:'REGISTER_OFFLINE_DEVICE_PROOF'});
      await assert.rejects(enrollOfflineDrawer({...offlineScope,actor:coworker.id},enrollment(randomUUID(),{...offlineScope,actor:coworker.id})),
        {code:'REGISTER_OFFLINE_UNAVAILABLE'});
      const held=url+'/orders/'+randomUUID();
      check(await call('PUT',held,cashier,clientOrder),201);
      await assert.rejects(enrollOfflineDrawer(offlineScope,request),{code:'REGISTER_DRAWER_ORDERS_PENDING'});
      assert.equal(check(await call('GET',setupPath,cashier),409).code,'REGISTER_DRAWER_ORDERS_PENDING');
      check(await call('PUT',held+'/void',cashier,reason),201);
      const partial=url+'/orders/'+randomUUID();
      check(await call('PUT',partial,cashier,clientOrder),201);
      assert.ok(check(await call('POST',partial+'/cash',cashier,{operationId:'partial-offline',expectedVersion:1,receivedCents:200}),200).remainingCents);
      await assert.rejects(enrollOfflineDrawer(offlineScope,request),{code:'REGISTER_DRAWER_ORDERS_PENDING'});
      const finalCash={operationId:'finish-offline',expectedVersion:2,receivedCents:500};
      const finalPayment=check(await call('POST',partial+'/cash',cashier,finalCash),200);
      assert.ok(finalPayment.receiptId);
      check(await call('GET',url+'/receipts/sealed-'+finalPayment.receiptId.slice(-6),cashier),404);
      const racedOrder=url+'/orders/'+randomUUID();
      const raced=await Promise.allSettled([
        enrollOfflineDrawer(offlineScope,request),
        call('PUT',racedOrder,cashier,clientOrder),
      ] as const);
      const result=raced[1];
      assert.equal(result.status,'fulfilled');
      if (raced[0].status==='rejected') {
        assert.equal(raced[0].reason.code,'REGISTER_DRAWER_ORDERS_PENDING');
        check(result.value,201);
        check(await call('PUT',racedOrder+'/void',cashier,reason),201);
      } else assert.equal(check(result.value,409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      const enrollPath=url+'/offline/enrollment';
      const unauthenticated=await app.inject({method:'PUT',url:base+enrollPath,payload:request});
      assert.equal(unauthenticated.statusCode,401);
      assert.equal(unauthenticated.headers['cache-control'],'no-store');
      check(await call('PUT',enrollPath+'?token=no',cashier,request),400);
      check(await call('PUT',enrollPath,outsider,request,outsider.currentTenantId),404);
      check(await call('PUT',enrollPath,coworker,enrollment(randomUUID(),{...offlineScope,actor:coworker.id})),404);
      const grant=check(await call('PUT',enrollPath,cashier,request),200);
      assert.equal(check(await call('GET',setupPath,cashier),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      const forbiddenDiscount=check(await call('PUT',partial+'/discount/'+randomUUID(),manager,
        {amountCents:20,expectedVersion:3,reason:'Offline drawer fixture'}),409);
      assert.equal(forbiddenDiscount.code,'REGISTER_DISCOUNT_OFFLINE_PENDING');
      assert.deepEqual(check(await call('PUT',enrollPath,cashier,request),200),grant);
      assert.deepEqual(await enrollOfflineDrawer(offlineScope,request),grant);
      assert.equal(grant.menuId,next);
      assert.equal(grant.stationId,s);
      assert.deepEqual(grant.definition,check(await call('GET',menus+'active',cashier),200).definition);
      assert.deepEqual(grant.soldOutItemIds,['salsa']);
      const otherDevice=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
      const changed={...request,devicePublicKey:otherDevice.publicKey.export({type:'spki',format:'der'}).toString('base64url')};
      const changedSignature=sign('sha256',offlineEnrollmentMessage(offlineScope,changed),
        {key:otherDevice.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
      await assert.rejects(enrollOfflineDrawer(offlineScope,{...changed,signature:changedSignature}),{code:'REGISTER_OFFLINE_GRANT_CONFLICT'});
      assert.ok(check(await call('PUT',held,cashier,clientOrder),200).voidedAt);
      assert.equal(check(await call('POST',partial+'/cash',cashier,finalCash),200).receiptId,finalPayment.receiptId);
      await assert.rejects(enrollOfflineDrawer(offlineScope,enrollment(randomUUID())),{code:'REGISTER_DRAWER_OFFLINE_PENDING'});
      // A fresh launcher has neither the original key nor the local journal.
      const freshLauncher=enrollment(randomUUID(),offlineScope,otherDevice);
      assert.equal(check(await call('PUT',enrollPath,cashier,freshLauncher),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      assert.equal(check(await call('PUT',url+'/close',cashier,{countedCents:2500}),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      assert.equal(check(await call('PUT',url+'/movements/'+randomUUID(),cashier,payIn),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      assert.equal(check(await call('PUT',availability,manager,{...restock,revision:2,soldOut:true,commandId:randomUUID()}),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      await db.execute(sql`UPDATE food_register_offline_grants SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour'
        WHERE tenant_id=${t} AND drawer_id=${offlineDrawer}`);
      assert.equal(check(await call('PUT',url+'/orders/'+randomUUID(),cashier,clientOrder),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      assert.equal(check(await call('PUT',url+'/close',cashier,{countedCents:2500}),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      assert.equal(await app.inject({method:'PUT',url:base+url+'/offline/'+request.grantId}).then(r=>r.statusCode),404);
      const { offlineCashMessage, reconcileOfflineCash } =
        await import('../src/lib/industry/food-register-offline-cash.js');
      const quoteCents = finalPayment.appliedCents + 200;
      const { quoteRegisterMenuSelection }=await import('@operatoros/sdk/food-register-pricing');
      assert.equal(quoteRegisterMenuSelection(grant.definition,clientOrder).totalCents,quoteCents);
      const recoveryLines=[...clientOrder.lines,{...clientOrder.lines[0],itemId:'hot-taco'}];
      const recoveryCents=quoteRegisterMenuSelection(grant.definition,{...clientOrder,lines:recoveryLines}).totalCents;
      const sale = {orderId:randomUUID(),receivedCents:recoveryCents+133,expectedTotalCents:recoveryCents,
        tipCents:clientOrder.tipCents,lines:recoveryLines};
      const batch = {grantId:request.grantId,menuId:next,complete:true as const,sales:[sale]};
      const signed = (body= batch,key=privateKey) => ({...body,signature:sign('sha256',
        offlineCashMessage(offlineScope,body),{key,dsaEncoding:'ieee-p1363'}).toString('base64url')});
      await assert.rejects(reconcileOfflineCash(offlineScope,signed(batch,otherDevice.privateKey)),{code:'REGISTER_OFFLINE_DEVICE_PROOF'});
      await assert.rejects(reconcileOfflineCash(offlineScope,signed({...batch,sales:[sale,sale]})),
        {code:'REGISTER_OFFLINE_BATCH_INVALID'});
      await assert.rejects(reconcileOfflineCash(offlineScope,signed({...batch,sales:[{...sale,lines:[orderInput.lines[1]]}]})),
        {code:'REGISTER_OFFLINE_BATCH_INVALID'});
      await assert.rejects(reconcileOfflineCash({...offlineScope,actor:coworker.id},signed()),
        {code:'REGISTER_OFFLINE_UNAVAILABLE'});
      const badLate={...sale,orderId:randomUUID(),receivedCents:1};
      await assert.rejects(reconcileOfflineCash(offlineScope,signed({...batch,sales:[sale,badLate]})),
        {code:'REGISTER_OFFLINE_TOTAL_MISMATCH'});
      for (const table of ['food_register_orders','food_register_cash_postings','food_register_kitchen_tickets']) {
        const idColumn=table==='food_register_orders'?'id':'order_id';
        const result=await db.execute(sql`SELECT 1 FROM ${sql.identifier(table)}
          WHERE tenant_id=${t} AND drawer_id=${offlineDrawer} AND ${sql.identifier(idColumn)}=${sale.orderId}`);
        assert.equal(result.rows.length,0);
      }
      assert.equal(check(await call('PUT',url+'/close',cashier,{countedCents:2500}),409).code,'REGISTER_DRAWER_OFFLINE_PENDING');
      const syncPath=url+'/offline/cash';
      check(await call('PUT',syncPath,cashier,signed(batch,otherDevice.privateKey)),403);
      check(await call('PUT',syncPath,outsider,signed(),outsider.currentTenantId),404);
      check(await call('PUT',syncPath,cashier,{...signed(),unused:'x'.repeat(140000)}),413);
      // Discard the accepted response and ask again through the same surface.
      const discarded=await call('PUT',syncPath,cashier,signed());
      assert.equal(discarded.statusCode,200);
      const [posted,retried]=(await Promise.all([
        call('PUT',syncPath,cashier,signed()),call('PUT',syncPath,cashier,signed()),
      ])).map(reply=>check(reply,200));
      assert.deepEqual(posted,retried);
      assert.equal(posted.sales[0].changeCents,133);
      const receiptId=posted.sales[0].receiptId;
      assert.ok(receiptId);
      const offlineUsage=check(await call('GET',stock+'/sale-usage',manager),200).entries.find((e:{receiptId:string})=>e.receiptId===receiptId);
      assert.equal(offlineUsage.status,'offline_untracked');
      check(await call('PUT',pickup+'/receipts/'+receiptId,cashier,{}),404);
      assert.deepEqual(check(await call('GET',board,cashier),200),{ready:[]});
      const rows=await db.execute(sql`SELECT 1 FROM food_register_cash_postings WHERE tenant_id=${t}
        AND drawer_id=${offlineDrawer} AND order_id=${sale.orderId} AND receipt_id=${receiptId}`);
      assert.equal(rows.rows.length,1);
      const prep=await db.execute(sql`SELECT lane FROM food_register_kitchen_tickets
        WHERE tenant_id=${t} AND drawer_id=${offlineDrawer} AND order_id=${sale.orderId}`);
      assert.deepEqual(prep.rows.map(row=>row.lane).sort(),['cold','hot']);
      const findTicket = async (lane:string,user:User,state:string) =>
        (check(await call('GET',lane+'?state='+state,user),200).tickets as Array<{orderId:string;revision:number}>)
          .filter(ticket=>ticket.orderId===sale.orderId);
      const actionOn=(path:string)=>path+'/tickets/'+offlineDrawer+'/'+sale.orderId+'/action';
      assert.deepEqual(await findTicket(hot,cashier,'active'),[]);
      assert.deepEqual(await findTicket(cold,manager,'active'),[]);
      const [hotPending]=await findTicket(hot,cashier,'offline-review');
      const [coldPending]=await findTicket(cold,manager,'offline-review');
      assert.equal(hotPending.revision,0);
      assert.equal(coldPending.revision,0);
      const send={action:'send-offline-to-prep',revision:0,commandId:randomUUID()};
      const fulfilled={action:'mark-offline-fulfilled',revision:0,commandId:randomUUID()};
      check(await call('PUT',actionOn(hot),outsider,send,outsider.currentTenantId),404);
      check(await call('PUT',actionOn(cold),coworker,fulfilled),404);
      check(await call('PUT',actionOn(hot),cashier,{...send,action:'ready'}),409);
      const sent=check(await call('PUT',actionOn(hot),cashier,send),200);
      assert.deepEqual(sent,{revision:1,readyAt:null,stationId:s,lane:'hot',drawerId:offlineDrawer,
        orderId:sale.orderId,action:send.action,commandId:send.commandId});
      assert.deepEqual(check(await call('PUT',actionOn(hot),cashier,send),200),sent);
      check(await call('PUT',actionOn(hot),cashier,{...send,action:'mark-offline-fulfilled'}),409);
      const manual=check(await call('PUT',actionOn(cold),manager,fulfilled),200);
      assert.deepEqual(manual,{revision:1,readyAt:null,stationId:s,lane:'cold',drawerId:offlineDrawer,
        orderId:sale.orderId,action:fulfilled.action,commandId:fulfilled.commandId});
      assert.deepEqual(check(await call('PUT',actionOn(cold),manager,fulfilled),200),manual);
      check(await call('PUT',actionOn(cold),manager,{...send,commandId:randomUUID()}),409);
      check(await call('PUT',actionOn(cold),manager,{...fulfilled,action:'ready',revision:1}),409);
      assert.deepEqual(await findTicket(hot,cashier,'offline-review'),[]);
      assert.deepEqual(await findTicket(cold,manager,'offline-review'),[]);
      assert.equal((await findTicket(hot,cashier,'active')).length,1);
      assert.deepEqual(await findTicket(cold,manager,'active'),[]);
      assert.deepEqual(await findTicket(cold,manager,'ready'),[]);
      assert.deepEqual(check(await call('PUT',syncPath,cashier,signed()),200),posted);
      assert.equal((await findTicket(hot,cashier,'active')).length,1);
      const audit=await db.execute(sql`SELECT lane,offline_recovery_state AS state,
          offline_recovery_actor_id AS actor_id,offline_receipt_id AS receipt_id,
          offline_recovery_command_id AS command_id
        FROM food_register_kitchen_tickets WHERE tenant_id=${t} AND drawer_id=${offlineDrawer}
          AND order_id=${sale.orderId} ORDER BY lane`);
      assert.deepEqual(audit.rows,[
        {lane:'cold',state:'fulfilled',actor_id:manager.id,receipt_id:receiptId,command_id:fulfilled.commandId},
        {lane:'hot',state:'sent',actor_id:cashier.id,receipt_id:receiptId,command_id:send.commandId},
      ]);
      const afterRecovery=await db.execute(sql`SELECT count(*)::int AS count FROM food_register_cash_postings
        WHERE tenant_id=${t} AND drawer_id=${offlineDrawer} AND order_id=${sale.orderId}`);
      assert.deepEqual(afterRecovery.rows,[{count:1}]);
      await assert.rejects(reconcileOfflineCash(offlineScope,signed({...batch,sales:[{...sale,receivedCents:sale.receivedCents+1}]})),
        {code:'REGISTER_OFFLINE_BATCH_CONFLICT'});
      assert.equal(check(await call('PUT',enrollPath,cashier,freshLauncher),409).code,'REGISTER_DRAWER_OFFLINE_ALREADY_USED');
      assert.equal(check(await call('GET',setupPath,cashier),409).code,'REGISTER_DRAWER_OFFLINE_ALREADY_USED');
      assert.equal(check(await call('PUT',enrollPath,cashier,request),409).code,'REGISTER_OFFLINE_GRANT_CONFLICT');
      assert.deepEqual(check(await call('PUT',syncPath,cashier,signed()),200),posted);
      const grants=await db.execute(sql`SELECT id FROM food_register_offline_grants
        WHERE tenant_id=${t} AND drawer_id=${offlineDrawer}`);
      assert.deepEqual(grants.rows.map(row=>row.id),[request.grantId]);
      const counted=2500+quoteCents+recoveryCents;
      const closed=check(await call('PUT',url+'/close',cashier,{countedCents:counted}),201);
      assert.equal(closed.varianceCents,0);
      check(await call('GET',setupPath,cashier),404);
      assert.deepEqual(check(await call('PUT',syncPath,cashier,signed()),200),posted);
      assert.deepEqual(await reconcileOfflineCash(offlineScope,signed()),posted);
      const nextDrawer=check(await open(cashier,randomUUID(),500),201).id;
      assert.notEqual(nextDrawer,offlineDrawer);
      const nextGrant=enrollment(randomUUID(),{...offlineScope,drawer:nextDrawer},otherDevice);
      const nextUrl='/drawers/'+nextDrawer;
      assert.equal(check(await call('PUT',nextUrl+'/offline/enrollment',cashier,nextGrant),200).grantId,nextGrant.grantId);
      const empty={grantId:nextGrant.grantId,menuId:next,complete:true as const,sales:[]};
      const emptySignature=sign('sha256',offlineCashMessage({...offlineScope,drawer:nextDrawer},empty),
        {key:otherDevice.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
      assert.deepEqual(check(await call('PUT',nextUrl+'/offline/cash',cashier,{...empty,signature:emptySignature}),200).sales,[]);
      assert.equal(check(await call('PUT',nextUrl+'/close',cashier,{countedCents:500}),201).varianceCents,0);

    } finally { delete process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID; }

    const capacityStop=randomUUID(), capacityDate='2090-10-19', capacityStation=s;
    await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES (${capacityStop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Capacity test stop','planned',
        ${JSON.stringify({date:capacityDate,startTime:'17:00',location:'Synthetic private service stop',lead:'Fixture staff',brief:'',ordersServed:null,closeout:''})}::jsonb)`);
    const planPath='/stops/'+capacityStop+'/stations/'+capacityStation+'/pickup-plan';
    const planRef=planPath+'/'+randomUUID();
    const capacityInput={stopVersion:1,date:capacityDate,timezone:'America/New_York',baseRevision:0,paused:false,reviewed:true,
      slots:[{start:'17:15',end:'17:30',limit:10},{start:'17:30',end:'18:00',limit:12}]};
    assert.equal(check(await call('GET',planPath,cashier),200).status,'unplanned');
    check(await call('PUT',planRef,cashier,capacityInput),403);
    check(await call('GET',planPath,coworker),404);
    check(await call('GET',planPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('PUT',planRef,manager,{...capacityInput,date:'2090-10-20'}),409);
    check(await call('PUT',planRef,manager,{...capacityInput,slots:[{start:'16:00',end:'19:00',limit:10}]}),409);
    check(await call('PUT',planRef,manager,{...capacityInput,
      slots:[capacityInput.slots[0],{start:'17:20',end:'17:50',limit:2}]}),400);
    const planRace=await Promise.all([call('PUT',planRef,manager,capacityInput),call('PUT',planRef,manager,capacityInput)]);
    assert.deepEqual(planRace.map(response=>response.statusCode).sort(),[200,201]);
    assert.deepEqual(planRace[0].json(),{revision:1});
    assert.deepEqual(planRace[0].json(),planRace[1].json());
    check(await call('PUT',planRef,manager,{...capacityInput,paused:true}),409);
    const capacityStaff=check(await call('GET',planPath,cashier),200);
    assert.equal(capacityStaff.status,'reviewed');
    assert.deepEqual(capacityStaff.plan.slots,capacityInput.slots);
    assert.equal('reviewedBy' in capacityStaff.plan,false);
    const menuReviewPath=planPath+'/menu-review', boardPath=planPath+'/menu-board',redactedPath=planPath+'/menu-preview';
    const capacityFitMenu=randomUUID(),upcomingPath=spot+'/upcoming-stop-menus?from=2090-10-19&to=2090-10-19';
    check(await call('PUT',menus+capacityFitMenu,manager,{...definition,effectiveAt:'2090-10-19T20:00:00.000Z'}),201);
    assert.deepEqual(check(await call('GET',redactedPath,manager),200),{status:'unavailable'});
    check(await call('GET',redactedPath,coworker),404);
    check(await call('GET',redactedPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',redactedPath+'?external=true',cashier),400);
    const menuCandidate=check(await call('GET',menuReviewPath,manager),200);
    assert.equal(menuCandidate.status,'candidate');
    assert.equal(menuCandidate.menu.id,capacityFitMenu);
    assert.equal(menuCandidate.windowStart,'2090-10-19T21:15:00.000Z');
    assert.equal(menuCandidate.windowEnd,'2090-10-19T22:00:00.000Z');
    assert.deepEqual(check(await call('GET',menuReviewPath,cashier),200),{status:'awaiting_review',menu:null,planRevision:1});
    check(await call('GET',menuReviewPath,coworker),404);
    check(await call('GET',menuReviewPath,outsider,undefined,outsider.currentTenantId),404);
    const preview=check(await call('GET',upcomingPath,manager),200);
    assert.equal(preview.stationId,s);
    assert.deepEqual(preview.entries.map((x:{stopId:string;status:string;menu:unknown;candidateMenuId?:string})=>
      [x.stopId,x.status,x.menu,x.candidateMenuId]),[[capacityStop,'unreviewed',null,capacityFitMenu]]);
    assert.equal(preview.entries[0].window.start,menuCandidate.windowStart);
    assert.equal(preview.entries[0].window.end,menuCandidate.windowEnd);
    assert.equal(preview.entries[0].planRevision,menuCandidate.planRevision);
    check(await call('GET',upcomingPath,cashier),403);
    check(await call('GET',upcomingPath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',spot+'/upcoming-stop-menus?from=2090-10-01&to=2090-11-10',manager),400);
    assert.deepEqual(check(await call('GET',upcomingPath.replace(spot,second),manager),200).entries,[]);
    const bindRef=menuReviewPath+'/'+randomUUID(), bindInput={planRevision:1,menuId:capacityFitMenu,reviewed:true};
    check(await call('PUT',bindRef,cashier,bindInput),403);
    check(await call('PUT',bindRef,manager,{...bindInput,menuId:secondMenuId}),409);
    check(await call('PUT',bindRef,manager,{...bindInput,planRevision:2}),409);
    const bindRace=await Promise.all([call('PUT',bindRef,manager,bindInput),call('PUT',bindRef,manager,bindInput)]);
    assert.deepEqual(bindRace.map(reply=>reply.statusCode).sort(),[200,201]);
    assert.deepEqual(bindRace[0].json(),bindRace[1].json());
    await(async()=>{
      const current=check(await call('GET',menus+'active',cashier),200);
      const hot=current.availability.find((item:{itemId:string})=>item.itemId==='hot-taco');
      check(await call('PUT',spot+'/availability/hot-taco',manager,{expectedMenuId:current.id,revision:hot?.revision??0,
        countedUnits:0,soldOut:hot?.soldOut??false,commandId:randomUUID()}),200);
      const board=check(await call('GET',boardPath,cashier),200);
      assert.equal(board.status,'upcoming_reviewed_window');
      assert.equal(board.now.id,current.id);
      assert.equal(board.service.id,capacityFitMenu);
      const redacted=check(await call('GET',redactedPath,cashier),200);
      assert.equal(redacted.status,'upcoming');
      assert.equal(redacted.menuLabel,definition.label);assert.equal(redacted.start,menuCandidate.windowStart);
      assert.deepEqual(redacted.items,definition.items.map(item=>({label:item.name,soldOut:null,
        variants:item.variants.map(variant=>({label:variant.name,baseCents:variant.priceCents}))})));
      assert.deepEqual(Object.keys(redacted).sort(),['end','items','menuLabel','start','status','stopLabel']);
      for(const privateValue of [capacityFitMenu,capacityStation,capacityStop,'Contains wheat'])assert.ok(!JSON.stringify(redacted).includes(privateValue));
      assert.ok(board.now.items.some((item:{physicalCount?:{units:number}})=>item.physicalCount?.units===0));
      assert.ok(board.service.items.every((item:Record<string,unknown>)=>Object.keys(item).sort().join(',')==='name,variants'));
      check(await call('GET',boardPath,coworker),404);
      check(await call('GET',boardPath,outsider,undefined,outsider.currentTenantId),404);
      const overlapId=randomUUID();
      await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES(${overlapId},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Synthetic overlapping plan','planned',
        ${JSON.stringify({date:capacityDate,startTime:'17:00',location:'Synthetic stop',lead:'Fixture staff',brief:'',ordersServed:null,closeout:''})}::jsonb)`);
      const overlapping='/stops/'+overlapId+'/stations/'+capacityStation+'/pickup-plan';
      check(await call('PUT',overlapping+'/'+randomUUID(),manager,capacityInput),201);
      const comparison=async()=>check(await call('GET',upcomingPath,manager),200);
      await (async()=>{
        const before=await comparison();
        assert.equal(before.entries.find((x:{stopId:string})=>x.stopId===overlapId).status,'overlapping_review');
        assert.equal(before.entries.find((x:{stopId:string})=>x.stopId===capacityStop).menu.id,capacityFitMenu);
      })();

      const deniedOverlap=check(await call('PUT',overlapping+'/menu-review/'+randomUUID(),manager,bindInput),409);
      assert.equal(deniedOverlap.code,'PICKUP_MENU_OVERLAP');
      assert.equal(check(await call('GET',overlapping+'/menu-review',manager),200).status,'overlapping_review');
      assert.equal(check(await call('GET',boardPath,cashier),200).status,'upcoming_reviewed_window');
      // Simulate one legacy overlapping witness inserted before activation enforced conflict.
      await db.execute(sql`INSERT INTO food_pickup_menu_reviews
        (tenant_id,stop_id,station_id,plan_revision,menu_id,window_start,window_end,command_id,reviewed_by)
        SELECT tenant_id,${overlapId},station_id,plan_revision,menu_id,window_start,window_end,${randomUUID()}::uuid,${manager.id}
        FROM food_pickup_menu_reviews WHERE tenant_id=${t} AND stop_id=${capacityStop} AND station_id=${capacityStation}`);
      assert.equal(check(await call('GET',menuReviewPath,cashier),200).status,'overlapping_review');
      assert.deepEqual(check(await call('PUT',bindRef,manager,bindInput),200),{planRevision:1,menuId:capacityFitMenu});
      assert.ok((await comparison()).entries.every((x:{status:string;menu:unknown})=>x.status==='overlapping_review'&&x.menu===null));
      assert.deepEqual(check(await call('GET',boardPath,cashier),200),{status:'overlapping_review',planRevision:1,now:null,service:null});
      assert.deepEqual(check(await call('GET',redactedPath,cashier),200),{status:'unavailable'});
      check(await call('PUT',overlapping+'/'+randomUUID(),manager,{...capacityInput,baseRevision:1,paused:true}),201);
      assert.equal(check(await call('GET',boardPath,cashier),200).status,'upcoming_reviewed_window');
      const newStops=[randomUUID(),randomUUID()];
      const late={...capacityInput,slots:[{start:'19:00',end:'19:30',limit:2}]};
      for(const stop of newStops){
        await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
          VALUES(${stop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Synthetic two-device stop review','planned',
          ${JSON.stringify({date:capacityDate,startTime:'19:00',location:'Synthetic stop',lead:'Fixture staff',brief:'',ordersServed:null,closeout:''})}::jsonb)`);
        check(await call('PUT','/stops/'+stop+'/stations/'+capacityStation+'/pickup-plan/'+randomUUID(),manager,late),201);
      }
      const race=await Promise.all(newStops.map(stop=>call('PUT','/stops/'+stop+'/stations/'+capacityStation+
        '/pickup-plan/menu-review/'+randomUUID(),manager,bindInput)));
      assert.deepEqual(race.map(response=>response.statusCode).sort(),[201,409]);
      assert.equal(race.find(response=>response.statusCode===409)!.json().code,'PICKUP_MENU_OVERLAP');
      assert.equal((await db.execute(sql`SELECT count(*)::int AS n FROM food_pickup_menu_reviews WHERE tenant_id=${t}
        AND stop_id IN(${newStops[0]},${newStops[1]})`)).rows[0]?.n,1);
    })();
    // A future manager-reviewed stop never switches a register early.
    const futureStop=await call('GET',spot+'/reviewed-stop',cashier);
    assert.equal(futureStop.statusCode,200,futureStop.body);assert.equal(futureStop.headers['cache-control'],'private, no-store');
    assert.deepEqual(futureStop.json(),{stationId:capacityStation,stop:null});
    assert.equal((await call('GET',spot+'/reviewed-stop',coworker)).statusCode,404);
    assert.equal((await call('GET',spot+'/reviewed-stop',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const assignedMenu=check(await call('GET',menuReviewPath,cashier),200);
    assert.equal(assignedMenu.status,'reviewed');
    assert.equal(assignedMenu.menu.id,capacityFitMenu);
    assert.ok(assignedMenu.menu.items.every((item:Record<string,unknown>)=>Object.keys(item).sort().join(',')==='name,variants'));
    check(await call('PUT',menus+randomUUID(),manager,{...definition,effectiveAt:'2090-10-19T21:45:00.000Z'}),201);
    assert.deepEqual(check(await call('GET',menuReviewPath,cashier),200),{status:'schedule_changed',menu:null,planRevision:1});
    assert.deepEqual(check(await call('GET',boardPath,cashier),200),{status:'schedule_changed',planRevision:1,now:null,service:null});
    assert.deepEqual(check(await call('GET',redactedPath,cashier),200),{status:'unavailable'});
    const mismatch=check(await call('GET',upcomingPath,manager),200).entries.find((x:{stopId:string})=>x.stopId===capacityStop);
    assert.equal(mismatch.status,'schedule_changed');assert.equal(mismatch.menu,null);
    assert.equal(mismatch.priorReviewMenuId,capacityFitMenu);
    assert.deepEqual(check(await call('PUT',bindRef,manager,bindInput),200),{planRevision:1,menuId:capacityFitMenu});

    const dstDay=new Date(Date.UTC(2090,10,1));
    dstDay.setUTCDate(1+(7-dstDay.getUTCDay())%7);
    const dstDate=dstDay.toISOString().slice(0,10),dstStop=randomUUID();
    await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES (${dstStop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','DST private planning test','planned',
        ${JSON.stringify({date:dstDate,startTime:'00:00',location:'Synthetic stop',lead:'Fixture staff',brief:'',ordersServed:null,closeout:''})}::jsonb)`);
    const dstPlan='/stops/'+dstStop+'/stations/'+capacityStation+'/pickup-plan';
    check(await call('PUT',dstPlan+'/'+randomUUID(),manager,{...capacityInput,date:dstDate,slots:[{start:'01:10',end:'01:30',limit:1}]}),201);
    assert.equal(check(await call('GET',dstPlan+'/menu-review',manager),200).status,'ambiguous_time');
    assert.equal(check(await call('GET',dstPlan+'/menu-board',manager),200).status,'ambiguous_time');
    check(await call('PUT',dstPlan+'/menu-review/'+randomUUID(),manager,bindInput),409);

    const pauseRef=planPath+'/'+randomUUID(),pauseInput={...capacityInput,baseRevision:1,paused:true};
    assert.deepEqual(check(await call('PUT',pauseRef,manager,pauseInput),201),{revision:2});
    assert.deepEqual(check(await call('GET',menuReviewPath,cashier),200),{status:'plan_unavailable',menu:null,planRevision:2});
    const pickupPaused=check(await call('GET',planPath,cashier),200);
    assert.equal(pickupPaused.status,'paused');
    assert.equal(pickupPaused.plan,null);
    assert.equal(check(await call('GET',planPath,manager),200).plan.slots.length,2);
    check(await call('PUT',planPath+'/'+randomUUID(),manager,{...pauseInput,paused:false}),409);
    await db.execute(sql`UPDATE module_workflow_items SET version=version+1,data=jsonb_set(data,'{date}','"2090-10-20"')
      WHERE id=${capacityStop} AND tenant_id=${t}`);
    assert.equal(check(await call('GET',planPath,cashier),200).status,'stale');
    assert.equal(check(await call('GET',planPath,manager),200).plan,null);
    check(await call('PUT',planPath+'/'+randomUUID(),manager,{...capacityInput,baseRevision:2}),409);
    assert.deepEqual(check(await call('PUT',pauseRef,manager,pauseInput),200),{revision:2});
    await db.execute(sql`UPDATE module_workflow_items SET status='cancelled',version=version+1 WHERE id=${capacityStop} AND tenant_id=${t}`);
    assert.equal(check(await call('GET',planPath,manager),200).status,'closed');

    const allocationStop=randomUUID(), allocationStation=randomUUID(), allocationMenu=randomUUID(), allocationDrawer=randomUUID();
    const allocationDate='2089-12-12',allocationSpot='/stations/'+allocationStation;
    await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES (${allocationStop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Allocation fixture stop','planned',
        ${JSON.stringify({date:allocationDate,startTime:'17:00',location:'Synthetic',lead:'Fixture',brief:'',ordersServed:null,closeout:''})}::jsonb)`);
    check(await call('PUT',allocationSpot,manager,{...setup,label:'Allocation fixture station'}),201);
    check(await call('PUT',allocationSpot+'/menus/'+allocationMenu,manager,{...definition,effectiveAt:null}),201);
    check(await call('PUT',allocationSpot+'/drawers/'+allocationDrawer,cashier,{floatCents:1000}),201);
    const allocationPlan='/stops/'+allocationStop+'/stations/'+allocationStation+'/pickup-plan', allocationList=allocationPlan+'/allocations';
    const allocationInput={date:allocationDate,timezone:'UTC',stopVersion:1,baseRevision:0,paused:false,reviewed:true,
      slots:[{start:'17:15',end:'17:30',limit:1},{start:'17:30',end:'18:00',limit:1}]};
    check(await call('PUT',allocationPlan+'/'+randomUUID(),manager,allocationInput),201);
    check(await call('PUT',allocationPlan+'/menu-review/'+randomUUID(),manager,{planRevision:1,menuId:allocationMenu,reviewed:true}),201);
    const orderIds=Array.from({length:4},()=>randomUUID()), allocationOrders='/drawers/'+allocationDrawer+'/orders/';
    for(const id of orderIds)check(await call('PUT',allocationOrders+id,cashier,{...orderInput,expectedMenuId:allocationMenu,channel:'pickup'}),201);
    const stroll=randomUUID();
    check(await call('PUT',allocationOrders+stroll,cashier,{...orderInput,expectedMenuId:allocationMenu,channel:'walk-up'}),201);
    const assign=(id:string,op=randomUUID())=>allocationList+'/'+allocationDrawer+'/'+id+'/'+op;
    const takeSlot={action:'allocate',planRevision:1,slotStart:'17:15',revision:0,orderVersion:1};
    check(await call('PUT',assign(stroll),cashier,takeSlot),404);
    check(await call('GET',allocationList,coworker),404);
    check(await call('GET',allocationList,outsider,undefined,outsider.currentTenantId),404);
    const refs=orderIds.slice(0,2).map(id=>assign(id));
    const slotsRace=await Promise.all(refs.map(url=>call('PUT',url,cashier,takeSlot)));
    assert.deepEqual(slotsRace.map(response=>response.statusCode).sort(),[201,409]);
    const won=slotsRace.findIndex(response=>response.statusCode===201),lost=1-won;
    assert.equal(slotsRace[lost].json().code,'PICKUP_ALLOCATION_FULL');
    assert.deepEqual(check(await call('PUT',refs[won],cashier,takeSlot),200),slotsRace[won].json());
    const takeLater={...takeSlot,slotStart:'17:30',revision:1};
    check(await call('PUT',assign(orderIds[won]),cashier,takeLater),201);
    check(await call('PUT',refs[lost],cashier,takeSlot),201);
    const capId=randomUUID(), capPath=allocationPlan+'/stock-plans/'+capId, stockClaim=(order:string,key=randomUUID())=>
      allocationPlan+'/stock-claims/'+allocationDrawer+'/'+order+'/'+key;
    const planCap={menuId:allocationMenu,itemId:'taco',planRevision:1,countRevision:1,quantity:1,internalOnly:true};
    const remainingClaim:{event?:{orderId:string;id:string}}={};
    await(async()=>{
      check(await call('PUT',capPath,cashier,planCap),403);
      check(await call('PUT',capPath,manager,planCap),409);
      check(await call('PUT',allocationSpot+'/availability/taco',manager,{expectedMenuId:allocationMenu,revision:0,
        soldOut:false,countedUnits:1,commandId:randomUUID()}),200);
      const desk=allocationPlan+'/stock-desk';
      const exactCount=check(await call('GET',desk,manager),200);
      assert.equal(exactCount.status,'planning_only');
      assert.equal(exactCount.candidates.find((item:{itemId:string})=>item.itemId==='taco')?.units,1);
      assert.deepEqual(exactCount.tickets,[]);
      check(await call('GET',desk,coworker),404);
      check(await call('GET',desk,outsider,undefined,outsider.currentTenantId),404);
      const cap=check(await call('PUT',capPath,manager,planCap),201);
      const signedDesk=check(await call('GET',desk,cashier),200);
      assert.deepEqual(signedDesk.candidates,[]);
      assert.deepEqual(new Set(signedDesk.tickets.filter((row:{canClaim:boolean})=>row.canClaim)
        .map((row:{orderId:string})=>row.orderId)),new Set([orderIds[won],orderIds[lost]]));
      assert.equal(signedDesk.plans[0]?.id,cap.id);
      assert.deepEqual(check(await call('PUT',capPath,manager,planCap),200),cap);
      assert.deepEqual(check(await call('GET',allocationPlan+'/stock-plans',cashier),200).current,[cap]);
      check(await call('GET',allocationPlan+'/stock-plans',coworker),404);
      check(await call('GET',allocationPlan+'/stock-plans',outsider,undefined,outsider.currentTenantId),404);
      const orders=[orderIds[won],orderIds[lost]], routes=orders.map(id=>stockClaim(id));
      const commands=[{action:'claim',capId,orderVersion:1,allocationRevision:2},{action:'claim',capId,orderVersion:1,allocationRevision:1}];
      check(await call('PUT',routes[0],coworker,commands[0]),404);
      check(await call('PUT',routes[0],cashier,{...commands[0],allocationRevision:1}),409);
      const claimed=await Promise.all(routes.map((url,index)=>call('PUT',url,cashier,commands[index])));
      assert.deepEqual(claimed.map(r=>r.statusCode).sort(),[201,409]);
      const i=claimed.findIndex(r=>r.statusCode===201), loser=1-i, saved=claimed[i].json();
      assert.equal(saved.quantity,1);assert.equal(saved.planningOnly,true);
      const retained=check(await call('GET',desk,cashier),200);
      const held=retained.tickets.find((row:{orderId:string})=>row.orderId===orders[i]);
      assert.equal(held?.claimId,saved.id);assert.equal(held?.canRelease,true);assert.equal(held?.canClaim,false);
      assert.deepEqual(check(await call('PUT',routes[i],cashier,commands[i]),200),saved);
      const allocationRef=commands[i].allocationRevision;
      const changingSlot=assign(orders[i]);
      const originalSlot=check(await call('GET',allocationList,cashier),200).tickets.find((row:{orderId:string})=>row.orderId===orders[i]);
      assert.equal(originalSlot.stockClaimPending,true);
      assert.equal(check(await call('PUT',changingSlot,cashier,{action:'release',revision:allocationRef,orderVersion:1}),409).code,
        'PICKUP_ALLOCATION_STOCK_CLAIM');
      assert.equal(check(await call('PUT',changingSlot,cashier,{...takeSlot,revision:allocationRef}),409).code,'PICKUP_ALLOCATION_STOCK_CLAIM');
      assert.deepEqual(check(await call('GET',allocationList,cashier),200).tickets.find((row:{orderId:string})=>row.orderId===orders[i]),originalSlot);
      const release=stockClaim(orders[i]),releaseCommand={action:'release',capId,orderVersion:1,claimId:saved.id};
      check(await call('PUT',release,cashier,{...releaseCommand,orderVersion:2}),409);
      const races=await Promise.all([call('PUT',release,cashier,releaseCommand),call('PUT',release,cashier,releaseCommand)]);
      assert.deepEqual(races.map(r=>r.statusCode).sort(),[200,201]);
      assert.deepEqual(races[0].json(),races[1].json());
      assert.equal(check(await call('GET',allocationList,cashier),200).tickets.find((row:{orderId:string})=>row.orderId===orders[i]).stockClaimPending,false);
      const leftover=check(await call('PUT',routes[loser],cashier,commands[loser]),201);
      assert.equal(leftover.quantity,1);remainingClaim.event={orderId:orders[loser],id:leftover.id};
      assert.deepEqual((await db.execute(sql`SELECT 1 FROM food_register_cash_postings WHERE tenant_id=${t} AND drawer_id=${allocationDrawer}`)).rows,[]);
    })();
    assert.equal(check(await call('PUT',assign(orderIds[2]),cashier,takeSlot),409).code,'PICKUP_ALLOCATION_FULL');
    check(await call('PUT',allocationOrders+orderIds[lost]+'/void',cashier,{expectedVersion:1,reason:'Synthetic ticket reverted'}),201);
    check(await call('PUT',assign(orderIds[2]),cashier,takeSlot),201);
    const allocationHeld=check(await call('GET',allocationList,cashier),200);
    assert.equal(allocationHeld.tickets.some((ticket:{orderId:string})=>ticket.orderId===orderIds[lost]),false);
    assert.equal(allocationHeld.tickets.find((ticket:{orderId:string})=>ticket.orderId===orderIds[2]).allocation.localStart,'17:15');
    const paymentAfterSlot=check(await call('GET',allocationOrders+orderIds[2],cashier),200);
    assert.ok(paymentAfterSlot.remainingCents>0);
    const allocationHot=allocationSpot+'/kitchen/hot', allocationCold=allocationSpot+'/kitchen/cold';
    check(await call('PUT',allocationHot+'/assignment',manager,staff(cashier.id,0)),200);
    check(await call('PUT',allocationCold+'/assignment',manager,staff(coworker.id,0)),200);
    const prepTicket=async(path:string,worker:User,id:string,state?:'ready')=>check(await call('GET',path+(state?'?state='+state:''),worker),200)
      .tickets.find((ticket:{orderId:string})=>ticket.orderId===id);
    const partialHandoff=check(await call('POST',allocationOrders+orderIds[2]+'/cash',cashier,
      {operationId:'part-pay-after-private-slot',expectedVersion:1,receivedCents:100}),200);
    assert.equal(partialHandoff.receiptId,null);
    assert.equal(await prepTicket(allocationHot,cashier,orderIds[2]),undefined);
    check(await call('POST',allocationOrders+orderIds[2]+'/cash',cashier,
      {operationId:'pay-after-private-slot',expectedVersion:2,receivedCents:partialHandoff.remainingCents}),200);
    const assignedWindow={state:'recorded',start:allocationDate+'T17:15:00.000Z',end:allocationDate+'T17:30:00.000Z',
      date:allocationDate,timezone:'UTC',localStart:'17:15',localEnd:'17:30'};
    const handoffTicket=await prepTicket(allocationHot,cashier,orderIds[2]);
    assert.deepEqual(handoffTicket.pickupWindow,assignedWindow);
    assert.deepEqual((await prepTicket(allocationCold,coworker,orderIds[2])).pickupWindow,assignedWindow);
    assert.equal(handoffTicket.lines[0].name,'Taco combo');
    assert.ok(!JSON.stringify(handoffTicket).includes(allocationStop));
    assert.ok(!JSON.stringify(handoffTicket).includes('Collect at side window'));
    check(await call('GET',allocationHot,coworker),404);
    check(await call('GET',allocationHot,outsider,undefined,outsider.currentTenantId),404);
    // An inconsistent historical order version must never silently become a confirmed prep window.
    await db.execute(sql`UPDATE food_pickup_allocations SET order_version=2 WHERE tenant_id=${t}
      AND drawer_id=${allocationDrawer} AND order_id=${orderIds[2]} AND revision=1`);
    try{assert.deepEqual((await prepTicket(allocationHot,cashier,orderIds[2])).pickupWindow,{state:'review_required'});}
    finally{await db.execute(sql`UPDATE food_pickup_allocations SET order_version=1 WHERE tenant_id=${t}
      AND drawer_id=${allocationDrawer} AND order_id=${orderIds[2]} AND revision=1`);}
    const handoffAction=allocationHot+'/tickets/'+allocationDrawer+'/'+orderIds[2]+'/action';
    check(await call('PUT',handoffAction,cashier,{action:'ready',revision:0,commandId:randomUUID()}),200);
    assert.equal(await prepTicket(allocationHot,cashier,orderIds[2]),undefined);
    assert.deepEqual((await prepTicket(allocationHot,cashier,orderIds[2],'ready')).pickupWindow,assignedWindow);
    check(await call('PUT',assign(orderIds[2]),cashier,{action:'release',revision:1,orderVersion:3}),409);
    assert.equal(check(await call('PUT',stockClaim(orderIds[2]),cashier,{action:'claim',capId,orderVersion:3,allocationRevision:1}),409).code,'STOP_STOCK_TENDER');
    assert.equal(check(await call('PUT',assign(orderIds[3]),cashier,takeSlot),409).code,'PICKUP_ALLOCATION_FULL');
    const neededSlotRelease=remainingClaim.event?.orderId===orderIds[won];
    if(neededSlotRelease){
      const blockedSlot=check(await call('PUT',assign(orderIds[won]),cashier,{action:'release',revision:2,orderVersion:1}),409);
      assert.equal(blockedSlot.code,'PICKUP_ALLOCATION_STOCK_CLAIM');
      check(await call('PUT',stockClaim(orderIds[won]),cashier,{action:'release',capId,orderVersion:1,claimId:remainingClaim.event!.id}),201);
    }
    check(await call('PUT',assign(orderIds[won]),cashier,{action:'release',revision:2,orderVersion:1}),201);
    check(await call('PUT',assign(orderIds[3]),cashier,{...takeSlot,slotStart:'17:30'}),201);
    if(neededSlotRelease)check(await call('PUT',stockClaim(orderIds[3]),cashier,{action:'claim',capId,orderVersion:1,allocationRevision:1}),201);
    check(await call('PUT',assign(orderIds[3]),cashier,{...takeSlot,slotStart:'17:45',revision:1}),409);
    const slotCount=await db.execute(sql`SELECT count(*)::int AS n FROM food_pickup_allocations WHERE tenant_id=${t} AND stop_id=${allocationStop}`);
    assert.equal(slotCount.rows[0]?.n,6);
    const why=allocationPlan+'/stock-plans/'+capId+'/replan-readiness';
    await(async()=>{
      check(await call('GET',why,cashier),403);
      check(await call('GET',why,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',why.replace(capId,randomUUID()),manager),404);
      const prior=check(await call('GET',why,manager),200);
      assert.equal(prior.successorSupported,false);
      assert.equal(prior.latestObservedCount.revision,1);
      assert.equal(prior.outstanding.total,'1');assert.equal(prior.outstanding.units,'1');
      assert.ok(prior.reasons.includes('unreleased_claims'));
      assert.equal('orderId' in prior.outstanding,false);
      check(await call('PUT',allocationSpot+'/availability/taco',manager,{expectedMenuId:allocationMenu,revision:1,
        soldOut:false,countedUnits:2,commandId:randomUUID()}),200);
      const changed=check(await call('GET',why,manager),200);
      assert.equal(changed.basisDigest,prior.basisDigest);
      assert.deepEqual(changed.prior,prior.prior);
      assert.equal(changed.latestObservedCount.revision,2);assert.equal(changed.latestObservedCount.units,2);
      assert.ok(changed.reasons.includes('count_revision_changed'));
      assert.equal(changed.successorSupported,false);
      check(await call('PUT',allocationPlan+'/stock-plans/'+randomUUID(),manager,{...planCap,countRevision:2,quantity:2}),409);
      assert.deepEqual((await db.execute(sql`SELECT count(*)::int AS n FROM food_stop_stock_caps WHERE tenant_id=${t}
        AND stop_id=${allocationStop}`)).rows,[{n:1}]);
    })();
    check(await call('PUT',allocationPlan+'/'+randomUUID(),manager,{...allocationInput,baseRevision:1,paused:true}),201);
    const pausedEvidence=check(await call('GET',why,manager),200);
    assert.ok(pausedEvidence.reasons.includes('paused'));
    assert.equal(pausedEvidence.latestObservedCount,null);
    assert.equal(pausedEvidence.outstanding.total,'1');
    assert.deepEqual(check(await call('GET',allocationPlan+'/stock-plans',cashier),200).current,[]);
    check(await call('PUT',stockClaim(orderIds[3]),cashier,{action:'claim',capId,orderVersion:1,allocationRevision:1}),409);
    assert.deepEqual((await prepTicket(allocationHot,cashier,orderIds[2],'ready')).pickupWindow,{...assignedWindow,state:'historical'});
    for(const id of [orderIds[won],stroll]){
      const awaiting=check(await call('GET',allocationOrders+id,cashier),200);
      check(await call('POST',allocationOrders+id+'/cash',cashier,{operationId:'no-window-'+id,expectedVersion:1,receivedCents:awaiting.remainingCents}),200);
    }
    assert.deepEqual((await prepTicket(allocationHot,cashier,orderIds[won])).pickupWindow,{state:'unassigned'});
    assert.equal((await prepTicket(allocationHot,cashier,stroll)).pickupWindow,undefined);

    const stopId=randomUUID(), refundStopId=randomUUID(), otherStopId=randomUUID(), actualsId=randomUUID();
    const stopLedger='/stop-ledgers/'+stopId, refundLedger='/stop-ledgers/'+refundStopId;
    const closedData=JSON.stringify({date:'2026-12-12',startTime:'17:00',location:'Synthetic service stop',
      lead:'Fixture manager',brief:'',ordersServed:1,closeout:'Reconciled station drawers'});
    for(const stop of [stopId,refundStopId,otherStopId]){
      await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES (${stop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Synthetic stop','closed',${closedData}::jsonb)`);
    }
    const expenses={eventId:stopId,salesCents:999999,foodCents:200,laborCents:100,feesCents:50};
    await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES (${actualsId},${t},${manager.id},'food-truck-ops','industry_v1:event_actuals','Confirmed costs','recorded',${JSON.stringify(expenses)}::jsonb)`);
    const cleanStation='/stations/'+randomUUID(), cleanDrawer=randomUUID(), cleanMenu=randomUUID(), cleanOrder=randomUUID();
    check(await call('PUT',cleanStation,manager,{...setup,label:'Synthetic stop window'}),201);
    check(await call('PUT',cleanStation+'/menus/'+cleanMenu,manager,{...definition,taxBasisPoints:800,
      items:[{...salsa,id:'plain',variants:[{id:'regular',name:'Regular',priceCents:2000}]}],favoriteItemIds:['plain']}),201);
    const ingredientForReview=randomUUID();
    check(await call('PUT',cleanStation+'/stock/ingredients/'+ingredientForReview,manager,{name:'Stop stock',unit:'g',lowStockAt:null}),201);
    check(await call('PUT',cleanStation+'/stock/ingredients/'+ingredientForReview+'/movements/'+randomUUID(),manager,
      {kind:'count',quantity:250,revision:0,reason:'Opening count'}),201);
    check(await call('PUT',cleanStation+'/stock/menus/'+cleanMenu+'/recipes/'+randomUUID(),manager,
      {baseRecipeId:null,itemId:'plain',variantId:'regular',ingredients:[{ingredientId:ingredientForReview,quantity:50}]}),201);
    check(await call('PUT',cleanStation+'/drawers/'+cleanDrawer,cashier,{floatCents:10000}),201);
    const cleanPath='/drawers/'+cleanDrawer+'/orders/'+cleanOrder;
    check(await call('PUT',cleanPath,cashier,{...orderInput,expectedMenuId:cleanMenu,tipCents:100,
      lines:[{itemId:'plain',variantId:'regular',quantity:1,modifierIds:[]}]}),201);
    const firstTippedTender={operationId:'stop-ledger-synthetic-tipped-partial',expectedVersion:1,receivedCents:900};
    const part=check(await call('POST',cleanPath+'/cash',cashier,firstTippedTender),200);
    assert.equal(part.remainingCents,1360);assert.equal(part.receiptId,null);
    const finalTippedTender={operationId:'stop-ledger-synthetic-sale',expectedVersion:2,receivedCents:1600};
    const tracedSale=check(await call('POST',cleanPath+'/cash',cashier,finalTippedTender),200);
    assert.equal(tracedSale.changeCents,240);
    assert.deepEqual(check(await call('POST',cleanPath+'/cash',cashier,finalTippedTender),200),tracedSale);
    const frozenTipReceipt=check(await call('GET','/drawers/'+cleanDrawer+'/receipts/'+tracedSale.receiptId,cashier),200);
    assert.equal(frozenTipReceipt.quote.tipCents,100);assert.equal(frozenTipReceipt.quote.taxCents,160);
    assert.equal(frozenTipReceipt.totalCents,2260);
    assert.deepEqual(frozenTipReceipt.tenders.map((leg:{receivedCents:number;appliedCents:number;changeCents:number})=>
      [leg.receivedCents,leg.appliedCents,leg.changeCents]),[[900,900,0],[1600,1360,240]]);
    const itemTrace=stopLedger+'/item-trace';
    check(await call('GET',itemTrace,cashier),403);
    check(await call('GET',itemTrace,outsider,undefined,outsider.currentTenantId),404);
    const link={action:'link',revision:0,reason:'All cash for this stop'};
    const linkPath=stopLedger+'/drawers/'+cleanDrawer+'/'+randomUUID();
    check(await call('GET',stopLedger,cashier),403);
    check(await call('GET',stopLedger,outsider,undefined,outsider.currentTenantId),404);
    assert.equal(check(await call('GET',stopLedger,manager),200).state,'no_drawers');
    check(await call('PUT',linkPath,manager,link),409);
    assert.equal(check(await call('PUT','/drawers/'+cleanDrawer+'/close',cashier,{countedCents:12260}),201).varianceCents,0);
    const balancedAudit=cleanStation+'/history/'+cleanDrawer+'/discrepancy';
    const balancedReview=check(await call('GET',balancedAudit,manager),200);
    assert.equal(balancedReview.canReview,false);
    assert.equal(check(await call('PUT',balancedAudit+'/'+randomUUID(),manager,{revision:0,basisDigest:balancedReview.basisDigest,
      outcome:'explained',reason:'Balanced no variance',sourceRef:null,reviewed:true}),409).code,'SHIFT_DISCREPANCY_BALANCED');
    // Opposing variances must remain independently reviewable even when the exact station-day net is zero.
    await(async()=>{
      const witness='/stations/'+randomUUID(),short=randomUUID(),over=randomUUID(),cash=4000;
      check(await call('PUT',witness,manager,{label:'Synthetic offset variance station',cashierId:cashier.id}),201);
      check(await call('PUT',witness+'/drawers/'+short,cashier,{floatCents:cash}),201);
      const low=check(await call('PUT','/drawers/'+short+'/close',cashier,{countedCents:cash-75}),201);
      check(await call('PUT',witness+'/drawers/'+over,cashier,{floatCents:cash}),201);
      const high=check(await call('PUT','/drawers/'+over+'/close',cashier,{countedCents:cash+75}),201);
      const day=witness+'/history/daily-close?day='+low.closedAt.slice(0,10);
      const two=check(await call('GET',day,manager),200);
      assert.equal(two.status,'sealed_only');
      assert.equal(two.totals.variance,'0');
      assert.deepEqual(two.sealed.map((row:{variance:string})=>Number(row.variance)).sort((a:number,b:number)=>a-b),[-75,75]);
      const review=witness+'/history/'+short+'/discrepancy', commandPath=review+'/'+randomUUID();
      const basis=check(await call('GET',review,manager),200);
      assert.equal(basis.close.closeAt,low.closedAt);
      assert.equal(basis.close.varianceCents,'-75');
      assert.equal(basis.canReview,true);
      const cmd={revision:0,basisDigest:basis.basisDigest,outcome:'followup_required',reason:'Synthetic station cash variance follow-up',
        sourceRef:null,reviewed:true};
      const exact=check(await call('PUT',commandPath,manager,cmd),201);
      assert.deepEqual(check(await call('PUT',commandPath,manager,cmd),200),exact);
      assert.equal(check(await call('GET',review,manager),200).reviews.length,1);
      assert.deepEqual(check(await call('GET','/drawers/'+short+'/close',manager),200),low);
      assert.deepEqual(check(await call('GET','/drawers/'+over+'/close',manager),200),high);
      const {observedAt:after,...sameSeals}=check(await call('GET',day,manager),200);
      const {observedAt:before,...originalSeals}=two;
      assert.ok(Date.parse(after)>=Date.parse(before));
      assert.deepEqual(sameSeals,originalSeals);
    })();
    const candidate=check(await call('GET',stopLedger+'/candidates',manager),200).drawers.find((entry:{id:string})=>entry.id===cleanDrawer);
    assert.ok(candidate);
    const links=await Promise.all([call('PUT',linkPath,manager,link),call('PUT',linkPath,manager,link)]);
    assert.deepEqual(links.map(reply=>reply.statusCode).sort(),[200,201]);
    assert.deepEqual(links[0].json(),links[1].json());
    assert.equal(check(await call('PUT','/stop-ledgers/'+otherStopId+'/drawers/'+cleanDrawer+'/'+randomUUID(),manager,link),409).code,
      'REGISTER_STOP_DRAWER_ALREADY_LINKED');
    const report=check(await call('GET',stopLedger,manager),200);
    assert.equal(report.state,'needs_review');
    assert.equal(report.cash.grossCents,2260);
    assert.equal(report.cash.netAfterRefundsCents,2260);
    assert.equal(report.cash.beforeTaxAndTipsCents,2000);
    assert.equal(report.cash.taxCents,160);
    assert.equal(report.cash.tipCents,100);
    assert.equal(report.cash.recipeCoveredReceipts,1);
    assert.equal(report.contributionCents,null);
    const beforeItem=check(await call('GET',itemTrace,manager),200);
    assert.equal(beforeItem.stopId,stopId);
    assert.equal(beforeItem.state,'stop_unreviewed');
    assert.equal(beforeItem.taxCents,160);
    assert.equal(beforeItem.tipCents,100);
    assert.equal(beforeItem.rows[0].beforeTaxTipsCents,'2000');
    assert.equal(beforeItem.rows[0].contributionCents,null);
    const confirm={basisDigest:report.basisDigest,allCashDrawers:true,reason:'Manager checked each till and direct cost entry'};
    const review=stopLedger+'/reviews/'+randomUUID();
    check(await call('PUT',review,manager,{...confirm,allCashDrawers:false}),400);
    assert.equal(check(await call('PUT',review,manager,confirm),201).contributionCents,1650);
    assert.equal(check(await call('PUT',review,manager,confirm),200).contributionCents,1650);
    assert.equal(check(await call('GET',stopLedger,manager),200).contributionCents,1650);
    const exactStopReview=check(await call('GET',stopLedger,manager),200);
    const stopReviewExportPath=(ledger:string,digest:string,reviewId:string)=>ledger+'/review-export?'+new URLSearchParams({basisDigest:digest,reviewId});
    const reviewedExport=stopReviewExportPath(stopLedger,exactStopReview.basisDigest,exactStopReview.review.id);
    const ledgerCounts=async()=> (await db.execute(sql`SELECT
      (SELECT count(*)::int FROM food_register_cash_postings WHERE tenant_id=${t}) AS cash,
      (SELECT count(*)::int FROM food_register_stop_reviews WHERE tenant_id=${t}) AS reviews`)).rows;
    const beforeExport=await ledgerCounts();
    check(await call('GET',reviewedExport,cashier),403);
    check(await call('GET',reviewedExport,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',reviewedExport+'&extra=1',manager),400);
    assert.equal(check(await call('GET',stopReviewExportPath(stopLedger,exactStopReview.basisDigest,randomUUID()),manager),409).code,'REGISTER_STOP_REVIEW_CHANGED');
    assert.equal(check(await call('GET',stopReviewExportPath(stopLedger,'0'.repeat(64),exactStopReview.review.id),manager),409).code,'REGISTER_STOP_REVIEW_CHANGED');
    const reviewSnapshotExport=check(await call('GET',reviewedExport,manager),200);
    assert.deepEqual(reviewSnapshotExport,{tenantId:t,stopId,report:exactStopReview});
    assert.deepEqual(check(await call('GET',reviewedExport,manager),200),reviewSnapshotExport);
    assert.deepEqual(await ledgerCounts(),beforeExport);
    const missingItem=check(await call('GET',itemTrace,manager),200).rows[0];
    assert.equal(missingItem.missingCost,1);
    assert.equal(missingItem.ingredientCents,null);
    assert.equal(missingItem.contributionCents,null);
    const missingDetail=check(await call('GET',itemTrace+'/evidence?'+new URLSearchParams({stationId:missingItem.stationId,
      menuId:cleanMenu,itemId:'plain',variantId:'regular'}),manager),200).evidence;
    assert.deepEqual(missingDetail.rows,[{receiptId:tracedSale.receiptId,quantity:1,beforeTaxTipsCents:'2000',
      ingredientCents:null,contributionCents:null}]);
    const documentedCost=cleanStation+'/stock/drawers/'+cleanDrawer+'/receipts/'+tracedSale.receiptId+'/cost-evidence/'+ingredientForReview;
    check(await call('PUT',documentedCost,manager,{commandId:randomUUID(),unit:'g',purchaseDate:'2000-01-01',
      sourceRef:'SYN-STOP-COST',netCents:900,netQuantity:300}),201);
    const withItem=check(await call('GET',itemTrace,manager),200);
    assert.equal(withItem.state,'reviewed');
    assert.equal(withItem.rows.length,1);
    assert.deepEqual({menuId:withItem.rows[0].menuId,itemId:withItem.rows[0].itemId,variantId:withItem.rows[0].variantId,
      quantity:withItem.rows[0].quantity,sales:withItem.rows[0].beforeTaxTipsCents,cost:withItem.rows[0].ingredientCents,
      contribution:withItem.rows[0].contributionCents},{menuId:cleanMenu,itemId:'plain',variantId:'regular',quantity:1,
      sales:'2000',cost:'150',contribution:'1850'});
    assert.ok(!JSON.stringify(withItem).includes('SYN-STOP-COST'));
    const evidencePath=itemTrace+'/evidence?'+new URLSearchParams({stationId:withItem.rows[0].stationId,menuId:cleanMenu,itemId:'plain',variantId:'regular'});
    check(await call('GET',evidencePath,cashier),403);
    check(await call('GET',evidencePath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',evidencePath+'&receiptId='+tracedSale.receiptId,manager),400);
    const detail=check(await call('GET',evidencePath,manager),200);
    assert.equal(detail.stopId,stopId);
    assert.equal(detail.state,'reviewed');
    assert.deepEqual(detail.evidence.rows,[{receiptId:tracedSale.receiptId,quantity:1,beforeTaxTipsCents:'2000',
      ingredientCents:'150',contributionCents:'1850'}]);
    assert.equal(detail.evidence.receiptCount,1);
    assert.ok(!JSON.stringify(detail).includes('SYN-STOP-COST'));
    assert.equal(check(await call('GET',evidencePath.replace('itemId=plain','itemId=other'),manager),200).evidence,null);
    const comparisonStop=randomUUID(),comparisonActuals=randomUUID(),comparisonDrawer=randomUUID(),comparisonOrder=randomUUID();
    const comparisonDate='2026-12-13', comparisonStation=cleanStation.split('/').at(-1)!;
    await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES (${comparisonStop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Second reviewed stop','closed',
        jsonb_set(${closedData}::jsonb,'{date}',to_jsonb(${comparisonDate}::text))),
      (${comparisonActuals},${t},${manager.id},'food-truck-ops','industry_v1:event_actuals','Second actuals','recorded',
        ${JSON.stringify({eventId:comparisonStop,salesCents:777777,foodCents:100,laborCents:100,feesCents:10})}::jsonb)`);
    const compareDesk='/drawers/'+comparisonDrawer, compareOrderPath=compareDesk+'/orders/'+comparisonOrder;
    const compareOpening=check(await call('PUT',cleanStation+'/drawers/'+comparisonDrawer,cashier,{floatCents:5000}),201);
    check(await call('PUT',compareOrderPath,cashier,{...orderInput,expectedMenuId:cleanMenu,tipCents:200,
      lines:[{itemId:'plain',variantId:'regular',quantity:1,modifierIds:[]}]}),201);
    check(await call('POST',compareOrderPath+'/cash',cashier,{operationId:'second-reviewed-stop',expectedVersion:1,receivedCents:2500}),200);
    assert.equal(check(await call('PUT',compareDesk+'/close',cashier,{countedCents:7360}),201).varianceCents,0);
    const secondLedger='/stop-ledgers/'+comparisonStop;
    check(await call('PUT',secondLedger+'/drawers/'+comparisonDrawer+'/'+randomUUID(),manager,link),201);
    const filter='/stop-comparison?stationId='+comparisonStation+'&from=2026-12-12&through=2026-12-13';
    const comparePath=filter+'&stops='+stopId+','+comparisonStop;
    const discoveredStops=check(await call('GET',filter,manager),200);
    assert.equal(discoveredStops.state,'choose_stops');
    assert.deepEqual(discoveredStops.candidates.map((row:{id:string})=>row.id),[comparisonStop,stopId]);
    check(await call('GET',comparePath,cashier),403);
    check(await call('GET',comparePath,outsider,undefined,outsider.currentTenantId),404);
    check(await call('GET',filter+'&stops='+stopId+','+stopId,manager),400);
    check(await call('GET',comparePath.replace('2026-12-12','2026-12-13'),manager),404);
    const compareUnreviewed=check(await call('GET',comparePath,manager),200);
    assert.equal(compareUnreviewed.state,'withheld');
    assert.equal(compareUnreviewed.totals,null);
    const compareBasis=check(await call('GET',secondLedger,manager),200).basisDigest;
    check(await call('PUT',secondLedger+'/reviews/'+randomUUID(),manager,{...confirm,basisDigest:compareBasis}),201);
    const compared=check(await call('GET',comparePath,manager),200);
    assert.equal(compared.state,'reviewed');
    assert.deepEqual(compared.window,{from:'2026-12-12',through:'2026-12-13'});
    assert.deepEqual(compared.totals,{grossCents:'4620',refundCents:'0',netAfterRefundsCents:'4620',
      beforeTaxAndTipsCents:'4000',taxCents:'320',tipCents:'300',reviewedContributionCents:'3440',originalItemSalesCents:'4000',originalTaxCents:'320',originalTipCents:'300',refundItemCents:'0',refundTaxCents:'0',refundTipCents:'0',foodCents:'300',laborCents:'200',feesCents:'60'});
    await db.execute(sql`UPDATE food_register_drawers SET opened_at=(SELECT opened_at FROM food_register_drawers
      WHERE tenant_id=${t} AND id=${cleanDrawer}) WHERE tenant_id=${t} AND id=${comparisonDrawer}`);
    const overlapResult=check(await call('GET',comparePath,manager),200);
    assert.equal(overlapResult.state,'withheld');
    assert.equal(overlapResult.totals,null);
    assert.ok(overlapResult.rows.every((row:{status:string;cash:unknown})=>row.status==='overlap'&&row.cash===null));
    await db.execute(sql`UPDATE food_register_drawers SET opened_at=${compareOpening.openedAt}::timestamptz
      WHERE tenant_id=${t} AND id=${comparisonDrawer}`);
    assert.equal(check(await call('GET',comparePath,manager),200).state,'reviewed');
    await(async()=>{
      const truckStation=randomUUID(),truckStop=randomUUID(),truckDrawer=randomUUID(),truckMenu=randomUUID();
      const register='/stations/'+truckStation,truckDetail='/stop-ledgers/'+truckStop;
      await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES(${truckStop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Paired closed station','closed',${closedData}::jsonb),
        (${randomUUID()},${t},${manager.id},'food-truck-ops','industry_v1:event_actuals','Paired direct costs','recorded',
         ${JSON.stringify({eventId:truckStop,salesCents:999999,foodCents:100,laborCents:50,feesCents:10})}::jsonb)`);
      check(await call('PUT',register,manager,{...setup,label:'Second truck for paired close'}),201);
      check(await call('PUT',register+'/menus/'+truckMenu,manager,{...definition,taxBasisPoints:0}),201);
      check(await call('PUT',register+'/drawers/'+truckDrawer,cashier,{floatCents:1000}),201);
      const cash='/drawers/'+truckDrawer,tx=cash+'/orders/'+randomUUID();
      const frozen=check(await call('PUT',tx,cashier,{...orderInput,expectedMenuId:truckMenu,tipCents:50}),201);
      check(await call('POST',tx+'/cash',cashier,{operationId:'paired-truck-synthetic',expectedVersion:1,receivedCents:frozen.remainingCents}),200);
      check(await call('PUT',cash+'/close',cashier,{countedCents:1000+frozen.remainingCents}),201);
      check(await call('PUT',truckDetail+'/drawers/'+truckDrawer+'/'+randomUUID(),manager,link),201);
      const query=new URLSearchParams({left:comparisonStation,right:truckStation,from:'2026-12-12',through:'2026-12-13'});
      const path='/station-pair-comparison?'+query;
      const exact=path+'&leftStops='+stopId+'&rightStops='+truckStop;
      const discoveredPair=check(await call('GET',path,manager),200);
      assert.equal(discoveredPair.state,'choose_stops');assert.deepEqual(discoveredPair.right.candidates.map((row:{id:string})=>row.id),[truckStop]);
      check(await call('GET',exact,cashier),403);check(await call('GET',exact,outsider,undefined,outsider.currentTenantId),404);
      check(await call('GET',exact.replace(truckStop,stopId),manager),400);
      check(await call('GET',exact.replace(truckStop,comparisonStop),manager),404);
      const held=check(await call('GET',exact,manager),200);
      assert.equal(held.state,'withheld');assert.equal(held.left.totals,null);assert.equal(held.right.totals,null);
      assert.equal(held.right.rows[0].status,'needs_review');
      const digest=check(await call('GET',truckDetail,manager),200).basisDigest;
      check(await call('PUT',truckDetail+'/reviews/'+randomUUID(),manager,{...confirm,basisDigest:digest}),201);
      const pair=check(await call('GET',exact,manager),200);
      assert.equal(pair.state,'reviewed');assert.equal('totals' in pair,false);
      assert.equal(pair.left.totals.reviewedContributionCents,'1650');
      assert.equal(pair.right.totals.reviewedContributionCents,String(frozen.remainingCents-50-160));
      assert.equal(pair.right.totals.tipCents,'50');assert.equal(pair.right.totals.taxCents,'0');
      assert.equal(pair.identityFailure,null);
      const unknown=await call('GET',exact.replace(truckStation,randomUUID()),manager);
      const foreign=await call('GET',exact.replace(truckStation,outsideDesk.split('/').at(-1)!),manager);
      assert.deepEqual(check(unknown,404),check(foreign,404));
      assert.ok(!unknown.body.includes('Second truck for paired close'));
    })();
    await db.execute(sql`UPDATE module_workflow_items SET data=${JSON.stringify({...expenses,foodCents:201})}::jsonb,version=version+1
      WHERE tenant_id=${t} AND id=${actualsId}`);
    assert.equal(check(await call('GET',stopLedger,manager),200).state,'needs_review');
    assert.equal(check(await call('GET',reviewedExport,manager),409).code,'REGISTER_STOP_REVIEW_CHANGED');
    assert.equal(check(await call('GET',itemTrace,manager),200).rows[0].contributionCents,null);
    assert.equal(check(await call('GET',evidencePath,manager),200).evidence.rows[0].contributionCents,null);
    check(await call('PUT',stopLedger+'/reviews/'+randomUUID(),manager,confirm),409);
    check(await call('PUT',stopLedger+'/drawers/'+cleanDrawer+'/'+randomUUID(),manager,
      {action:'unlink',revision:1,reason:'Remove allocation for fixture correction'}),201);
    assert.equal(check(await call('GET',stopLedger,manager),200).state,'no_drawers');
    const balancedRefundDrawer=randomUUID(), balancedRefundOrder=randomUUID(), returnId=randomUUID();
    check(await call('PUT',cleanStation+'/drawers/'+balancedRefundDrawer,cashier,{floatCents:10000}),201);
    const refundSale='/drawers/'+balancedRefundDrawer+'/orders/'+balancedRefundOrder;
    check(await call('PUT',refundSale,cashier,{...orderInput,expectedMenuId:cleanMenu,tipCents:100,
      lines:[{itemId:'plain',variantId:'regular',quantity:1,modifierIds:[]}]}),201);
    const refundPaid=check(await call('POST',refundSale+'/cash',cashier,
      {operationId:'balanced-classification-sale',expectedVersion:1,receivedCents:2500}),200);
    const returned='/drawers/'+balancedRefundDrawer+'/receipts/'+refundPaid.receiptId+'/cash-refunds/'+returnId;
    const returnEvidence=check(await call('PUT',returned,manager,{amountCents:250,reason:'Synthetic documented return'}),201);
    assert.equal(check(await call('PUT','/drawers/'+balancedRefundDrawer+'/close',cashier,{countedCents:12010}),201).varianceCents,0);
    check(await call('PUT',refundLedger+'/drawers/'+balancedRefundDrawer+'/'+randomUUID(),manager,link),201);
    await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES(${randomUUID()},${t},${manager.id},'food-truck-ops','industry_v1:event_actuals','Refund example verified costs','recorded',
        ${JSON.stringify({...expenses,eventId:refundStopId,foodCents:200,laborCents:100,feesCents:50})}::jsonb)`);
    const unallocated=check(await call('GET',refundLedger,manager),200);
    assert.equal(unallocated.state,'refund_allocation_unknown');
    assert.ok(unallocated.cash.refundCents>0);
    assert.equal(unallocated.cash.beforeTaxAndTipsCents,null);
    assert.equal(unallocated.contributionCents,null);
    check(await call('GET',stopReviewExportPath(refundLedger,unallocated.basisDigest,randomUUID()),manager),409);
    const refundItemTrace=check(await call('GET',refundLedger+'/item-trace',manager),200);
    assert.ok(refundItemTrace.register.refundCents>0);
    assert.ok(refundItemTrace.rows.length>0);
    assert.equal(refundItemTrace.state,'refunds_unallocated');
    assert.ok(refundItemTrace.rows.every((row:{contributionCents:unknown})=>row.contributionCents===null));
    const splitAt=cleanStation+returned+'/split-evidence/'+randomUUID();
    const splitInput={expectedRefundCents:250,itemsCents:200,taxCents:40,tipCents:10,
      sourceDate:returnEvidence.recordedAt.slice(0,10),sourceRef:'SYN-STOP-RETURN',evidenceConfirmed:true};
    check(await call('PUT',splitAt,manager,splitInput),201);
    const classified=check(await call('GET',refundLedger,manager),200);
    assert.equal(classified.state,'needs_review');
    assert.notEqual(classified.basisDigest,unallocated.basisDigest);
    assert.deepEqual(classified.refundCategories,{refundCount:1,itemsCents:200,taxCents:40,tipCents:10});
    assert.deepEqual([classified.cash.beforeTaxAndTipsCents,classified.cash.taxCents,classified.cash.tipCents],[1800,120,90]);
    assert.equal(classified.cash.netAfterRefundsCents,2010);assert.equal(classified.contributionCents,null);
    check(await call('PUT',refundLedger+'/reviews/'+randomUUID(),manager,{...confirm,basisDigest:unallocated.basisDigest}),409);
    const refundReview=check(await call('PUT',refundLedger+'/reviews/'+randomUUID(),manager,
      {...confirm,basisDigest:classified.basisDigest}),201);
    assert.equal(refundReview.contributionCents,1450);
    assert.equal(check(await call('GET',refundLedger,manager),200).contributionCents,1450);
    const refundExportPath=stopReviewExportPath(refundLedger,classified.basisDigest,refundReview.id);
    const refundBeforeExport=await ledgerCounts();
    const refundExport=check(await call('GET',refundExportPath,manager),200);
    assert.equal(refundExport.stopId,refundStopId);assert.equal(refundExport.tenantId,t);
    assert.deepEqual(refundExport.report.cash,{grossCents:2260,refundCents:250,netAfterRefundsCents:2010,
      beforeTaxAndTipsCents:1800,taxCents:120,tipCents:90,receipts:1,recipeCoveredReceipts:1,varianceDrawers:0});
    assert.deepEqual(refundExport.report.costs,{foodCents:200,laborCents:100,feesCents:50});
    assert.deepEqual(refundExport.report.refundCategories,{refundCount:1,itemsCents:200,taxCents:40,tipCents:10});
    assert.equal(refundExport.report.contributionCents,1450);
    assert.deepEqual(await ledgerCounts(),refundBeforeExport);
    const stillUnknownItems=check(await call('GET',refundLedger+'/item-trace',manager),200);
    assert.equal(stillUnknownItems.state,'refunds_unallocated');
    assert.ok(stillUnknownItems.rows.every((row:{contributionCents:unknown})=>row.contributionCents===null));
    try{
      await db.execute(sql`UPDATE food_cash_refund_splits SET items_cents=0,tax_cents=250,tip_cents=0
        WHERE tenant_id=${t} AND drawer_id=${balancedRefundDrawer} AND refund_id=${returnId}::uuid`);
      const bad=check(await call('GET',refundLedger,manager),200);
      assert.equal(bad.state,'refund_allocation_unknown');assert.equal(bad.contributionCents,null);
      assert.equal('refundCategories' in bad,false);
      assert.equal(check(await call('GET',refundExportPath,manager),409).code,'REGISTER_STOP_REVIEW_CHANGED');
    }finally{
      await db.execute(sql`UPDATE food_cash_refund_splits SET items_cents=200,tax_cents=40,tip_cents=10
        WHERE tenant_id=${t} AND drawer_id=${balancedRefundDrawer} AND refund_id=${returnId}::uuid`);
    }

    console.info('FT-review-export: signed manager exact review export, role/tenant and stale basis/unknown return denied; cash/review counts unchanged.');
    const offerDrawer=randomUUID(), offerOrder=randomUUID();
    const offerDesk='/drawers/'+offerDrawer, offerPath=offerDesk+'/orders/'+offerOrder;
    const frozenOrder={...orderInput,expectedMenuId:cleanMenu,tipCents:100,
      lines:[{itemId:'plain',variantId:'regular',quantity:1,modifierIds:[]}]};
    check(await call('PUT',cleanStation+'/drawers/'+offerDrawer,cashier,{floatCents:10000}),201);
    const heldForOffer=check(await call('PUT',offerPath,cashier,frozenOrder),201);
    const offer={amountCents:500,expectedVersion:1,reason:'Manager-approved customer accommodation'};
    const approvalPath=offerPath+'/discount/'+randomUUID();
    check(await call('GET',offerDesk+'/discount-candidates',cashier),403);
    const candidates=check(await call('GET',offerDesk+'/discount-candidates',manager),200).tickets;
    assert.deepEqual(candidates,[{orderId:offerOrder,version:1,subtotalCents:2000,taxCents:160,totalCents:2260,limitCents:1000}]);
    check(await call('PUT',approvalPath,cashier,offer),403);
    check(await call('PUT',approvalPath,outsider,offer,outsider.currentTenantId),404);
    check(await call('PUT',approvalPath,manager,{...offer,quote:{taxCents:0}}),400);
    assert.equal(check(await call('PUT',approvalPath,manager,{...offer,amountCents:1001}),409).code,'REGISTER_DISCOUNT_LIMIT');
    const approvals=await Promise.all([call('PUT',approvalPath,manager,offer),call('PUT',approvalPath,manager,offer)]);
    assert.deepEqual(approvals.map(result=>result.statusCode).sort(),[200,201]);
    const approved=approvals[0].json();
    assert.deepEqual(approvals[1].json(),approved);
    assert.equal(approved.actorId,manager.id);
    assert.deepEqual(approved.originalQuote,heldForOffer.quote);
    assert.deepEqual(approved.discountedQuote,{...heldForOffer.quote,discountCents:500,taxableCents:1500,taxCents:120,totalCents:1720});
    assert.equal(approved.version,2);
    assert.equal(check(await call('GET',offerPath,cashier),200).remainingCents,1720);
    assert.equal(check(await call('POST',offerPath+'/cash',cashier,{operationId:'old-undiscounted',expectedVersion:1,receivedCents:2500}),409).code,
      'REGISTER_VERSION_CONFLICT');
    const firstOffer={operationId:'discount-split',expectedVersion:2,receivedCents:500};
    const installment=check(await call('POST',offerPath+'/cash',cashier,firstOffer),200);
    assert.equal(installment.version,3);assert.equal(installment.remainingCents,1220);assert.equal(installment.receiptId,null);
    assert.deepEqual(check(await call('POST',offerPath+'/cash',cashier,firstOffer),200),installment);
    assert.equal(check(await call('POST',offerPath+'/cash',cashier,{operationId:'stale-discount-split',expectedVersion:2,receivedCents:1500}),409).code,
      'REGISTER_VERSION_CONFLICT');
    const stillUnpaid=check(await call('GET',offerPath,cashier),200);
    assert.equal(stillUnpaid.version,3);assert.equal(stillUnpaid.remainingCents,1220);assert.equal(stillUnpaid.discountSplitAllowed,true);
    const settledOffer=check(await call('POST',offerPath+'/cash',cashier,
      {operationId:'discount-full',expectedVersion:3,receivedCents:1500}),200);
    assert.equal(settledOffer.changeCents,280);
    const saleReceiptPath=offerDesk+'/receipts/'+settledOffer.receiptId;
    const saleReceipt=check(await call('GET',saleReceiptPath,cashier),200);
    assert.deepEqual(saleReceipt.quote,approved.discountedQuote);
    assert.equal(saleReceipt.totalCents,1720);
    assert.deepEqual(saleReceipt.tenders.map((t:any)=>[t.receivedCents,t.appliedCents,t.changeCents]),[[500,500,0],[1500,1220,280]]);
    assert.equal(JSON.stringify(saleReceipt).includes(offer.reason),false);
    assert.deepEqual(check(await call('GET',offerPath+'/discount',manager),200),approved);
    check(await call('GET',offerPath+'/discount',cashier),403);
    assert.deepEqual(check(await call('PUT',approvalPath,manager,offer),200),approved);
    assert.equal(check(await call('PUT',offerPath+'/discount/'+randomUUID(),manager,{...offer,expectedVersion:3}),409).code,
      'REGISTER_DISCOUNT_TENDER_PRESENT');
    check(await call('PUT',approvalPath,manager,{...offer,reason:'Different approval'}),409);
    const partialOffer=offerDesk+'/orders/'+randomUUID();
    check(await call('PUT',partialOffer,cashier,frozenOrder),201);
    check(await call('POST',partialOffer+'/cash',cashier,{operationId:'before-discount',expectedVersion:1,receivedCents:100}),200);
    assert.equal(check(await call('PUT',partialOffer+'/discount/'+randomUUID(),manager,{...offer,expectedVersion:2}),409).code,
      'REGISTER_DISCOUNT_TENDER_PRESENT');
    assert.equal(check(await call('PUT',partialOffer+'/discount/'+randomUUID(),manager,{compLineIndex:0,expectedVersion:2,
      reason:'Comp must not follow a tender'}),409).code,'REGISTER_DISCOUNT_TENDER_PRESENT');
    check(await call('PUT',saleReceiptPath+'/cash-refunds/'+randomUUID(),manager,{amountCents:1,reason:'Independent refund test'}),201);
    assert.deepEqual(check(await call('GET',saleReceiptPath,cashier),200),saleReceipt);
    const compStation='/stations/'+randomUUID(), compDrawer=randomUUID(), compMenu=randomUUID(), compOrder=randomUUID();
    const compBase='/drawers/'+compDrawer, compPath=compBase+'/orders/'+compOrder,compRef=compPath+'/discount/'+randomUUID();
    check(await call('PUT',compStation,manager,{...setup,label:'Synthetic one-line comp'}),201);
    check(await call('PUT',compStation+'/menus/'+compMenu,manager,{...definition,taxBasisPoints:800,favoriteItemIds:['entree'],
      items:[{...salsa,id:'entree',name:'Synthetic entree',variants:[{id:'regular',name:'Regular',priceCents:2000}]},
        {...salsa,id:'drink',name:'Synthetic drink',variants:[{id:'regular',name:'Regular',priceCents:500}]}]}),201);
    check(await call('PUT',compStation+'/drawers/'+compDrawer,cashier,{floatCents:1000}),201);
    const compHeld=check(await call('PUT',compPath,cashier,{...orderInput,expectedMenuId:compMenu,tipCents:0,
      lines:[{itemId:'entree',variantId:'regular',quantity:1,modifierIds:[]},{itemId:'drink',variantId:'regular',quantity:1,modifierIds:[]}]}),201);
    assert.equal(compHeld.quote.totalCents,2700);
    const compChoices=check(await call('GET',compBase+'/discount-candidates',manager),200).tickets[0].compLines;
    const compIndex=compChoices.find((line:{name:string})=>line.name==='Synthetic entree').index;
    const compInput={compLineIndex:compIndex,expectedVersion:1,reason:'Manager verified wrong initial item'};
    check(await call('PUT',compRef,cashier,compInput),403);
    check(await call('PUT',compRef,outsider,compInput,outsider.currentTenantId),404);
    check(await call('PUT',compRef,manager,{...compInput,amountCents:2000}),400);
    check(await call('PUT',compRef,manager,{...compInput,compLineIndex:49}),409);
    const compAttempts=await Promise.all([call('PUT',compRef,manager,compInput),call('PUT',compRef,manager,compInput)]);
    assert.deepEqual(compAttempts.map(response=>response.statusCode).sort(),[200,201]);
    assert.deepEqual(compAttempts[0].json(),compAttempts[1].json());
    const compApproval=compAttempts[0].json();
    assert.deepEqual(compApproval.originalQuote,compHeld.quote);
    assert.deepEqual(compApproval.discountedQuote,{...compHeld.quote,compLineIndex:compIndex,discountCents:2000,taxableCents:500,taxCents:40,totalCents:540});
    check(await call('PUT',compRef,manager,{...offer,amountCents:2000,reason:compInput.reason}),409);
    const compMoney={operationId:'one-comp-full',expectedVersion:3,receivedCents:500};
    const compPartial=check(await call('POST',compPath+'/cash',cashier,{operationId:'one-comp-part',expectedVersion:2,receivedCents:100}),200);
    assert.equal(compPartial.remainingCents,440);assert.equal(compPartial.receiptId,null);
    const compPaid=check(await call('POST',compPath+'/cash',cashier,compMoney),200);
    assert.equal(compPaid.changeCents,60);
    assert.deepEqual(check(await call('POST',compPath+'/cash',cashier,compMoney),200),compPaid);
    const compReceiptUrl=compBase+'/receipts/'+compPaid.receiptId;
    const compReceipt=check(await call('GET',compReceiptUrl,cashier),200);
    assert.deepEqual(compReceipt.quote,compApproval.discountedQuote);
    assert.deepEqual(compReceipt.tenders.map((t:any)=>[t.receivedCents,t.appliedCents,t.changeCents]),[[100,100,0],[500,440,60]]);
    assert.equal(JSON.stringify(compReceipt).includes(compInput.reason),false);
    check(await call('PUT',compReceiptUrl+'/cash-refunds/'+randomUUID(),manager,{amountCents:40,reason:'Separate unallocated cashier refund'}),201);
    assert.deepEqual(check(await call('GET',compReceiptUrl,cashier),200),compReceipt);
    const compClose=check(await call('PUT',compBase+'/close',cashier,{countedCents:1500}),201);
    assert.equal(compClose.appliedCashCents,540);
    assert.equal(compClose.refundedCashCents,40);
    assert.equal(compClose.expectedCents,1500);
    assert.equal(compClose.varianceCents,0);
    assert.deepEqual(check(await call('PUT',compRef,manager,compInput),200),compApproval);
    {
      const rs=randomUUID(),rm=randomUUID(),rd=randomUUID(),ro=randomUUID(),spot='/stations/'+rs,desk='/drawers/'+rd+'/orders/'+ro;
      check(await call('PUT',spot,manager,{...setup,label:'Reviewed pickup removal fixture'}),201);
      check(await call('PUT',spot+'/menus/'+rm,manager,definition),201);
      check(await call('PUT',spot+'/drawers/'+rd,cashier,{floatCents:1000}),201);
      check(await call('PUT',desk,cashier,{...orderInput,expectedMenuId:rm}),201);
      const paid=check(await call('POST',desk+'/cash',cashier,{operationId:'reviewed-pickup-removal-fixture',expectedVersion:1,receivedCents:700}),200).receiptId;
      const display=spot+'/pickup-display',code=check(await call('PUT',display+'/receipts/'+paid,cashier,{}),201).code;
      const closePath='/drawers/'+rd+'/close',closeReview=check(await call('GET',closePath+'/review',cashier),200);assert.equal(closeReview.ready,false);assert.deepEqual(closeReview.pendingPickupCodes,[code]);assert.equal(check(await call('PUT',closePath,cashier,{countedCents:1700}),409).code,'REGISTER_DRAWER_PICKUPS_PENDING');check(await call('GET',closePath+'/review',coworker),404);
      const command=randomUUID(),path=display+'/entries/'+code+'/reviewed-removal/'+command;
      const input={expectedActorId:cashier.id,expectedState:'ready',reason:'customer_no_show',confirmedNotHandedOff:true};
      const verifyPath=path+'?'+new URLSearchParams({expectedActorId:cashier.id,expectedState:'ready'});
      const notReady=check(await call('GET',verifyPath,cashier),200);assert.equal(notReady.state,'not_recorded');assert.equal(notReady.retryAllowed,false);assert.equal(notReady.receipt,null);
      check(await call('GET',verifyPath,manager),404);check(await call('GET',verifyPath,coworker),404);
      check(await call('PUT',path,cashier,input),409);check(await call('PUT',path,coworker,{...input,expectedActorId:coworker.id}),404);
      for(const lane of ['hot','cold'])check(await call('PUT',spot+'/kitchen/'+lane+'/tickets/'+rd+'/'+ro+'/action',manager,{action:'ready',revision:0,commandId:randomUUID()}),200);
      const before=check(await call('GET',display+'/board',cashier),200);assert.deepEqual(before.ready,[code]);
      const readyToRetry=check(await call('GET',verifyPath,cashier),200);assert.equal(readyToRetry.state,'not_recorded');assert.equal(readyToRetry.retryAllowed,true);
      const saved=check(await call('PUT',path,cashier,input),201);assert.equal(saved.action,'dismissed');assert.equal(saved.input.reason,'customer_no_show');
      const recovered=check(await call('GET',verifyPath,cashier),200);assert.equal(recovered.state,'recorded');assert.equal(recovered.retryAllowed,false);assert.deepEqual(recovered.receipt,saved);check(await call('GET',verifyPath,manager),404);
      assert.deepEqual(check(await call('PUT',path,cashier,input),200),saved);
      check(await call('PUT',path,cashier,{...input,reason:'customer_declined'}),409);
      check(await call('PUT',display+'/entries/'+code,cashier,{action:'collected',commandId:randomUUID()}),409);
      assert.deepEqual(check(await call('GET',display+'/board',cashier),200),{ready:[]});
      const row=check(await call('GET',display+'/staff-queue',manager),200).entries.find((v:any)=>v.code===code);
      assert.equal(row.state,'dismissed');assert.equal(row.removalReason,'customer_no_show');
      const readyClose=check(await call('GET',closePath+'/review',cashier),200);assert.equal(readyClose.ready,true);assert.equal(readyClose.pendingPickupCodes,undefined);assert.notEqual(readyClose.basis,closeReview.basis);assert.equal(check(await call('PUT',closePath,cashier,{countedCents:1700,reviewBasis:closeReview.basis}),409).code,'REGISTER_DRAWER_CLOSE_REVIEW_CHANGED');const actualClose=check(await call('PUT',closePath,cashier,{countedCents:1567,reviewBasis:readyClose.basis}),201);assert.equal(actualClose.varianceCents,0);
      const ledger=await db.execute(sql`SELECT (SELECT count(*)::int FROM food_register_cash_postings WHERE tenant_id=${t} AND drawer_id=${rd}) AS sales,
       (SELECT count(*)::int FROM food_register_cash_refunds WHERE tenant_id=${t} AND drawer_id=${rd}) AS refunds`);assert.deepEqual(ledger.rows[0],{sales:1,refunds:0});
      // A previously admitted, now refunded pickup is not eligible for handoff.
      // Keep the original station authority and one immutable reviewed removal.
      const refundDrawer=randomUUID(),refundOrder=randomUUID(),refundDesk='/drawers/'+refundDrawer+'/orders/'+refundOrder;
      check(await call('PUT',spot+'/drawers/'+refundDrawer,cashier,{floatCents:1000}),201);
      check(await call('PUT',refundDesk,cashier,{...orderInput,expectedMenuId:rm}),201);
      const refundPaid=check(await call('POST',refundDesk+'/cash',cashier,{operationId:'reviewed-exception-removal',expectedVersion:1,receivedCents:700}),200).receiptId;
      const refundCode=check(await call('PUT',display+'/receipts/'+refundPaid,cashier,{}),201).code;
      const originalPath='/drawers/'+refundDrawer+'/receipts/'+refundPaid,original=check(await call('GET',originalPath,cashier),200);
      check(await call('PUT',originalPath+'/cash-refunds/'+randomUUID(),manager,{amountCents:1,reason:'Documented exception fixture'}),201);
      const exception=check(await call('GET',display+'/staff-queue',cashier),200).entries.find((r:any)=>r.code===refundCode);
      assert.equal(exception.state,'refunded');assert.equal(exception.canCollect,false);assert.equal(exception.canDismiss,true);
      const exceptionPath=display+'/entries/'+refundCode+'/reviewed-removal/'+randomUUID(),exceptionInput={expectedActorId:cashier.id,expectedState:'refunded',reason:'staff_verified_no_handoff',confirmedNotHandedOff:true};
      check(await call('PUT',exceptionPath,cashier,{...exceptionInput,reason:'customer_no_show'}),400);
      check(await call('PUT',exceptionPath,coworker,{...exceptionInput,expectedActorId:coworker.id}),404);
      check(await call('PUT',exceptionPath,cashier,{...exceptionInput,expectedState:'drawer-closed'}),409);
      const exceptionRead=exceptionPath+'?'+new URLSearchParams({expectedActorId:cashier.id,expectedState:'refunded'});
      assert.equal(check(await call('GET',exceptionRead,cashier),200).retryAllowed,true);
      const exceptionReceipt=check(await call('PUT',exceptionPath,cashier,exceptionInput),201);
      assert.deepEqual(check(await call('PUT',exceptionPath,cashier,exceptionInput),200),exceptionReceipt);
      assert.deepEqual(check(await call('GET',exceptionRead,cashier),200).receipt,exceptionReceipt);
      assert.deepEqual(check(await call('GET',originalPath,cashier),200),original);
      assert.equal(check(await call('GET',display+'/staff-queue',cashier),200).entries.find((r:any)=>r.code===refundCode).removalReason,'staff_verified_no_handoff');
      const exceptionClose=check(await call('PUT','/drawers/'+refundDrawer+'/close',cashier,{countedCents:1566}),201);
      assert.equal(exceptionClose.appliedCashCents,567);assert.equal(exceptionClose.refundedCashCents,1);assert.equal(exceptionClose.varianceCents,0);
    }
    const expediteStation=randomUUID(),expediteMenu=randomUUID(),expediteDrawer=randomUUID();
    const expediteSpot='/stations/'+expediteStation,expHot=expediteSpot+'/kitchen/hot';
    const [ordinaryId,expeditedId]=[randomUUID(),randomUUID()];
    const expediteOrder='/drawers/'+expediteDrawer+'/orders/';
    const expeditePath=(id:string)=>expHot+'/tickets/'+expediteDrawer+'/'+id+'/expedite';
    check(await call('PUT',expediteSpot,manager,{...setup,label:'Expedite fixture station'}),201);
    check(await call('PUT',expediteSpot+'/menus/'+expediteMenu,manager,{...definition,taxBasisPoints:0,favoriteItemIds:['exp-item'],
      items:[{...salsa,id:'exp-item',name:'Expedite fixture entree',prepLane:'hot',variants:[{id:'regular',name:'Regular',priceCents:500}]}]}),201);
    check(await call('PUT',expediteSpot+'/drawers/'+expediteDrawer,cashier,{floatCents:1000}),201);
    check(await call('PUT',expHot+'/assignment',manager,staff(cashier.id,0)),200);
    const askPriority={action:'request',ticketRevision:0,revision:0,commandId:randomUUID(),reason:'Private manager expedite request'};
    for(const expId of [ordinaryId,expeditedId]){
      check(await call('PUT',expediteOrder+expId,cashier,{...orderInput,expectedMenuId:expediteMenu,tipCents:0,
        lines:[{itemId:'exp-item',variantId:'regular',quantity:1,modifierIds:[]}]}),201);
      check(await call('PUT',expeditePath(expId),manager,askPriority),404);
      check(await call('POST',expediteOrder+expId+'/cash',cashier,{operationId:'expedite-fixture-sale',expectedVersion:1,receivedCents:500}),200);
    }
    const priorQueue=check(await call('GET',expHot,cashier),200);
    assert.deepEqual(priorQueue.tickets.map((row:{orderId:string})=>row.orderId),[ordinaryId,expeditedId]);
    const delayPath=expeditePath(expeditedId).replace('/expedite','/delay'),delay={action:'report',reason:'ingredient_wait',ticketRevision:0,expectedDelayId:null,commandId:randomUUID()};
    check(await call('PUT',delayPath,coworker,delay),404);check(await call('PUT',delayPath,outsider,delay,outsider.currentTenantId),404);
    const delayed=check(await call('PUT',delayPath,cashier,delay),201);
    assert.deepEqual(check(await call('PUT',delayPath,cashier,delay),200),delayed);
    check(await call('PUT',delayPath,cashier,{...delay,reason:'equipment_wait'}),409);
    const visibleDelay=check(await call('GET',expHot,manager),200).tickets.find((r:any)=>r.orderId===expeditedId);
    assert.equal(visibleDelay.delay.reason,'ingredient_wait');assert.equal(visibleDelay.readyAt,null);assert.equal(visibleDelay.revision,0);assert.equal('actorId' in visibleDelay.delay,false);
    const delayReviewPath=delayPath+'-review',delayReview={commandId:randomUUID(),ticketRevision:0,delayId:delayed.commandId,nextAction:'hold_for_ingredient'};
    check(await call('PUT',delayReviewPath,cashier,delayReview),403);check(await call('PUT',delayReviewPath,outsider,delayReview,outsider.currentTenantId),404);
    const reviewedDelay=check(await call('PUT',delayReviewPath,manager,delayReview),201);assert.deepEqual(check(await call('PUT',delayReviewPath,manager,delayReview),200),reviewedDelay);
    check(await call('PUT',delayReviewPath,manager,{...delayReview,nextAction:'manager_followup'}),409);
    const reviewedLane=check(await call('GET',expHot,cashier),200).tickets.find((r:any)=>r.orderId===expeditedId);assert.deepEqual(reviewedLane.delay.review,{nextAction:'hold_for_ingredient',recordedAt:reviewedDelay.recordedAt});assert.equal(reviewedLane.readyAt,null);assert.equal(reviewedLane.revision,0);
    const clearDelay={action:'clear',reason:null,ticketRevision:0,expectedDelayId:delayed.commandId,commandId:randomUUID()};
    check(await call('PUT',delayPath,manager,clearDelay),201);
    check(await call('PUT',delayReviewPath,manager,{...delayReview,commandId:randomUUID()}),409);
    check(await call('PUT',delayPath,cashier,{...delay,commandId:randomUUID()}),409);
    assert.equal(check(await call('GET',expHot,cashier),200).tickets.find((r:any)=>r.orderId===expeditedId).delay.action,'clear');
    // Two actual paid delayed lane tickets: manager coordination is atomic,
    // exact-replay only, and cannot advance either prep revision or cash.
    const delayAt=(id:string)=>expeditePath(id).replace('/expedite','/delay');
    const ordinaryDelay={...delay,reason:'equipment_wait',commandId:randomUUID()};
    const secondDelay={...delay,reason:'prep_capacity',expectedDelayId:clearDelay.commandId,commandId:randomUUID()};
    check(await call('PUT',delayAt(ordinaryId),cashier,ordinaryDelay),201);
    check(await call('PUT',delayAt(expeditedId),cashier,secondDelay),201);
    const coordination=expHot+'/delay-review-batch';
    assert.deepEqual(check(await call('GET',coordination,manager),200),{actorId:manager.id,stationId:expediteStation,lane:'hot'});
    const batch={batchId:randomUUID(),expectedActorId:manager.id,entries:[
      {drawerId:expediteDrawer,orderId:ordinaryId,input:{commandId:randomUUID(),ticketRevision:0,delayId:ordinaryDelay.commandId,nextAction:'manager_check_equipment'}},
      {drawerId:expediteDrawer,orderId:expeditedId,input:{commandId:randomUUID(),ticketRevision:0,delayId:secondDelay.commandId,nextAction:'coordinate_prep_capacity'}}]};
    check(await call('PUT',coordination,cashier,{...batch,expectedActorId:cashier.id}),403);
    check(await call('PUT',coordination,manager,{...batch,expectedActorId:cashier.id}),404);
    check(await call('PUT',coordination,manager,{...batch,entries:[batch.entries[0],{...batch.entries[1],input:{...batch.entries[1].input,ticketRevision:1}}]}),409);
    assert.equal(check(await call('GET',expHot,cashier),200).tickets.find((r:any)=>r.orderId===ordinaryId).delay.review,undefined);
    const coordinated=check(await call('PUT',coordination,manager,batch),201);
    assert.equal(coordinated.receipts.length,2);assert.deepEqual(check(await call('PUT',coordination,manager,batch),200),coordinated);
    check(await call('PUT',coordination,manager,{...batch,batchId:randomUUID()}),409);
    const afterCoordination=check(await call('GET',expHot,cashier),200).tickets;
    for(const entry of batch.entries){const row=afterCoordination.find((r:any)=>r.orderId===entry.orderId);assert.equal(row.delay.review.nextAction,entry.input.nextAction);assert.equal(row.revision,0);assert.equal(row.readyAt,null);}
    check(await call('PUT',delayAt(ordinaryId),cashier,{...clearDelay,expectedDelayId:ordinaryDelay.commandId,commandId:randomUUID()}),201);
    check(await call('PUT',delayAt(expeditedId),cashier,{...clearDelay,expectedDelayId:secondDelay.commandId,commandId:randomUUID()}),201);
    check(await call('GET',expeditePath(expeditedId),cashier),403);
    check(await call('PUT',expeditePath(expeditedId),cashier,askPriority),403);
    check(await call('PUT',expeditePath(expeditedId),outsider,askPriority,outsider.currentTenantId),404);
    check(await call('PUT',expeditePath(expeditedId).replace('/hot/','/cold/'),manager,askPriority),404);
    check(await call('PUT',expeditePath(expeditedId),manager,askPriority),201);
    const reviewPriority={action:'approve',ticketRevision:0,revision:1,commandId:randomUUID(),reason:'Second manager confirmed queue priority'};
    assert.equal(check(await call('PUT',expeditePath(expeditedId),manager,reviewPriority),409).code,'KITCHEN_EXPEDITE_REVIEWER_REQUIRED');
    await db.update(tenantUserModuleAccess).set({accessLevel:'manager'}).where(eq(tenantUserModuleAccess.userId,coworker.id));
    const approvalsPriority=await Promise.all([call('PUT',expeditePath(expeditedId),coworker,reviewPriority),call('PUT',expeditePath(expeditedId),coworker,reviewPriority)]);
    assert.deepEqual(approvalsPriority.map(response=>response.statusCode).sort(),[200,201]);
    assert.deepEqual(approvalsPriority[0].json(),approvalsPriority[1].json());
    const priorityQueue=check(await call('GET',expHot,cashier),200);
    assert.equal(priorityQueue.tickets[0].orderId,expeditedId);
    assert.equal(priorityQueue.tickets[0].expedited,true);
    assert.equal(priorityQueue.tickets[0].readyAt,null);
    assert.equal(priorityQueue.tickets[1].orderId,ordinaryId);
    assert.equal(JSON.stringify(priorityQueue).includes(askPriority.reason),false);
    const pageAfterPriority=check(await call('GET',expHot+'?drawerId='+expediteDrawer+'&orderId='+expeditedId,cashier),200);
    assert.deepEqual(pageAfterPriority.tickets.map((row:{orderId:string})=>row.orderId),[ordinaryId]);
    const privatePriority=check(await call('GET',expeditePath(expeditedId),manager),200);
    assert.deepEqual(privatePriority.audit.map((row:{actorId:string;action:string})=>[row.actorId,row.action]),
      [[coworker.id,'approve'],[manager.id,'request']]);
    check(await call('PUT',expeditePath(ordinaryId),manager,{...askPriority,commandId:randomUUID()}),201);
    assert.equal(check(await call('PUT',expeditePath(ordinaryId),coworker,{...reviewPriority,commandId:randomUUID()}),409).code,
      'KITCHEN_EXPEDITE_LANE_BUSY');
    const expediteActivePath=expHot+'/tickets/'+expediteDrawer+'/'+expeditedId+'/action';
    check(await call('PUT',expediteActivePath,cashier,{action:'ready',revision:0,commandId:randomUUID()}),200);
    assert.equal('expedited' in check(await call('GET',expHot+'?state=ready',cashier),200).tickets[0],false);
    check(await call('PUT',expediteActivePath,cashier,{action:'recall',revision:1,commandId:randomUUID()}),200);
    assert.equal(check(await call('GET',expHot,cashier),200).tickets.some((row:{expedited?:boolean})=>row.expedited),false);
    check(await call('PUT',expeditePath(ordinaryId),coworker,{...reviewPriority,commandId:randomUUID()}),201);
    check(await call('PUT',expeditePath(ordinaryId),manager,{action:'withdraw',commandId:randomUUID(),ticketRevision:0,revision:2,
      reason:'No longer requires priority'}),201);
    assert.equal(check(await call('GET',expHot,cashier),200).tickets.some((row:{expedited?:boolean})=>row.expedited),false);
    await db.update(tenantUserModuleAccess).set({accessLevel:'user'}).where(eq(tenantUserModuleAccess.userId,coworker.id));
    const raceOrder=offerDesk+'/orders/'+randomUUID();
    check(await call('PUT',raceOrder,cashier,frozenOrder),201);
    const [outApproval,outCash]=await Promise.all([
      call('PUT',raceOrder+'/discount/'+randomUUID(),manager,offer),
      call('POST',raceOrder+'/cash',cashier,{operationId:'discount-race',expectedVersion:1,receivedCents:2500}),
    ]);
    if(outApproval.statusCode===201){
      assert.equal(check(outCash,409).code,'REGISTER_VERSION_CONFLICT');
      const adjusted=check(await call('GET',raceOrder,cashier),200);
      assert.equal(adjusted.remainingCents,1720);
      assert.equal(check(await call('GET',raceOrder+'/discount',manager),200).version,2);
    }else{
      assert.ok(check(outCash,200).receiptId);
      assert.equal(check(outApproval,409).code,'REGISTER_DISCOUNT_TENDER_PRESENT');
      assert.equal(check(await call('GET',raceOrder,cashier),200).quote.discountCents,0);
      check(await call('GET',raceOrder+'/discount',manager),404);
    }

    // Separate daily measured spoilage incident; failed multi-item loss never changes any prior movement.
    const spoilageIds=[randomUUID(),randomUUID()].sort();
    for(const id of spoilageIds){
      const path=stock+'/ingredients/'+id;
      check(await call('PUT',path,manager,{name:'Spoilage fixture '+id.slice(0,8),unit:'each',lowStockAt:null}),201);
      check(await call('PUT',move(path),manager,{...countStock,quantity:10}),201);
    }
    const spoilagePath=stock+'/waste-batches/'+randomUUID();
    const measuredSpoilage={reason:'Measured delivery spill',additionalOnly:true,measurements:spoilageIds.map(ingredientId=>({ingredientId,unit:'each',revision:1,quantity:2}))};
    check(await call('PUT',spoilagePath,cashier,measuredSpoilage),403);
    check(await call('PUT',spoilagePath,outsider,measuredSpoilage,outsider.currentTenantId),404);
    check(await call('PUT',spoilagePath,manager,{...measuredSpoilage,measurements:[measuredSpoilage.measurements[0],{...measuredSpoilage.measurements[1],quantity:11}]}),409);
    assert.deepEqual(check(await call('GET',stock+'/ingredients/'+spoilageIds[0]+'/movements',manager),200).movements.map((m:{delta:number})=>m.delta),[10]);
    const spoilageSaved=check(await call('PUT',spoilagePath,manager,measuredSpoilage),201);
    assert.deepEqual(spoilageSaved.movements.map((m:{onHand:number})=>m.onHand),[8,8]);
    check(await call('PUT',move(stock+'/ingredients/'+spoilageIds[0]),manager,{...receive,revision:2,quantity:1}),201);
    assert.deepEqual(check(await call('PUT',spoilagePath,manager,measuredSpoilage),200),spoilageSaved);
    check(await call('PUT',spoilagePath,manager,{...measuredSpoilage,reason:'Different loss'}),409);
    assert.deepEqual(check(await call('GET',stock+'/ingredients/'+spoilageIds[0]+'/movements',manager),200).movements.map((m:{delta:number})=>m.delta),[1,-2,10]);
    // Count multiple measured shelf amounts in one station-locked transaction.
    // A blank ingredient is never submitted; a zero is an explicit business measurement.
    const countedIds=[randomUUID(),randomUUID()].sort();
    for(const id of countedIds)check(await call('PUT',stock+'/ingredients/'+id,manager,{name:'Count sheet '+id.slice(0,8),unit:'each',lowStockAt:null}),201);
    const firstCount=stock+'/ingredients/'+countedIds[0],secondCount=stock+'/ingredients/'+countedIds[1];
    check(await call('PUT',move(firstCount),manager,{...countStock,quantity:7}),201);
    const countBatchPath=stock+'/count-batches/'+randomUUID();
    const sheet={reason:'End of shift count',physicallyCounted:true,measurements:[
      {ingredientId:countedIds[0],unit:'each',revision:1,priorOnHand:7,quantity:0},
      {ingredientId:countedIds[1],unit:'each',revision:0,priorOnHand:null,quantity:4}]};
    check(await call('PUT',countBatchPath,cashier,sheet),403);
    check(await call('PUT',countBatchPath,outsider,sheet,outsider.currentTenantId),404);
    check(await call('PUT',countBatchPath,manager,{...sheet,measurements:[sheet.measurements[0],{...sheet.measurements[1],priorOnHand:0}]}),409);
    assert.deepEqual(check(await call('GET',firstCount+'/movements',manager),200).movements.map((m:{delta:number})=>m.delta),[7]);
    assert.deepEqual(check(await call('GET',secondCount+'/movements',manager),200).movements,[]);
    const countBatchSaved=check(await call('PUT',countBatchPath,manager,sheet),201);
    assert.deepEqual(countBatchSaved.movements.map((m:{onHand:number;delta:number})=>[m.onHand,m.delta]),[[0,-7],[4,4]]);
    check(await call('PUT',move(firstCount),manager,{...receive,revision:2,quantity:1}),201);
    assert.deepEqual(check(await call('PUT',countBatchPath,manager,sheet),200),countBatchSaved);
    check(await call('PUT',countBatchPath,manager,{...sheet,reason:'Changed count'}),409);
    assert.deepEqual(check(await call('GET',firstCount+'/movements',manager),200).movements.map((m:{delta:number})=>m.delta),[1,-7,7]);
    // Exact sold ingredient quantities, source dates and cents; no stock movement from recording cost evidence.
    for(const ingredientPath of [companion,supply]){
      const current=check(await call('GET',ingredientPath+'/movements',manager),200).movements[0];
      check(await call('PUT',move(ingredientPath),manager,{kind:'count',quantity:1000,revision:current.revision,reason:'Synthetic batch cost setup'}),201);
    }
    const batchCostOrder=usagePath+randomUUID();
    check(await call('PUT',batchCostOrder,cashier,salsaOrder(1)),201);
    const costSale=check(await call('POST',batchCostOrder+'/cash',cashier,{operationId:'batch-catalog-cost',expectedVersion:1,receivedCents:200}),200);
    const batchCostPath=usageStock+'/drawers/'+usageDrawer+'/receipts/'+costSale.receiptId+'/cost-evidence';
    const usageBefore=check(await call('GET',batchCostPath,manager),200);
    assert.equal(usageBefore.components.length,2);assert.equal(usageBefore.estimatedCents,null);
    const sourceBatch={reviewedSource:true,entries:usageBefore.components.map((c:{ingredientId:string;unit:string;quantity:number})=>({
      ingredientId:c.ingredientId,unit:c.unit,consumedQuantity:c.quantity,purchaseDate:'2000-01-01',sourceRef:'BATCH-'+c.unit,netCents:100,netQuantity:1000
    })).sort((a:{ingredientId:string},b:{ingredientId:string})=>a.ingredientId.localeCompare(b.ingredientId))};
    const batchWrite=batchCostPath+'-batches/'+randomUUID();
    check(await call('PUT',batchWrite,cashier,sourceBatch),403);
    check(await call('PUT',batchWrite,outsider,sourceBatch,outsider.currentTenantId),404);
    check(await call('PUT',batchWrite,manager,{...sourceBatch,entries:[sourceBatch.entries[0],{...sourceBatch.entries[1],purchaseDate:'2099-01-01'}]}),409);
    assert.deepEqual(check(await call('GET',batchCostPath,manager),200),usageBefore);
    const stockBeforeBatch=(await Promise.all([companion,supply].map(path=>call('GET',path+'/movements',manager)))).map(response=>check(response,200));
    const savedCostBatch=check(await call('PUT',batchWrite,manager,sourceBatch),201);
    assert.equal(savedCostBatch.components.length,2);
    assert.equal(check(await call('GET',batchCostPath,manager),200).estimatedCents,'35');
    assert.deepEqual(check(await call('PUT',batchWrite,manager,sourceBatch),200),savedCostBatch);
    check(await call('PUT',batchWrite,manager,{...sourceBatch,entries:[{...sourceBatch.entries[0],netCents:101},sourceBatch.entries[1]]}),409);
    const stockAfterBatch=(await Promise.all([companion,supply].map(path=>call('GET',path+'/movements',manager)))).map(response=>check(response,200));
    assert.deepEqual(stockAfterBatch,stockBeforeBatch);
    // Daily availability changes are independent of cap reservations and existing paid/held quotes.
    const availabilityStation='/stations/'+randomUUID(),availabilityMenu=randomUUID(),availabilityDrawer=randomUUID();
    check(await call('PUT',availabilityStation,manager,{...setup,label:'Synthetic batch availability'}),201);
    check(await call('PUT',availabilityStation+'/menus/'+availabilityMenu,manager,definition),201);
    check(await call('PUT',availabilityStation+'/drawers/'+availabilityDrawer,cashier,{floatCents:100}),201);
    const heldAvailability='/drawers/'+availabilityDrawer+'/orders/'+randomUUID();
    const heldAvailabilityInput={...orderInput,expectedMenuId:availabilityMenu};
    const originalHeldAvailability=check(await call('PUT',heldAvailability,cashier,heldAvailabilityInput),201);
    const activeAvailability=check(await call('GET',availabilityStation+'/menus/active',manager),200);
    const availableItems=activeAvailability.definition.items.slice(0,2).map((item:{id:string})=>{
      const old=activeAvailability.availability.find((r:{itemId:string})=>r.itemId===item.id);
      return {itemId:item.id,revision:old?.revision??0,soldOut:!(old?.soldOut??false)};
    }).sort((a:{itemId:string},b:{itemId:string})=>a.itemId.localeCompare(b.itemId));
    assert.equal(availableItems.length,2);
    const availabilityBatchPath=availabilityStation+'/availability-batches/'+randomUUID();
    const availabilityBatch={expectedMenuId:activeAvailability.id,reviewed:true,entries:availableItems};
    check(await call('PUT',availabilityBatchPath,cashier,availabilityBatch),403);
    check(await call('PUT',availabilityBatchPath,outsider,availabilityBatch,outsider.currentTenantId),404);
    check(await call('PUT',availabilityBatchPath,manager,{...availabilityBatch,entries:[availableItems[0],{...availableItems[1],revision:availableItems[1].revision+1}]}),409);
    assert.deepEqual(check(await call('GET',availabilityStation+'/menus/active',manager),200).availability,activeAvailability.availability);
    const savedAvailabilityBatch=check(await call('PUT',availabilityBatchPath,manager,availabilityBatch),201);
    assert.deepEqual(savedAvailabilityBatch.items,availableItems.map((r:{itemId:string;revision:number;soldOut:boolean})=>({...r,revision:r.revision+1})));
    assert.deepEqual(check(await call('GET',heldAvailability,cashier),200),originalHeldAvailability);
    check(await call('PUT','/drawers/'+availabilityDrawer+'/orders/'+randomUUID(),cashier,heldAvailabilityInput),409);
    const firstBatchItem=savedAvailabilityBatch.items[0];
    check(await call('PUT',availabilityStation+'/availability/'+firstBatchItem.itemId,manager,{expectedMenuId:activeAvailability.id,revision:firstBatchItem.revision,soldOut:!firstBatchItem.soldOut,commandId:randomUUID()}),200);
    assert.deepEqual(check(await call('PUT',availabilityBatchPath,manager,availabilityBatch),200),savedAvailabilityBatch);
    check(await call('PUT',availabilityBatchPath,manager,{...availabilityBatch,entries:[{...availableItems[0],soldOut:!availableItems[0].soldOut},availableItems[1]]}),409);
    {
    // Cashier requests a bounded refund without moving money; independent manager records exact actual returned cash.
    const refundRequestStation='/stations/'+randomUUID(),refundRequestMenu=randomUUID(),refundRequestDrawer=randomUUID();
    check(await call('PUT',refundRequestStation,manager,{...setup,label:'Synthetic refund request'}),201);
    check(await call('PUT',refundRequestStation+'/menus/'+refundRequestMenu,manager,definition),201);
    check(await call('PUT',refundRequestStation+'/drawers/'+refundRequestDrawer,cashier,{floatCents:1000}),201);
    const requestedOrder='/drawers/'+refundRequestDrawer+'/orders/'+randomUUID();
    check(await call('PUT',requestedOrder,cashier,{...orderInput,expectedMenuId:refundRequestMenu}),201);
    const requestedSale=check(await call('POST',requestedOrder+'/cash',cashier,{operationId:'refund-request-sale',expectedVersion:1,receivedCents:1000}),200);
    const requestReceipt='/drawers/'+refundRequestDrawer+'/receipts/'+requestedSale.receiptId;
    const requestRoute=requestReceipt+'/cash-refund-request',requestLedger=requestReceipt+'/cash-refunds';
    const initialRequest=check(await call('GET',requestRoute,cashier),200);
    assert.equal(initialRequest.canRequest,true);assert.equal(initialRequest.refundedCents,0);
    const requestInput={basis:initialRequest.basis,amountCents:50,reason:'Returned original item'};
    const requestId=randomUUID(),requestWrite=requestRoute+'/'+requestId;
    check(await call('PUT',requestWrite,manager,requestInput),404);
    check(await call('GET',requestRoute,outsider,undefined,outsider.currentTenantId),404);
    check(await call('PUT',requestWrite,cashier,{...requestInput,amountCents:initialRequest.totalCents+1}),409);
    const closePath='/drawers/'+refundRequestDrawer+'/close',queuePath=refundRequestStation+'/cash-refund-requests';
    const initialClose=check(await call('GET',closePath+'/review',cashier),200);assert.equal(initialClose.ready,true);
    const asked=check(await call('PUT',requestWrite,cashier,requestInput),201);
    const blockedClose=check(await call('GET',closePath+'/review',cashier),200);assert.equal(blockedClose.pendingRefundRequests,1);assert.equal(blockedClose.ready,false);assert.notEqual(blockedClose.basis,initialClose.basis);
    assert.equal(check(await call('PUT',closePath,cashier,{countedCents:1000+initialRequest.totalCents}),409).code,'REGISTER_DRAWER_REFUND_REQUESTS_PENDING');
    assert.equal(check(await call('PUT',closePath,cashier,{countedCents:1000+initialRequest.totalCents,reviewBasis:initialClose.basis}),409).code,'REGISTER_DRAWER_REFUND_REQUESTS_PENDING');
    check(await call('GET',queuePath,cashier),403);
    check(await call('GET',queuePath,outsider,undefined,outsider.currentTenantId),404);
    const managerQueue=check(await call('GET',queuePath,manager),200);
    assert.equal(managerQueue.stationId,refundRequestStation.split('/').at(-1));assert.equal(managerQueue.requests.length,1);assert.equal(managerQueue.requests[0].id,requestId);assert.equal(managerQueue.requests[0].canRecord,true);assert.equal(managerQueue.requests[0].sourceState,'current');

    assert.equal(asked.status,'pending');assert.deepEqual(check(await call('PUT',requestWrite,cashier,requestInput),200),asked);
    assert.equal(check(await call('GET',requestWrite+'?kind=decision&expectedActorId='+manager.id,manager),200).request.status,'pending');
    check(await call('GET',requestWrite+'?kind=decision&expectedActorId='+cashier.id,manager),404);
    check(await call('GET',requestWrite+'?kind=decision',cashier),404);
    assert.equal(check(await call('GET',requestWrite+'?kind=request&expectedActorId='+cashier.id,cashier),200).request.id,requestId);

    assert.equal(check(await call('GET',requestLedger,cashier),200).totalRefundedCents,0);
    check(await call('PUT',requestLedger+'/'+randomUUID(),manager,{amountCents:50,reason:'Alternate direct refund'}),409);
    const decline={basis:requestInput.basis,outcome:'decline',reason:'Customer retained item',physicallyReturned:false};
    check(await call('PUT',requestWrite+'/decision',cashier,decline),403);
    const declined=check(await call('PUT',requestWrite+'/decision',manager,decline),201);
    assert.equal(declined.status,'declined');assert.equal(check(await call('GET',requestLedger,cashier),200).totalRefundedCents,0);
    assert.equal(check(await call('GET',queuePath,manager),200).requests.length,0);
    const afterDecline=check(await call('GET',closePath+'/review',cashier),200);assert.equal(afterDecline.ready,true);assert.notEqual(afterDecline.basis,initialClose.basis);

    const secondRequestWrite=requestRoute+'/'+randomUUID();
    check(await call('PUT',secondRequestWrite,cashier,requestInput),201);
    const returned={basis:requestInput.basis,outcome:'record-returned-cash',reason:'Witnessed exact returned cash',physicallyReturned:true};
    check(await call('PUT',secondRequestWrite+'/decision',manager,{...returned,physicallyReturned:false}),400);
    const recordedRequest=check(await call('PUT',secondRequestWrite+'/decision',manager,returned),201);
    assert.equal(recordedRequest.status,'recorded');assert.equal(recordedRequest.refund.amountCents,50);
    assert.deepEqual(check(await call('GET',secondRequestWrite+'?kind=decision&expectedActorId='+manager.id,manager),200),{actorId:manager.id,request:recordedRequest});
    assert.deepEqual(check(await call('GET',requestWrite+'?kind=decision',manager),200).request,declined);
    check(await call('PUT',secondRequestWrite+'/decision',manager,{...returned,expectedActorId:cashier.id}),404);

    assert.equal(check(await call('GET',requestLedger,cashier),200).totalRefundedCents,50);
    assert.deepEqual(check(await call('PUT',secondRequestWrite+'/decision',manager,returned),200),recordedRequest);
    check(await call('PUT',secondRequestWrite+'/decision',manager,{...returned,reason:'Different claim'}),409);
    assert.equal(check(await call('GET',requestLedger,cashier),200).refunds.length,1);
    const afterRecord=check(await call('GET',closePath+'/review',cashier),200);assert.equal(afterRecord.ready,true);
    assert.equal(check(await call('GET',queuePath,manager),200).requests.length,0);
    const counted=1000+initialRequest.totalCents-50;
    check(await call('PUT',closePath,cashier,{countedCents:counted,reviewBasis:afterDecline.basis}),409);
    const sealed=check(await call('PUT',closePath,cashier,{countedCents:counted,reviewBasis:afterRecord.basis}),201);
    assert.equal(sealed.refundedCashCents,50);assert.equal(sealed.varianceCents,0);
    assert.equal(check(await call('GET',secondRequestWrite+'?kind=decision&expectedActorId='+manager.id,manager),200).request.refund.amountCents,50);


    }

    {
      const scheduleStop=randomUUID(),scheduleStation=randomUUID(),scheduleMenu=randomUUID(),scheduleDrawer=randomUUID(),scheduleDate='2089-12-14';
      const scheduleSpot='/stations/'+scheduleStation,schedulePlan='/stops/'+scheduleStop+'/stations/'+scheduleStation+'/pickup-plan';
      await db.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES(${scheduleStop},${t},${manager.id},'food-truck-ops','industry_v1:service_event','Atomic preorder fixture','planned',
          ${JSON.stringify({date:scheduleDate,startTime:'17:00',location:'Synthetic',lead:'Fixture',brief:'',ordersServed:null,closeout:''})}::jsonb)`);
      check(await call('PUT',scheduleSpot,manager,{...setup,label:'Atomic scheduled pickup station'}),201);
      check(await call('PUT',scheduleSpot+'/menus/'+scheduleMenu,manager,definition),201);
      check(await call('PUT',scheduleSpot+'/drawers/'+scheduleDrawer,cashier,{floatCents:1000}),201);
      check(await call('PUT',schedulePlan+'/'+randomUUID(),manager,{...allocationInput,date:scheduleDate}),201);
      check(await call('PUT',schedulePlan+'/menu-review/'+randomUUID(),manager,{planRevision:1,menuId:scheduleMenu,reviewed:true}),201);
      const scheduleOrders='/drawers/'+scheduleDrawer+'/orders/',preorderInput={order:{...orderInput,expectedMenuId:scheduleMenu,channel:'pickup'},planRevision:1,slotStart:'17:15',reviewed:true};
      const firstPreorder=randomUUID(),secondPreorder=randomUUID(),preorder=(id:string)=>schedulePlan+'/preorders/'+scheduleDrawer+'/'+id;
      check(await call('PUT',preorder(firstPreorder),coworker,preorderInput),404);
      check(await call('PUT',preorder(firstPreorder),outsider,preorderInput,outsider.currentTenantId),404);
      check(await call('PUT',preorder(firstPreorder),cashier,{...preorderInput,order:{...preorderInput.order,channel:'walk-up'}}),400);
      const accepted=check(await call('PUT',preorder(firstPreorder),cashier,preorderInput),201);
      assert.equal(accepted.orderId,firstPreorder);assert.equal(accepted.allocation.localStart,'17:15');
      const heldPreorder=check(await call('GET',scheduleOrders+firstPreorder,cashier),200);
      assert.equal(heldPreorder.remainingCents,heldPreorder.quote.totalCents);
      assert.equal(check(await call('PUT',preorder(secondPreorder),cashier,preorderInput),409).code,'PICKUP_ALLOCATION_FULL');
      check(await call('GET',scheduleOrders+secondPreorder,cashier),404);
      const later=check(await call('PUT',preorder(secondPreorder),cashier,{...preorderInput,slotStart:'17:30'}),201);
      assert.equal(later.allocation.localStart,'17:30');
      assert.deepEqual(check(await call('PUT',preorder(firstPreorder),cashier,preorderInput),200),accepted);
      check(await call('PUT',preorder(firstPreorder),cashier,{...preorderInput,slotStart:'17:30'}),409);
      const cancellation=schedulePlan+'/cancel-reservation/'+scheduleDrawer+'/'+firstPreorder+'/'+randomUUID();
      const cancelInput={orderVersion:1,revision:1,reason:'Customer cancelled scheduled pickup',reviewed:true};
      check(await call('PUT',cancellation,manager,cancelInput),404);
      check(await call('PUT',cancellation,outsider,cancelInput,outsider.currentTenantId),404);
      check(await call('PUT',cancellation,cashier,{...cancelInput,revision:2}),409);
      assert.deepEqual(check(await call('GET',scheduleOrders+firstPreorder,cashier),200),heldPreorder);
      const cancelled=check(await call('PUT',cancellation,cashier,cancelInput),201);
      assert.equal(cancelled.allocation.action,'release');assert.equal(cancelled.allocation.revision,2);assert.equal(cancelled.voidReceipt.version,2);
      const closedOriginal=check(await call('GET',scheduleOrders+firstPreorder,cashier),200);assert.ok(closedOriginal.voidedAt);assert.deepEqual(closedOriginal.quote,heldPreorder.quote);
      const newlyBooked=randomUUID();check(await call('PUT',preorder(newlyBooked),cashier,preorderInput),201);
      assert.deepEqual(check(await call('PUT',cancellation,cashier,cancelInput),200),cancelled);
      check(await call('PUT',cancellation,cashier,{...cancelInput,reason:'Changed reason'}),409);
      assert.equal(check(await call('GET',schedulePlan+'/allocations',cashier),200).tickets.some((x:{orderId:string})=>x.orderId===firstPreorder),false);
      assert.deepEqual((await db.execute(sql`SELECT count(*)::int AS n FROM food_register_cash_postings WHERE tenant_id=${t} AND drawer_id=${scheduleDrawer}`)).rows,[{n:0}]);
    }

    {
      const incoming=[{ingredientId:randomUUID(),worksheetId:randomUUID(),unit:'each',name:'Incoming cups'},
        {ingredientId:randomUUID(),worksheetId:randomUUID(),unit:'g',name:'Incoming dry goods'}].sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId));
      for(const row of incoming){
        const path=stock+'/ingredients/'+row.ingredientId,plan=path+'/reorder-worksheets/'+row.worksheetId;
        check(await call('PUT',path,manager,{name:row.name,unit:row.unit,lowStockAt:5}),201);
        check(await call('PUT',move(path),manager,{kind:'count',quantity:5,revision:0,reason:'Measured initial receiving basis'}),201);
        check(await call('PUT',plan,manager,{stockRevision:1,targetQuantity:15,sourceRef:'PLAN-'+row.unit,note:'Reviewed incoming supplies'}),201);
        check(await call('PUT',plan+'/reviews/'+randomUUID(),manager,{reason:'Reviewed stock need',reviewed:true}),201);
      }
      const batchDeskPath=stock+'/reorder-delivery-batches',batchDesk=check(await call('GET',batchDeskPath,manager),200);
      check(await call('GET',batchDeskPath,cashier),403);check(await call('GET',batchDeskPath,outsider,undefined,outsider.currentTenantId),404);
      const batchLines=incoming.map((row,i)=>{const plan=batchDesk.entries.find((r:{ingredientId:string})=>r.ingredientId===row.ingredientId);assert.equal(plan.remaining,10);
        return {ingredientId:row.ingredientId,worksheetId:row.worksheetId,input:{basis:plan.basis,stockRevision:plan.currentRevision,quantity:i+3,netCents:250+i*100,
          purchaseDate:'2000-01-01',sourceRef:'BATCH-INVOICE-'+i,witnessed:true}};});
      const batchReceive={entries:batchLines,reviewed:true},batchWrite=batchDeskPath+'/'+randomUUID();
      check(await call('PUT',batchWrite,cashier,batchReceive),403);
      check(await call('PUT',batchWrite,manager,{...batchReceive,entries:[batchLines[0],{...batchLines[1],input:{...batchLines[1].input,quantity:11}}]}),409);
      for(const row of incoming)assert.equal(check(await call('GET',stock+'/ingredients/'+row.ingredientId+'/movements',manager),200).movements.length,1);
      const savedDeliveryBatch=check(await call('PUT',batchWrite,manager,batchReceive),201);
      assert.deepEqual(savedDeliveryBatch.receipts.map((r:{onHand:number;netCents:number})=>[r.onHand,r.netCents]),[[8,250],[9,350]]);
      check(await call('PUT',move(stock+'/ingredients/'+incoming[0].ingredientId),manager,{kind:'receive',revision:2,quantity:1,reason:'Separate physical receipt'}),201);
      assert.deepEqual(check(await call('PUT',batchWrite,manager,batchReceive),200),savedDeliveryBatch);
      check(await call('PUT',batchWrite,manager,{...batchReceive,entries:[{...batchLines[0],input:{...batchLines[0].input,netCents:251}},batchLines[1]]}),409);
      assert.deepEqual(check(await call('GET',stock+'/ingredients/'+incoming[0].ingredientId+'/movements',manager),200).movements.map((r:{delta:number})=>r.delta),[1,3,5]);
    }

    {
      const newId=randomUUID(),base='/catering/'+newId,newInquiry={reference:'SYN-CLOSE-35',serviceAt:'2090-02-01T19:00:00.000Z',headcount:25};
      check(await call('PUT',base,manager,newInquiry),201);
      const path=base+'/disposition/'+randomUUID(),input={...newInquiry,reason:'capacity_unavailable',confirmed:true};
      check(await call('PUT',path,cashier,input),403);
      check(await call('PUT',path,outsider,input,outsider.currentTenantId),404);
      check(await call('PUT',path,manager,{...input,headcount:26}),409);
      check(await call('PUT',catPath+'/disposition/'+randomUUID(),manager,{...inq,reason:'not_proceeding',confirmed:true}),409);
      const saved=check(await call('PUT',path,manager,input),201);
      assert.deepEqual(check(await call('PUT',path,manager,input),200),saved);
      check(await call('PUT',path,manager,{...input,reason:'duplicate_inquiry'}),409);
      check(await call('PUT',base+'/approval',manager,{...approval,requestId:randomUUID(),prepDueAt:'2090-02-01T18:00:00.000Z'}),409);
      const view=check(await call('GET',base,manager),200);assert.equal(view.quote,null);assert.equal(view.prepBrief,null);assert.deepEqual(view.closure,saved);
      const list=check(await call('GET','/catering',manager),200);
      assert.equal(list.entries.find((r:{id:string})=>r.id===newId).closed,true);
      const raceId=randomUUID(),racePath='/catering/'+raceId,raceInput={...newInquiry,reference:'SYN-RACE-35'};
      check(await call('PUT',racePath,manager,raceInput),201);
      const race=await Promise.all([call('PUT',racePath+'/disposition/'+randomUUID(),manager,{...raceInput,reason:'customer_withdrew',confirmed:true}),
        call('PUT',racePath+'/approval',manager,{...approval,requestId:randomUUID(),prepDueAt:'2090-02-01T18:00:00.000Z'})]);
      assert.deepEqual(race.map(r=>r.statusCode).sort(),[201,409]);
      const result=check(await call('GET',racePath,manager),200);assert.notEqual(!!result.quote,!!result.closure);
    }

    {
      const id=randomUUID(),replacementId=randomUUID(),base='/catering/'+id,
        original={reference:'SYN-REVISION-44',serviceAt:'2090-02-01T19:00:00.000Z',headcount:25},
        replacement={reference:'SYN-REVISED-44',serviceAt:'2090-02-02T19:00:00.000Z',headcount:50};
      check(await call('PUT',base,manager,original),201);
      const path=base+'/revision/'+randomUUID(),input={original,replacement,replacementId,confirmed:true};
      check(await call('PUT',path,cashier,input),403);
      check(await call('PUT',path,outsider,input,outsider.currentTenantId),404);
      check(await call('PUT',path,manager,{...input,original:{...original,headcount:26}}),409);
      check(await call('PUT',catPath+'/revision/'+randomUUID(),manager,{...input,original:inq}),409);
      const saved=check(await call('PUT',path,manager,input),201);
      assert.equal(saved.closure.reason,'inquiry_revised');assert.equal(saved.closure.replacementId,replacementId);
      assert.equal(saved.replacement.headcount,50);
      const old=check(await call('GET',base,manager),200);assert.deepEqual(old.closure,saved.closure);
      assert.equal(old.inquiry.headcount,25);assert.equal(old.quote,null);
      check(await call('PUT',base+'/approval',manager,{...approval,requestId:randomUUID(),prepDueAt:'2090-02-01T18:00:00.000Z'}),409);
      check(await call('PUT','/catering/'+replacementId+'/approval',manager,{...approval,requestId:randomUUID(),prepDueAt:'2090-02-02T18:00:00.000Z'}),201);
      assert.deepEqual(check(await call('PUT',path,manager,input),200),saved);
      check(await call('PUT',path,manager,{...input,replacement:{...replacement,headcount:51}}),409);
    }
    {
      const handoffStation='/stations/'+randomUUID(),oldDrawer=randomUUID(),newDrawer=randomUUID();
      check(await call('PUT',handoffStation,manager,{...setup,label:'Synthetic shift cashier rotation'}),201);
      const labelPath=handoffStation+'/label-review',labelBefore=check(await call('GET',labelPath,manager),200);
      assert.equal(labelBefore.canRename,true);assert.equal(labelBefore.actorId,manager.id);
      const renamePath=labelPath+'/'+randomUUID(),renameInput={expectedActorId:manager.id,expectedLabel:labelBefore.label,expectedRevision:0,label:'Synthetic reviewed shift rotation',reviewed:true};
      check(await call('PUT',renamePath,cashier,{...renameInput,expectedActorId:cashier.id}),403);
      check(await call('PUT',renamePath,manager,{...renameInput,expectedActorId:cashier.id}),404);
      check(await call('PUT',renamePath,manager,{...renameInput,expectedRevision:1}),409);
      const renamed=check(await call('PUT',renamePath,manager,renameInput),201);
      assert.equal(renamed.revision,1);assert.deepEqual(check(await call('PUT',renamePath,manager,renameInput),200),renamed);
      check(await call('PUT',renamePath,manager,{...renameInput,label:'Different label'}),409);
      assert.equal(check(await call('GET',handoffStation+'/cashier-assignment',manager),200).cashierId,cashier.id);
      check(await call('PUT',handoffStation+'/drawers/'+oldDrawer,cashier,{floatCents:500}),201);
      const labelAfter=check(await call('GET',labelPath,manager),200);assert.equal(labelAfter.label,renameInput.label);assert.equal(labelAfter.canRename,false);
      check(await call('PUT',labelPath+'/'+randomUUID(),manager,{...renameInput,expectedLabel:labelAfter.label,expectedRevision:1,label:'Forbidden historical relabel'}),409);
      assert.deepEqual(check(await call('PUT',renamePath,manager,renameInput),200),renamed);
      const reviewPath=handoffStation+'/cashier-assignment',review=check(await call('GET',reviewPath,manager),200);
      assert.equal(review.activeDrawer,true);assert.equal(review.revision,0);assert.equal(review.cashierId,cashier.id);
      const path=reviewPath+'/'+randomUUID(),input={expectedCashierId:cashier.id,expectedRevision:0,cashierId:coworker.id,reason:'Next scheduled crew shift',reviewed:true};
      check(await call('PUT',path,cashier,input),403);
      check(await call('PUT',path,outsider,input,outsider.currentTenantId),404);
      check(await call('PUT',path,manager,input),409);
      const close=check(await call('PUT','/drawers/'+oldDrawer+'/close',cashier,{countedCents:500}),201);
      assert.equal(check(await call('GET',labelPath,manager),200).canRename,false);
      assert.equal(check(await call('PUT',labelPath+'/'+randomUUID(),manager,{...renameInput,expectedLabel:labelAfter.label,expectedRevision:1,label:'Forbidden closed-history relabel'}),409).code,'REGISTER_STATION_LABEL_HISTORY');
      assert.equal(check(await call('GET',reviewPath,manager),200).activeDrawer,false);
      check(await call('PUT',path,manager,{...input,cashierId:outsider.id}),404);
      const recorded=check(await call('PUT',path,manager,input),201);
      assert.equal(recorded.revision,1);assert.equal(recorded.input.cashierId,coworker.id);
      check(await call('PUT',handoffStation+'/drawers/'+newDrawer,cashier,{floatCents:100}),404);
      check(await call('PUT',handoffStation+'/drawers/'+newDrawer,coworker,{floatCents:100}),201);
      assert.deepEqual(check(await call('PUT',path,manager,input),200),recorded);
      assert.deepEqual(check(await call('GET','/drawers/'+oldDrawer+'/close',cashier),200),close);
      check(await call('PUT',reviewPath+'/'+randomUUID(),manager,{...input,expectedCashierId:coworker.id,cashierId:cashier.id}),409);
    }
    {
      const st='/stations/'+randomUUID();check(await call('PUT',st,manager,{...setup,label:'Synthetic low-stock planning'}),201);
      const ingredient=st+'/stock/ingredients/'+randomUUID(),initial={name:'Synthetic flour threshold',unit:'g',lowStockAt:200};
      const created=check(await call('PUT',ingredient,manager,initial),201);
      check(await call('PUT',move(ingredient),manager,{kind:'count',quantity:500,revision:0,reason:'Actual opening count'}),201);
      const path=ingredient+'/threshold',review=check(await call('GET',path,manager),200);
      assert.equal(review.ingredient.onHand,500);assert.equal(review.thresholdRevision,0);
      const command=path+'/'+randomUUID(),input={expectedStockRevision:1,expectedThresholdRevision:0,expectedLowStockAt:200,lowStockAt:600,reason:'High-volume dinner service',reviewed:true};
      check(await call('PUT',command,cashier,input),403);check(await call('PUT',command,outsider,input,outsider.currentTenantId),404);
      const priorHistory=check(await call('GET',ingredient+'/movements',manager),200);
      check(await call('PUT',command,manager,{...input,expectedStockRevision:0}),409);
      const saved=check(await call('PUT',command,manager,input),201);
      const revised=check(await call('GET',path,manager),200);
      assert.equal(revised.ingredient.onHand,500);assert.equal(revised.ingredient.revision,1);
      assert.equal(revised.ingredient.lowStockAt,600);assert.equal(revised.thresholdRevision,1);
      assert.deepEqual(check(await call('GET',ingredient+'/movements',manager),200),priorHistory);
      assert.deepEqual(check(await call('PUT',ingredient,manager,initial),200),created);
      check(await call('PUT',path+'/'+randomUUID(),manager,{...input,expectedLowStockAt:600,lowStockAt:null}),409);
      check(await call('PUT',path+'/'+randomUUID(),manager,{...input,expectedThresholdRevision:1,expectedLowStockAt:600,lowStockAt:null}),201);
      assert.deepEqual(check(await call('PUT',command,manager,input),200),saved);
    }
    {
      const id=randomUUID(),base='/catering/'+id,newInq={reference:'SYN-WITHDRAW-56',serviceAt:'2090-02-04T19:00:00.000Z',headcount:25};
      check(await call('PUT',base,manager,newInq),201);
      const newApproval={...approval,requestId:randomUUID(),prepDueAt:'2090-02-04T18:00:00.000Z'};
      const frozen=check(await call('PUT',base+'/approval',manager,newApproval),201),quoteBase=base+'/quotes/'+newApproval.requestId;
      const path=quoteBase+'/withdraw/'+randomUUID(),input={expectedSubtotalCents:frozen.subtotalCents,expectedApprovedAt:frozen.approvedAt,reason:'service_changed',confirmedNoCommitment:true};
      check(await call('PUT',path,cashier,input),403);check(await call('PUT',path,outsider,input,outsider.currentTenantId),404);
      check(await call('PUT',path,manager,{...input,expectedSubtotalCents:1}),409);
      const blocked=check(await call('PUT',catPath+'/quotes/'+approval.requestId+'/withdraw/'+randomUUID(),manager,{...input,expectedSubtotalCents:cateringRead.quote.subtotalCents,expectedApprovedAt:cateringRead.quote.approvedAt}),409);
      assert.equal(blocked.code,'CATERING_WITHDRAWAL_BLOCKED');
      const saved=check(await call('PUT',path,manager,input),201);
      const view=check(await call('GET',base,manager),200);assert.deepEqual(view.quote,frozen);assert.deepEqual(view.withdrawal,saved);assert.equal(view.prepBrief,null);
      assert.equal(view.witnessedAcceptanceAvailable,undefined);assert.equal(view.costPlanAvailable,undefined);assert.equal(view.depositPlanAvailable,undefined);
      for(const route of ['prep-readiness','deposit-plan','estimated-costs','internal-dispatch'])check(await call('GET',quoteBase+'/'+route,manager),404);
      const witnessRoute=await call('GET',quoteBase+'/witnessed-acceptance',manager);
      if(cateringRead.witnessedAcceptanceAvailable)check(witnessRoute,404);else assert.equal(witnessRoute.statusCode,404); // optional pilot route deliberately absent
      check(await call('PUT',quoteBase+'/prep-readiness/1/'+randomUUID(),manager,{state:'ready',revision:0}),404);
      assert.deepEqual(check(await call('PUT',path,manager,input),200),saved);
      check(await call('PUT',path,manager,{...input,reason:'customer_withdrew'}),409);
      const raceId=randomUUID(),raceBase='/catering/'+raceId;
      check(await call('PUT',raceBase,manager,{...newInq,reference:'SYN-WITHDRAW-RACE-56'}),201);
      const raceQuote={...newApproval,requestId:randomUUID()},raceFrozen=check(await call('PUT',raceBase+'/approval',manager,raceQuote),201),racePath=raceBase+'/quotes/'+raceQuote.requestId;
      const outcomes=await Promise.all([call('PUT',racePath+'/withdraw/'+randomUUID(),manager,{...input,expectedApprovedAt:raceFrozen.approvedAt}),
        call('PUT',racePath+'/prep-readiness/1/'+randomUUID(),manager,{state:'ready',revision:0})]);
      assert.equal(outcomes.filter(o=>o.statusCode===201).length,1);assert.ok(outcomes.some(o=>[404,409].includes(o.statusCode)));
    }
    {
      const blindStation='/stations/'+randomUUID(),blindDrawer=randomUUID(),blindMenu=randomUUID();
      check(await call('PUT',blindStation,manager,{...setup,label:'Synthetic blind close review'}),201);
      check(await call('PUT',blindStation+'/menus/'+blindMenu,manager,definition),201);
      check(await call('PUT',blindStation+'/drawers/'+blindDrawer,cashier,{floatCents:1000}),201);
      const base='/drawers/'+blindDrawer,reviewPath=base+'/close/review';
      check(await call('GET',reviewPath,coworker),404);
      check(await call('GET',reviewPath,outsider,undefined,outsider.currentTenantId),404);
      const review=check(await call('GET',reviewPath,cashier),200);
      assert.deepEqual(Object.keys(review).sort(),['basis','drawerId','heldTickets','offlinePending','ready'].sort());
      assert.equal(review.ready,true);assert.equal(review.heldTickets,0);
      const cashMovement=base+'/movements/'+randomUUID(),cashMovementInput={kind:'pay-in',amountCents:200,reason:'Actual added change'};
      check(await call('GET',cashMovement,cashier),404);
      const cashMovementSaved=check(await call('PUT',cashMovement,cashier,cashMovementInput),201);
      assert.deepEqual(check(await call('GET',cashMovement,cashier),200),cashMovementSaved);
      check(await call('GET',cashMovement,manager),404);check(await call('GET',cashMovement,coworker),404);check(await call('GET',cashMovement,outsider,undefined,outsider.currentTenantId),404);

      const stale=check(await call('PUT',base+'/close',cashier,{countedCents:1000,reviewBasis:review.basis}),409);
      assert.equal(stale.code,'REGISTER_DRAWER_CLOSE_REVIEW_CHANGED');check(await call('GET',base+'/close',cashier),404);
      const refreshed=check(await call('GET',reviewPath,cashier),200);assert.notEqual(refreshed.basis,review.basis);
      const closeInput={countedCents:1200,reviewBasis:refreshed.basis},seal=check(await call('PUT',base+'/close',cashier,closeInput),201);
      assert.equal(seal.expectedCents,1200);assert.equal(seal.varianceCents,0);assert.equal(seal.movementNetCents,200);
      assert.deepEqual(check(await call('PUT',base+'/close',cashier,closeInput),200),seal);
      check(await call('PUT',base+'/close',cashier,{...closeInput,countedCents:1201}),409);
    }

    {
      const fleet=[{id:randomUUID(),menu:randomUUID(),drawer:randomUUID()},{id:randomUUID(),menu:randomUUID(),drawer:randomUUID()}].sort((a,b)=>a.id.localeCompare(b.id));
      const orders=[];
      for(const [i,st] of fleet.entries()){
        check(await call('PUT','/stations/'+st.id,manager,{...setup,label:'Fleet synthetic '+i}),201);
        check(await call('PUT','/stations/'+st.id+'/menus/'+st.menu,manager,definition),201);
        check(await call('PUT','/stations/'+st.id+'/drawers/'+st.drawer,cashier,{floatCents:100}),201);
        const path='/drawers/'+st.drawer+'/orders/'+randomUUID(),held=check(await call('PUT',path,cashier,{...orderInput,expectedMenuId:st.menu}),201);
        orders.push({path,held});
      }
      const itemId=definition.items[0].id,entries=fleet.map(st=>({stationId:st.id,expectedMenuId:st.menu,itemId,revision:0,soldOut:true}));
      const command='/stations/fleet-availability/'+randomUUID(),input={entries,reviewed:true};
      check(await call('PUT',command,cashier,input),403);check(await call('PUT',command,outsider,input,outsider.currentTenantId),404);
      check(await call('PUT',command,manager,{...input,entries:[entries[0],{...entries[1],revision:1}]}),409);
      for(const st of fleet)assert.equal(check(await call('GET','/stations/'+st.id+'/menus/active',manager),200).availability.some((a:{itemId:string;soldOut:boolean})=>a.itemId===itemId&&a.soldOut),false);
      const saved=check(await call('PUT',command,manager,input),201);
      assert.deepEqual(saved.items,entries.map(e=>({...e,revision:1})));
      for(const [i,st] of fleet.entries()){
        assert.deepEqual(check(await call('GET',orders[i].path,cashier),200),orders[i].held);
        check(await call('PUT','/drawers/'+st.drawer+'/orders/'+randomUUID(),cashier,{...orderInput,expectedMenuId:st.menu}),409);
      }
      check(await call('PUT','/stations/'+fleet[0].id+'/availability/'+itemId,manager,{expectedMenuId:fleet[0].menu,revision:1,soldOut:false,commandId:randomUUID()}),200);
      assert.deepEqual(check(await call('PUT',command,manager,input),200),saved);
      check(await call('PUT',command,manager,{...input,entries:[{...entries[0],soldOut:false},entries[1]]}),409);
    }

    {
      const priceStation='/stations/'+randomUUID(),priceMenu=randomUUID(),priceDrawer=randomUUID();
      check(await call('PUT',priceStation,manager,{...setup,label:'Synthetic quick price revision'}),201);
      check(await call('PUT',priceStation+'/menus/'+priceMenu,manager,definition),201);
      check(await call('PUT',priceStation+'/drawers/'+priceDrawer,cashier,{floatCents:1000}),201);
      const oldPath='/drawers/'+priceDrawer+'/orders/'+randomUUID(),oldInput={...orderInput,expectedMenuId:priceMenu};
      const frozen=check(await call('PUT',oldPath,cashier,oldInput),201);
      const changes=definition.items.map(i=>({itemId:i.id,variantId:i.variants[0].id,previousCents:i.variants[0].priceCents,priceCents:i.variants[0].priceCents+25})).sort((a,b)=>a.itemId.localeCompare(b.itemId));
      const revision=randomUUID(),path=priceStation+'/price-revisions/'+revision,input={baseMenuId:priceMenu,reviewed:true,changes};
      check(await call('PUT',path,cashier,input),403);check(await call('PUT',path,outsider,input,outsider.currentTenantId),404);
      check(await call('PUT',path,manager,{...input,changes:[changes[0],{...changes[1],previousCents:changes[1].previousCents+1}]}),409);
      assert.equal(check(await call('GET',priceStation+'/menus/active',manager),200).id,priceMenu);
      const saved=check(await call('PUT',path,manager,input),201);
      const active=check(await call('GET',priceStation+'/menus/active',manager),200);assert.equal(active.id,revision);
      const expected=structuredClone(definition);
      for(const c of changes)expected.items.find(i=>i.id===c.itemId)!.variants.find(v=>v.id===c.variantId)!.priceCents=c.priceCents;
      assert.deepEqual(active.definition,expected);assert.deepEqual(check(await call('GET',oldPath,cashier),200),frozen);
      const latest=check(await call('PUT','/drawers/'+priceDrawer+'/orders/'+randomUUID(),cashier,{...oldInput,expectedMenuId:revision}),201);
      assert.equal(latest.quote.subtotalCents-frozen.quote.subtotalCents,50);
      check(await call('PUT',priceStation+'/price-revisions/'+randomUUID(),manager,input),409);
      assert.deepEqual(check(await call('PUT',path,manager,input),200),saved);
      check(await call('PUT',path,manager,{...input,changes:[{...changes[0],priceCents:changes[0].priceCents+1},changes[1]]}),409);
    }

    {
      const stationId=randomUUID(),oldMenu=randomUUID(),newMenu=randomUUID(),stockId=randomUUID(),spot='/stations/'+stationId,stock=spot+'/stock',item=definition.items[0],variant=item.variants[0];
      check(await call('PUT',spot,manager,{...setup,label:'Recipe carry-forward station'}),201);check(await call('PUT',spot+'/menus/'+oldMenu,manager,definition),201);
      const ingredient=stock+'/ingredients/'+stockId;check(await call('PUT',ingredient,manager,{name:'Carry-forward ingredient',unit:'g',lowStockAt:5}),201);check(await call('PUT',ingredient+'/movements/'+randomUUID(),manager,{kind:'count',quantity:1000,revision:0,reason:'Actual counted fixture'}),201);
      const oldPath=stock+'/menus/'+oldMenu+'/recipes',recipe={baseRecipeId:null,itemId:item.id,variantId:variant.id,batchYield:4,ingredients:[{ingredientId:stockId,quantity:100}]};const saved=check(await call('PUT',oldPath+'/'+randomUUID(),manager,recipe),201);
      const modifierIds=[item.modifierGroups[0].options[0].id],modified={itemId:item.id,variantId:variant.id,modifierIds,baseRecipeId:null,completeRecipe:true,ingredients:[{ingredientId:stockId,quantity:35}]};
      const oldModified=stock+'/menus/'+oldMenu+'/modifier-recipes',priorModified=check(await call('PUT',oldModified+'/'+randomUUID(),manager,modified),201);
      check(await call('PUT',spot+'/menus/'+newMenu,manager,{...definition,label:'Revised carry-forward edition'}),201);
      const current=stock+'/menus/'+newMenu+'/recipes',query='?'+new URLSearchParams({itemId:item.id,variantId:variant.id});assert.equal(check(await call('GET',current+query,manager),200).recipes.length,0);
      const endpoint=current+'/carry-forward'+query;check(await call('GET',endpoint,cashier),403);check(await call('GET',endpoint,outsider,undefined,outsider.currentTenantId),404);check(await call('GET',oldPath+'/carry-forward'+query,manager),409);
      const options=check(await call('GET',endpoint,manager),200);assert.equal(options.menuId,newMenu);assert.equal(options.candidates.length,1);assert.equal(options.candidates[0].id,saved.id);assert.equal(options.candidates[0].batchYield,4);assert.equal(options.candidates[0].ingredients[0].quantity,25);assert.equal(options.candidates[0].sourceItemName,item.name);
      const newModified=stock+'/menus/'+newMenu+'/modifier-recipes',modifierQuery=query+'&'+new URLSearchParams({modifierIds:modifierIds.join(',')}),modifierTemplates=newModified+'/carry-forward'+modifierQuery;
      check(await call('GET',modifierTemplates,cashier),403);check(await call('GET',oldModified+'/carry-forward'+modifierQuery,manager),409);const priorOptions=check(await call('GET',modifierTemplates,manager),200);assert.equal(priorOptions.candidates.length,1);assert.equal(priorOptions.candidates[0].id,priorModified.id);assert.equal(priorOptions.candidates[0].sourceOptionNames[0],item.modifierGroups[0].options[0].name);assert.equal(check(await call('GET',newModified+modifierQuery,manager),200).recipe,null);const carriedModified=check(await call('PUT',newModified+'/'+randomUUID(),manager,modified),201);assert.equal(carriedModified.ingredients[0].quantity,35);
      const carried=check(await call('PUT',current+'/'+randomUUID(),manager,recipe),201);assert.equal(carried.menuId,newMenu);assert.equal(carried.revision,1);assert.equal(carried.ingredients[0].quantity,25);assert.equal(check(await call('GET',ingredient+'/movements',manager),200).movements.length,1);assert.equal(check(await call('GET',ingredient+'/movements',manager),200).movements[0].onHand,1000);
    }

    {
      const st=randomUUID(),spot='/stations/'+st,swap=spot+'/kitchen-staff-swap',hot=spot+'/kitchen/hot',cold=spot+'/kitchen/cold';
      check(await call('PUT',spot,manager,{...setup,label:'Two-lane crew swap fixture'}),201);
      check(await call('PUT',hot+'/assignment',manager,staff(cashier.id,0)),200);
      assert.equal(check(await call('GET',swap,manager),200).canSwap,false);
      check(await call('PUT',cold+'/assignment',manager,staff(coworker.id,0)),200);
      const before=check(await call('GET',swap,manager),200);assert.equal(before.canSwap,true);
      const menu=randomUUID(),drawer=randomUUID(),order='/drawers/'+drawer+'/orders/'+randomUUID();
      check(await call('PUT',spot+'/menus/'+menu,manager,definition),201);check(await call('PUT',spot+'/drawers/'+drawer,cashier,{floatCents:1000}),201);
      const held=check(await call('PUT',order,cashier,{...orderInput,expectedMenuId:menu}),201);
      check(await call('POST',order+'/cash',cashier,{operationId:'staff-swap-fixture-cash',expectedVersion:1,receivedCents:held.quote.totalCents}),200);
      const hotBefore=check(await call('GET',hot,cashier),200),coldBefore=check(await call('GET',cold,coworker),200);
      const input={expectedActorId:manager.id,hot:{staffId:cashier.id,revision:1},cold:{staffId:coworker.id,revision:1},reason:'Reviewed crew coverage switch',reviewed:true};
      const command=swap+'/'+randomUUID();
      check(await call('PUT',command,cashier,{...input,expectedActorId:cashier.id}),403);
      check(await call('PUT',command,outsider,{...input,expectedActorId:outsider.id},outsider.currentTenantId),404);
      check(await call('PUT',command,manager,{...input,expectedActorId:cashier.id}),404);
      check(await call('PUT',command,manager,{...input,cold:{...input.cold,revision:2}}),409);
      assert.equal(check(await call('GET',hot+'/assignment',manager),200).staffId,cashier.id);
      assert.equal(check(await call('GET',cold+'/assignment',manager),200).staffId,coworker.id);
      const r=check(await call('PUT',command,manager,input),201);
      assert.deepEqual(r.hot,{staffId:coworker.id,revision:2});assert.deepEqual(r.cold,{staffId:cashier.id,revision:2});
      assert.deepEqual(check(await call('PUT',command,manager,input),200),r);
      check(await call('PUT',command,manager,{...input,reason:'Changed decision'}),409);
      assert.deepEqual(check(await call('GET',hot,coworker),200),hotBefore);
      assert.deepEqual(check(await call('GET',cold,cashier),200),coldBefore);
      check(await call('GET',hot,cashier),404);check(await call('GET',cold,coworker),404);
      assert.equal(check(await call('GET',spot+'/cashier-assignment',manager),200).cashierId,cashier.id);
    }

  } finally {
    await app.close();
    if (tenantId) {
      const t = tenantId;
      await db.transaction(tx => deleteFoodRegisterTenantData(tx,t));
      await db.delete(tenantUsers).where(eq(tenantUsers.tenantId,t));
    }
    if(neighborTenantId){
      const neighbor=neighborTenantId;
      await db.transaction(tx=>deleteFoodRegisterTenantData(tx,neighbor));
    }
    for (const user of actors.reverse()) await cleanupUser(user.id);
    if (moduleId) await cleanupModule(moduleId);
  }
});
