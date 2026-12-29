import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {and,eq,sql} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {signToken} from '../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';
test('signed manager applies exactly one due markdown batch all-or-none and reopens immutable receipt',async t=>{
  await ensureSchemaReady();const app=fastify();type Actor=Awaited<ReturnType<typeof createTestUser>>;const actors:Actor[]=[];
  const actor=async()=>{const u=await createTestUser();actors.push(u);return u;};let tenant:string|undefined,mod:string|undefined;
  const base='/v1/modules/consignment/industry-operations';
  try{
    const manager=await actor(),secondAccount=await actor(),clerkAccount=await actor(),foreign=await actor();tenant=manager.currentTenantId;mod=(await createTestModule('consignment')).id;
    const second={...secondAccount,currentTenantId:tenant},clerk={...clerkAccount,currentTenantId:tenant};
    await db.insert(tenantModules).values([tenant,foreign.currentTenantId].map(tenantId=>({tenantId,moduleId:mod!,status:'enabled' as const,source:'admin' as const,allowAllMembers:true})));
    await db.insert(tenantUsers).values([second,clerk].map(u=>({tenantId:tenant!,userId:u.id,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values([second,clerk].map(u=>({tenantId:tenant!,userId:u.id,moduleId:mod!,accessLevel:u===second?'manager' as const:'user' as const})));
    await app.register(cookie);await registerIndustryOperationsRoutes(app);await app.ready();
    const call=(u:Actor,method:'GET'|'POST'|'PATCH',payload?:Record<string,unknown>,suffix='')=>app.inject({method,url:base+suffix,payload,headers:{authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),'x-tenant-id':u.currentTenantId}});
    const check=(r:Awaited<ReturnType<typeof call>>,s:number)=>{assert.equal(r.statusCode,s,r.body);return r.json();};
    const consignor=check(await call(manager,'POST',{kind:'consignor',title:'Synthetic consignor',data:{reference:'SYN-1'}}),201);
    const stock=async(tag:string)=>{const received=check(await call(manager,'POST',{kind:'stock_item',title:'Synthetic '+tag,data:{consignorId:consignor.id,sku:tag,askingPriceCents:9500,consignorShareBps:6000,saleCents:null,saleDate:null,settledDate:null,settlementReference:null}}),201);
      return check(await call(manager,'PATCH',{expectedVersion:received.version,status:'on_floor'},'/'+received.id),200);};
    const due=new Date(Date.now()+86400_000).toISOString().slice(0,10);
    const pairs=await Promise.all(Array.from({length:10},(_,i)=>stock('MD-SYN-'+i)));
    const policy=JSON.stringify({reference:'WINTER-POLICY',version:1,percent:20,minimumCents:7000});
    const policyCommand=(ref:string,rows:typeof pairs,rule=policy,newCents=7600)=>({kind:'markdown_batch_plan',title:'Synthetic policy batch',data:{effectiveOn:due,reference:ref,reason:'Review each original shelf price.',reviewed:true,policy:rule,lines:JSON.stringify(rows.map(r=>({stockId:r.id,expectedVersion:r.version,oldCents:9500,newCents})))}});
    check(await call(manager,'POST',policyCommand('POLICY-TAMPER',pairs.slice(0,2),policy,7599)),400);
    check(await call(manager,'POST',policyCommand('POLICY-FLOOR',pairs.slice(0,2),JSON.stringify({reference:'WINTER-POLICY',version:1,percent:20,minimumCents:7700}))),400);
    const policyBatch=check(await call(manager,'POST',policyCommand('POLICY-GOOD',pairs.slice(0,2))),201);
    assert.equal(policyBatch.data.policy,policy);assert.equal(policyBatch.data.policyVersion,1);
    check(await call(manager,'POST',policyCommand('POLICY-CONFLICT',pairs.slice(2,4),JSON.stringify({reference:'WINTER-POLICY',version:1,percent:20,minimumCents:7100}))),409);
    check(await call(clerk,'POST',policyCommand('POLICY-CLERK',pairs.slice(2,4))),403);
    const schedule=async(ref:string,rows:typeof pairs)=>check(await call(manager,'POST',{kind:'markdown_batch_plan',title:'Synthetic scheduled batch',data:{effectiveOn:due,reference:ref,reason:'Review each original shelf price.',reviewed:true,
      lines:JSON.stringify(rows.map((r,i)=>({stockId:r.id,expectedVersion:r.version,oldCents:9500,newCents:7500+i})))}}),201);
    const [good,stale,partial,withdrawn,overlap]=await Promise.all([Promise.resolve(policyBatch),schedule('BATCH-STALE',pairs.slice(2,4)),schedule('BATCH-PARTIAL',pairs.slice(4,6)),schedule('BATCH-WITHDRAWN',pairs.slice(6,8)),schedule('BATCH-OVERLAP',pairs.slice(8,10))]);
    const command=(batch:typeof good)=>({kind:'markdown_batch_application',title:'Apply exact due batch',data:{batchId:batch.id,expectedBatchVersion:batch.version,requestId:randomUUID(),effectiveOn:batch.data.effectiveOn,reference:batch.data.reference,expectedLines:batch.data.lines,expectedPlanIds:batch.data.planIds,reviewed:true}});
    const apply=command(good);check(await call(manager,'POST',apply),409);check(await call(clerk,'POST',apply),403);check(await call(foreign,'POST',apply),404);
    t.mock.timers.enable({apis:['Date'],now:new Date(due+'T12:00:00Z')});
    const held=check(await call(manager,'PATCH',{expectedVersion:pairs[3].version,status:'held'},'/'+pairs[3].id),200);assert.equal(held.status,'held');
    check(await call(manager,'POST',command(stale)),409);
    const partPlan=JSON.parse(partial.data.planIds)[1];
    check(await call(manager,'POST',{kind:'markdown_application',title:'Apply one exact plan',data:{planId:partPlan,reviewed:true}}),201);
    check(await call(manager,'POST',command(partial)),409);
    const withdrawnPlan=JSON.parse(withdrawn.data.planIds)[1],withdrawnStock=pairs[7];
    check(await call(manager,'POST',{kind:'markdown_withdrawal',title:'Withdraw exact plan',data:{planId:withdrawnPlan,stockId:withdrawnStock.id,expectedVersion:withdrawnStock.version,oldCents:9500,newCents:7501,effectiveOn:due,reference:'WD-BATCH-1',reason:'Item needs separate shelf review.',reviewed:true}}),201);
    check(await call(manager,'POST',command(withdrawn)),409);
    // Older overlapping plans may predate the current scheduler's overlap fence.
    const overlappingStock=pairs[9];
    await db.insert(items).values({tenantId:tenant!,moduleSlug:'consignment',itemType:'industry_v1:markdown_plan',createdByUserId:manager.id,title:'Synthetic legacy overlap',status:'scheduled',
      data:{stockId:overlappingStock.id,expectedVersion:overlappingStock.version,oldCents:9500,newCents:7100,effectiveOn:due,reference:'MD-LEGACY-OVERLAP',reason:'Legacy synthetic plan.',sku:overlappingStock.data.sku,stockTitle:overlappingStock.title}});
    check(await call(manager,'POST',command(overlap)),409);
    for(const index of [2,4,6,8]){const [untouched]=await db.select().from(items).where(eq(items.id,pairs[index].id));assert.equal(untouched.data.askingPriceCents,9500);assert.equal(untouched.version,pairs[index].version);}
    check(await call(manager,'POST',{...apply,data:{...apply.data,expectedLines:stale.data.lines}}),409);
    const race=await Promise.all([call(manager,'POST',apply),call(manager,'POST',apply)]);assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,201]);const receipt=race[0].json();assert.deepEqual(race[1].json(),receipt);assert.equal(receipt.data.recordedByMe,true);
    const ids=JSON.parse(receipt.data.applicationIds);assert.equal(new Set(ids).size,2);
    check(await call(second,'POST',apply),409);check(await call(manager,'POST',{...apply,data:{...apply.data,requestId:randomUUID()}}),409);
    const listed=check(await call(manager,'GET'),200).records;
    assert.deepEqual(listed.find((r:{id:string})=>r.id===receipt.id),receipt);
    assert.equal(check(await call(second,'GET'),200).records.find((r:{id:string})=>r.id===receipt.id).data.recordedByMe,false);
    assert.equal(check(await call(clerk,'GET'),200).records.some((r:{id:string})=>r.id===receipt.id),false);
    for(const [i,id] of ids.entries()){
      const event=listed.find((r:{id:string})=>r.id===id);assert.equal(event.kind,'markdown_application');assert.equal(event.data.newCents,7600);
      const [changed]=await db.select().from(items).where(eq(items.id,pairs[i].id));assert.equal(changed.data.askingPriceCents,7600);assert.equal(changed.version,pairs[i].version+1);
      assert.equal(changed.data.consignorShareBps,pairs[i].data.consignorShareBps);assert.equal(changed.status,'on_floor');assert.equal(changed.data.saleCents,null);
    }
    assert.equal((await db.select().from(items).where(and(eq(items.tenantId,tenant),eq(items.itemType,'industry_v1:markdown_batch_application')))).length,1);
    const [original]=await db.select().from(items).where(eq(items.id,good.id));assert.equal(original.version,1);assert.equal(original.status,'scheduled');
    check(await call(manager,'PATCH',{expectedVersion:1,data:{...receipt.data,reference:'CHANGED'}},'/'+receipt.id),409);
  }finally{t.mock.timers.reset();await app.close();if(tenant){await db.delete(activityFeed).where(eq(activityFeed.tenantId,tenant));await db.delete(items).where(eq(items.tenantId,tenant));}
    for(const u of actors.reverse())await cleanupUser(u.id);if(mod)await cleanupModule(mod);}
});
