import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const scope='/v1/modules/consignment/industry-operations';
test('signed handback closes once with separate witnesses, leaves original pickup unchanged',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='handback-disposable-only';
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  let app:import('fastify').FastifyInstance|undefined,moduleId:string|undefined;
  try{
    for(let i=0;i<4;i++)people.push(await createTestUser());
    const [owner,reviewer,staff,outsider]=people,tenant=owner.currentTenantId;
    const mod=await createTestModule('consignment');moduleId=mod.id;
    await db.insert(tenantModules).values([owner,outsider].map(u=>({tenantId:u.currentTenantId,moduleId:mod.id,
      status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([reviewer,staff].map(u=>({tenantId:tenant,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:reviewer.id,moduleId:mod.id,accessLevel:'manager'},
      {tenantId:tenant,userId:staff.id,moduleId:mod.id,accessLevel:'user'}]);
    const Fastify=(await import('fastify')).default,cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../src/routes/module-shell-routes.js');
    app=Fastify();await app.register(cookie);await registerModuleShellRoutes(app);
    await app.ready();
    const call=(method:'GET'|'POST'|'PATCH',url:string,payload?:object,user=owner,target=tenant)=>app!.inject({
      method,url,payload,headers:{'x-tenant-id':target,authorization:'Bearer '+signToken({
        userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
      })},
    });
    const today=new Date().toISOString().slice(0,10),ref=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    const [stock]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',
      itemType:'industry_v1:stock_item',title:'Synthetic original pickup',status:'picked_up',data:{handoffOn:today,handoffReference:'SYNTHETIC-PICKUP'}}).returning();
    const path=scope+'/physical-handbacks/'+stock.id;
    const report={action:'report',reportId:null,observedOn:today,expectedVersion:stock.version,reference:ref(1),reason:'reported_physical_return',reviewed:true};
    assert.equal((await call('GET',path,undefined,staff)).statusCode,403);
    assert.equal((await call('GET',path,undefined,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('POST',path,{...report,expectedVersion:stock.version+1})).statusCode,409);
    assert.equal((await call('POST',path,{...report,observedOn:'2020-01-01'})).statusCode,409);
    const recorded=await Promise.all([call('POST',path,report),call('POST',path,report)]);
    assert.deepEqual(recorded.map(r=>r.statusCode).sort(),[200,201],recorded.map(r=>r.body).join(' '));
    const caseId=recorded[0].json().report.id;
    const close={...report,action:'confirm',reportId:caseId,observedOn:null,reason:'witnessed_physical_handback',reference:ref(2)};
    assert.equal((await call('POST',path,close)).statusCode,409);
    assert.equal((await call('POST',path,{...close,reference:report.reference},reviewer)).statusCode,409);
    const closed=await Promise.all([call('POST',path,close,reviewer),call('POST',path,close,reviewer)]);
    assert.deepEqual(closed.map(r=>r.statusCode).sort(),[200,201],closed.map(r=>r.body).join(' '));
    const saved=await call('GET',path);
    assert.equal(saved.headers['cache-control'],'private, no-store');assert.equal(saved.json().closure.outcome,'witnessed_physical_handback');
    assert.equal((await call('PATCH',scope+'/'+caseId,{expectedVersion:1,title:'Rewrite'})).statusCode,404);
    const [unchanged]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,stock.id));
    assert.deepEqual(unchanged,stock);
  }finally{
    await app?.close();
    const ids=people.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    if(people[0])await db.delete(tenantUsers).where(and(
      eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));
    for(const u of people)await cleanupUser(u.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
