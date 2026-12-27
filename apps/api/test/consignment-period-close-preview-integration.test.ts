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

test('signed manager reviews exact open period, rejects stale source, and reopens original immutable close',async()=>{
  await ensureSchemaReady();
  const app=Fastify(),owner=await createTestUser(),clerk=await createTestUser(),foreign=await createTestUser();
  const tenant=owner.currentTenantId,slug='consignment',base='/v1/modules/'+slug+'/industry-operations';let moduleId:string|undefined;
  try{
    moduleId=(await createTestModule(slug)).id;
    await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:moduleId!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId:tenant,userId:clerk.id,role:'member'});
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:clerk.id,moduleId,accessLevel:'user'});
    await app.register(cookie);await registerModuleShellRoutes(app);await app.ready();
    const call=async(method:'GET'|'POST'|'PATCH',path:string,expected:number,body?:object,user=owner,scope=tenant)=>{
      const r=await app.inject({method,url:base+path,payload:body,headers:{authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),'x-tenant-id':scope}});
      assert.equal(r.statusCode,expected,r.body);return r.json();
    };
    const party=await call('POST','',201,{kind:'consignor',title:'Synthetic consignor',data:{reference:'SYN-PERIOD'}});
    const now=new Date(),date=(offset:number,day:number)=>new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+offset,day)).toISOString().slice(0,10);
    const firstMonth=date(-3,1).slice(0,7),secondMonth=date(-2,1).slice(0,7);
    const sell=async(sku:string,cents:number,on:string)=>{
      const stock=await call('POST','',201,{kind:'stock_item',title:sku,data:{consignorId:party.id,sku,askingPriceCents:2500,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null}});
      const floor=await call('PATCH','/'+stock.id,200,{expectedVersion:stock.version,status:'on_floor'});
      return call('PATCH','/'+stock.id,200,{expectedVersion:floor.version,status:'sold',data:{saleCents:cents,saleDate:on}});
    };
    const request=(month:string,reviewDigest?:string)=>({kind:'period_statement',status:'closed',title:'Consignment statement '+month,data:{consignorId:party.id,month,...(reviewDigest?{reviewDigest}:{})}});
    const priorSale=await sell('SYN-PRIOR',2000,date(-3,3));const prior=await call('POST','',201,request(firstMonth)); // legacy client remains valid
    const correction=await call('POST','',201,{kind:'period_adjustment',title:'Existing native correction',data:{consignorId:party.id,statementId:prior.id,saleId:priorSale.id,adjustmentCents:-245,externalDate:date(-3,3),reference:'SYN-CORR-1',reason:'Synthetic source correction'}});
    assert.equal(correction.data.effectiveOn,date(-2,1));
    await sell('SYN-NEXT',1000,date(-2,2));
    const path='/period-close-preview/'+party.id+'?month='+secondMonth;
    const counts=async()=>({items:(await db.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM module_workflow_items WHERE tenant_id=${tenant}`)).rows[0].n,
      activity:(await db.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM activity_feed WHERE tenant_id=${tenant}`)).rows[0].n});
    const before=await counts(),review=await call('GET',path,200);
    assert.equal(review.state,'ready');assert.equal(review.tenantId,tenant);assert.equal(review.consignorId,party.id);
    assert.deepEqual(review.prior,{id:prior.id,month:firstMonth,closingCents:1200,sourceDigest:prior.data.sourceDigest});
    assert.equal(review.totals.openingCents,1200);assert.equal(review.totals.salePayableCents,600);assert.equal(review.totals.adjustmentCents,-245);assert.equal(review.totals.adjustmentCount,1);assert.equal(review.totals.closingCents,1555);
    assert.deepEqual(await counts(),before);assert.equal((await call('GET',path,200)).reviewDigest,review.reviewDigest);
    await call('GET',path,403,undefined,clerk);await call('GET',path,404,undefined,foreign,foreign.currentTenantId);
    await call('GET','/period-close-preview/'+party.id+'?month='+date(0,1).slice(0,7),409);
    await call('POST','',403,request(secondMonth,review.reviewDigest),clerk);await call('POST','',404,request(secondMonth,review.reviewDigest),foreign,foreign.currentTenantId);
    await sell('SYN-NEXT-2',1000,date(-2,3));
    const stale=await call('POST','',409,request(secondMonth,review.reviewDigest));assert.match(stale.error,/changed/);
    const reviewed=await call('GET',path,200);assert.notEqual(reviewed.reviewDigest,review.reviewDigest);assert.equal(reviewed.totals.closingCents,2155);
    // Change predecessor identity evidence in the disposable fixture only; no native archived edit exists.
    await db.update(moduleWorkflowItems).set({data:{...prior.data,sourceDigest:'a'.repeat(64)}}).where(eq(moduleWorkflowItems.id,prior.id));
    await call('POST','',409,request(secondMonth,reviewed.reviewDigest));
    await db.update(moduleWorkflowItems).set({data:prior.data}).where(eq(moduleWorkflowItems.id,prior.id));
    const closed=await call('POST','',201,request(secondMonth,reviewed.reviewDigest));
    assert.equal(closed.data.closingCents,2155);assert.equal(closed.data.sourceDigest,reviewed.sourceDigest);assert.equal(closed.data.reviewDigest,undefined);
    await sell('SYN-LATER',500,date(-1,2));
    const replay=await call('POST','',200,request(secondMonth,reviewed.reviewDigest));assert.deepEqual(replay,closed);
    await db.update(moduleWorkflowItems).set({data:{...closed.data,closingCents:2156}}).where(eq(moduleWorkflowItems.id,closed.id));
    await call('POST','',409,request(secondMonth,reviewed.reviewDigest));
    await db.update(moduleWorkflowItems).set({data:closed.data}).where(eq(moduleWorkflowItems.id,closed.id));
    await call('POST','',409,request(secondMonth,review.reviewDigest));
    assert.deepEqual(await call('GET',path,200),{state:'already_closed',tenantId:tenant,consignorId:party.id,month:secondMonth,archiveId:closed.id});
    assert.equal((await db.execute<{n:number}>(sql`SELECT count(*)::int AS n FROM module_workflow_items WHERE tenant_id=${tenant} AND item_type='industry_v1:period_statement'`)).rows[0].n,2);
  }finally{await app.close();await db.delete(activityFeed).where(eq(activityFeed.tenantId,tenant));await db.delete(moduleWorkflowItems).where(eq(moduleWorkflowItems.tenantId,tenant));await cleanupUser(clerk.id);await cleanupUser(foreign.id);await cleanupUser(owner.id);if(moduleId)await cleanupModule(moduleId);await databasePool.end();}
});
