import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { SESSION_COOKIE_NAME } from '../../../../packages/auth/index.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { db, databasePool } from '../../src/db.js';
import { tenantModules,tenantUsers,tenantUserModuleAccess } from '../../src/schema.js';
import { signToken } from '../../src/lib/auth.js';
import { deleteFoodRegisterTenantData } from '../../src/lib/industry/food-register-lifecycle.js';
import { registerModuleShellRoutes } from '../../src/routes/module-shell-routes.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

await ensureSchemaReady();
// The generic test schema omits newer register-specific dependencies. Install
// the canonical release into this already-guarded disposable DB before extending it.
const {applyOperatorOSDatabaseRelease,DATABASE_RELEASE_STEPS}=await import('../../src/lib/database-release.js');
let completedReleaseSteps=0;
await applyOperatorOSDatabaseRelease(event=>{if(event.phase==='complete')completedReleaseSteps++;});
assert.equal(completedReleaseSteps,DATABASE_RELEASE_STEPS.length);
const {ensureFoodShiftDiscrepancy,verifyFoodShiftDiscrepancy}=await import('../../src/lib/industry/food-shift-discrepancy-schema.js');
await ensureFoodShiftDiscrepancy();
await verifyFoodShiftDiscrepancy();
const {ensureFoodSafeDropReceipts,verifyFoodSafeDropReceipts}=await import('../../src/lib/industry/food-safe-drop-receipt.js');
await ensureFoodSafeDropReceipts();
await verifyFoodSafeDropReceipts();
const {ensureFoodVoidReview,verifyFoodVoidReview}=await import('../../src/lib/industry/food-void-review.js');
await ensureFoodVoidReview();await verifyFoodVoidReview();
const {ensureFoodRegisterAvailability,ensureFoodRegisterPhysicalCount,verifyFoodRegisterPhysicalCount}=await import('../../src/lib/industry/food-register-availability.js');
await ensureFoodRegisterAvailability();
await ensureFoodRegisterPhysicalCount();
await verifyFoodRegisterPhysicalCount();
const user=await createTestUser();
const pickupReadback=process.argv.includes('--pickup-disposition');
const offlineRecovery=process.argv.includes('--offline-recovery');
const modifierRecipe=process.argv.includes('--modifier-recipe');
const readbackOnly=process.argv.includes('--cash-readback')||pickupReadback||offlineRecovery||modifierRecipe;
const cashier=readbackOnly||process.argv.includes('--counter-only')?await createTestUser():user;
const foreign=readbackOnly?await createTestUser():null;
const depositManager=process.argv.includes('--deposit-evidence')?await createTestUser():null;
const tenant=user.currentTenantId, slug='food-truck-ops';
const station=randomUUID(), menu=randomUUID();
const app=Fastify();
let moduleId:string|undefined;
let closing:Promise<void>|undefined;
function stop() {
  closing??=(async()=>{
    await app.close();
    await db.transaction(tx=>deleteFoodRegisterTenantData(tx,tenant));
    if(cashier!==user)await cleanupUser(cashier.id);
    if(foreign)await cleanupUser(foreign.id);
    if(depositManager)await cleanupUser(depositManager.id);
    await cleanupUser(user.id);
    if(moduleId)await cleanupModule(moduleId);
    await databasePool.end();
  })();
  return closing;
}
process.on('SIGTERM',()=>void stop().catch(error=>{console.error(error);process.exitCode=1;}));
try {
  moduleId=(await createTestModule(slug)).id;
  await db.insert(tenantModules).values({
    tenantId:tenant,moduleId,status:'enabled',source:'admin',allowAllMembers:true,
  });
  if(foreign)await db.insert(tenantModules).values({tenantId:foreign.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true});
  if(cashier!==user){
    await db.insert(tenantUsers).values({tenantId:tenant,userId:cashier.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:cashier.id,moduleId,accessLevel:'user'});
  }
  if(depositManager){
    await db.insert(tenantUsers).values({tenantId:tenant,userId:depositManager.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:depositManager.id,moduleId,accessLevel:'manager'});
  }
  await app.register(cookie);
  process.env.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID=tenant;
  if(pickupReadback)process.env.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID=tenant;
  if(offlineRecovery)process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID=tenant;
  try{await registerModuleShellRoutes(app);}
  finally{delete process.env.OPERATOROS_FOOD_QUICK_PICK_WRITES_TENANT_ID;delete process.env.OPERATOROS_FOOD_REGISTER_PICKUP_PILOT_TENANT_ID;}
  const url=await app.listen({host:'127.0.0.1',port:0});
  const session=signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,
    sessionType:'module',tenantId:tenant,moduleId:slug});
  const counterSession=cashier===user?session:signToken({userId:cashier.id,email:cashier.email,role:cashier.role,
    tokenVersion:cashier.tokenVersion,sessionType:'module',tenantId:tenant,moduleId:slug});
  const root='/v1/modules/'+slug+'/register/stations/'+station;
  async function seed(path:string,payload:object) {
    const result=await app.inject({method:'PUT',url:path,headers:{'x-tenant-id':tenant,
      cookie:SESSION_COOKIE_NAME+'='+session},payload});
    assert.equal(result.statusCode,201,result.body);
  }
  await seed(root,{label:'Side window',cashierId:cashier.id});
  await seed(root+'/menus/'+menu,{
    label:'Lunch menu',taxBasisPoints:800,effectiveAt:null,favoriteItemIds:['taco'],
    items:[...(cashier===user?[]:[{id:'tea',name:'Synthetic tea',...(pickupReadback?{prepLane:'cold'}:{}),quickPickBadge:{kind:'number',value:7},allergyNotes:'',variants:[{id:'regular',name:'Regular',priceCents:200}],modifierGroups:[]}]),{id:'taco',name:'Taco combo',allergyNotes:'Contains wheat',
      variants:[{id:'regular',name:'Regular',priceCents:500}],
      modifierGroups:[{id:'side',name:'Choose a side',minimum:1,maximum:1,
        options:[{id:'beans',name:'Beans',cents:25},...(modifierRecipe?[{id:'rice',name:'Rice',cents:25}]:[])]}]}],
  });
  const foreignSession=foreign?signToken({userId:foreign.id,email:foreign.email,role:foreign.role,tokenVersion:foreign.tokenVersion,
    sessionType:'module',tenantId:foreign.currentTenantId,moduleId:slug}):null;
  const depositManagerSession=depositManager?signToken({userId:depositManager.id,email:depositManager.email,role:depositManager.role,tokenVersion:depositManager.tokenVersion,
    sessionType:'module',tenantId:tenant,moduleId:slug}):null;
  process.stdout.write('register-fixture-ready '+JSON.stringify({url,tenant,session:counterSession,cookieName:SESSION_COOKIE_NAME,station,
    ...(readbackOnly?{managerSession:session,foreignSession,foreignTenant:foreign!.currentTenantId}:{}) ,
    ...(depositManagerSession?{depositManagerSession}:{}),
    ...(pickupReadback||offlineRecovery||modifierRecipe?{menu,cashierId:cashier.id,completedReleaseSteps}:{})})+'\n');
} catch (error) {
  await stop();
  throw error;
}
