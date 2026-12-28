import assert from 'node:assert/strict';
import test from 'node:test';
import {eq,sql} from 'drizzle-orm';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db,databasePool} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerModuleShellRoutes} from '../src/routes/module-shell-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('signed manager recovers the exact external batch payout from immutable history without writing again',async()=>{
  await ensureSchemaReady();
  const app=Fastify(),owner=await createTestUser(),clerk=await createTestUser(),foreign=await createTestUser();
  const tenant=owner.currentTenantId,base='/v1/modules/consignment/industry-operations';let moduleId:string|undefined;
  try{
    moduleId=(await createTestModule('consignment')).id;
    await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId:tenant,userId:clerk.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'});
    await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
    const call=async(method:'GET'|'POST'|'PATCH',path:string,expected:number,body?:object,user=owner,scope=tenant)=>{
      const r=await app.inject({method,url:base+path,payload:body,headers:{authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),'x-tenant-id':scope}});
      assert.equal(r.statusCode,expected,r.body);return r;
    };
    const create=async(kind:string,data:object,title='Synthetic payout')=>(await call('POST','',201,{kind,title,data})).json();
    const party=await create('consignor',{reference:'SYN-CS10'});
    const now=new Date(),date=(offset:number,day:number)=>new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+offset,day)).toISOString().slice(0,10);
    const first=date(-2,3),paidOn=date(-1,2),month=first.slice(0,7);
    for(const sku of ['SYN-1','SYN-2']){
      const stock=await create('stock_item',{consignorId:party.id,sku,askingPriceCents:2500,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null},sku);
      const floor=(await call('PATCH','/'+stock.id,200,{expectedVersion:stock.version,status:'on_floor'})).json();
      await call('PATCH','/'+stock.id,200,{expectedVersion:floor.version,status:'sold',data:{saleCents:1000,saleDate:first}});
    }
    const archive=await create('period_statement',{consignorId:party.id,month});
    const draft=await create('payout_worksheet',{consignorId:party.id,statementId:archive.id});
    const path='/payout-readback/'+draft.id;
    await call('GET',path,404);await call('GET',path,403,undefined,clerk);await call('GET',path,404,undefined,foreign,foreign.currentTenantId);
    const receipt=await create('recorded_batch_payout',{worksheetId:draft.id,recordedPayoutCents:1200,externalMethod:'external_check',externalPaidOn:paidOn,externalPayoutRef:'SYN-PAID-001'});
    const count=async()=>({rows:(await db.execute<{n:number}>(sql`SELECT count(*)::int n FROM module_workflow_items WHERE tenant_id=${tenant}`)).rows[0].n,
      events:(await db.execute<{n:number}>(sql`SELECT count(*)::int n FROM activity_feed WHERE tenant_id=${tenant}`)).rows[0].n});
    const before=await count();
    const recovered=await call('GET',path,200);assert.equal(recovered.headers['cache-control'],'private, no-store');assert.deepEqual(recovered.json(),receipt);
    await call('GET',path+'?reference=SYN-PAID-001',400);await call('GET',path,403,undefined,clerk);await call('GET',path,404,undefined,foreign,foreign.currentTenantId);
    assert.deepEqual(await count(),before);
    // A previously closed month remains independently recoverable after a later archive exists.
    await create('period_statement',{consignorId:party.id,month:date(-1,1).slice(0,7)});
    assert.deepEqual((await call('GET',path,200)).json(),receipt);
    await db.update(moduleWorkflowItems).set({data:{...receipt.data,recordedPayoutCents:1201}}).where(eq(moduleWorkflowItems.id,receipt.id));
    await call('GET',path,409);await db.update(moduleWorkflowItems).set({data:receipt.data}).where(eq(moduleWorkflowItems.id,receipt.id));
    await db.update(moduleWorkflowItems).set({data:{...draft.data,fingerprint:'0'.repeat(64)}}).where(eq(moduleWorkflowItems.id,draft.id));
    await call('GET',path,409);await db.update(moduleWorkflowItems).set({data:draft.data}).where(eq(moduleWorkflowItems.id,draft.id));
    const [dupe]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:recorded_batch_payout',
      title:'Synthetic competing receipt',status:'recorded',data:{...receipt.data,worksheetId:archive.id}}).returning();
    await call('GET',path,409);await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,dupe.id));
    assert.deepEqual((await call('GET',path,200)).json(),receipt);
  }finally{await app.close();await db.delete(activityFeed).where(eq(activityFeed.tenantId,tenant));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));await cleanupUser(clerk.id);await cleanupUser(foreign.id);await cleanupUser(owner.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
