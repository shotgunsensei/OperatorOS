import assert from 'node:assert/strict';
import test from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers,tenantUserModuleAccess} from '../src/schema.js';
import {registerConsignmentStoreCredit} from '../src/lib/industry/consignment-store-credit.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

const scope='/v1/modules/consignment/industry-operations';
test('signed manager ledger preserves exact cents, history and tenant fencing under race',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='consignment-payout-exception-disposable-only';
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
    const path=scope+'/store-credit/CR-0123456789ABCDEF',ref=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    const issue={kind:'issue',reference:ref(1),cents:2501,originalId:null,revision:0,reason:'approved_adjustment',reviewed:true};
    assert.equal((await call('GET',path,undefined,staff)).statusCode,403);
    // Membership guard deliberately conceals the existence of foreign tenants.
    const hidden=await call('GET',path,undefined,outsider,tenant);
    assert.equal(hidden.statusCode,404);
    assert.doesNotMatch(hidden.body,/entries|balance|revision|CR-0123456789ABCDEF/);
    assert.equal((await call('POST',path,{...issue,customerEmail:'not-allowed@example.invalid'})).statusCode,400);
    const orig=await call('POST',path,issue);assert.equal(orig.statusCode,201,orig.body);
    assert.equal(orig.json().accountCode,'CR-0123456789ABCDEF');
    const replay=await call('POST',path,issue);assert.equal(replay.statusCode,200);
    assert.equal(replay.json().accountCode,orig.json().accountCode);
    assert.deepEqual(replay.json().entry,orig.json().entry);
    assert.equal((await call('POST',path,{...issue,cents:2500})).statusCode,409);
    assert.equal((await call('POST',path.replace('ABCDEF','000000'),issue)).statusCode,409);
    const foreign=await call('GET',path,undefined,outsider,outsider.currentTenantId);
    assert.equal(foreign.statusCode,200,foreign.body);assert.deepEqual(foreign.json(),{accountCode:'CR-0123456789ABCDEF',entries:[],balance:0,revision:0});
    const debit={...issue,kind:'redeem',reason:'external_credit_use',cents:1401,revision:1,reference:ref(2)};
    const pair=await Promise.all([call('POST',path,debit),call('POST',path,{...debit,reference:ref(3)},reviewer)]);
    assert.deepEqual(pair.map(r=>r.statusCode).sort(),[201,409],pair.map(r=>r.body).join(' '));
    const entry=pair.find(r=>r.statusCode===201)!.json().entry;
    const reverse={...debit,kind:'reverse',reason:'recording_error',reference:ref(4),revision:2,originalId:entry.id};
    assert.equal((await call('POST',path,reverse)).statusCode,201);
    assert.equal((await call('POST',path,{...reverse,reference:ref(5),revision:3})).statusCode,409);
    const get=await call('GET',path);assert.equal(get.headers['cache-control'],'private, no-store');
    assert.deepEqual(get.json().entries.map((e:{delta:number})=>e.delta),[2501,-1401,1401]);
    assert.equal(get.json().balance,2501);
    assert.equal(get.json().accountCode,'CR-0123456789ABCDEF');
    assert.equal((await call('PATCH',scope+'/'+entry.id,{expectedVersion:1,title:'Rewrite'})).statusCode,404);
    const secondPath=scope+'/store-credit/CR-1111111111111111';
    const secondIssue=await call('POST',secondPath,{...issue,reference:ref(20),cents:300});assert.equal(secondIssue.statusCode,201);
    assert.equal((await call('POST',secondPath,{...issue,kind:'reverse',reference:ref(21),cents:300,revision:1,originalId:secondIssue.json().entry.id,reason:'recording_error'})).statusCode,201);
    // Disposable fixture moves the original first issue into prior UTC day to exercise the opening balance.
    const today=new Date().toISOString().slice(0,10),previous=new Date(Date.now()-86400000).toISOString().slice(0,10);
    await db.update(moduleWorkflowItems).set({createdAt:new Date(previous+'T12:00:00Z')}).where(eq(moduleWorkflowItems.id,orig.json().entry.id));
    const report=scope+'/store-credit-reconciliation',q='?from='+today+'&through='+today;
    const privateRows=async()=>(await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'consignment-store-credit-private')))).sort((a,b)=>a.id.localeCompare(b.id));
    const before=await privateRows();assert.equal((await call('GET',report+q,undefined,staff)).statusCode,403);
    const none=await call('GET',report+q,undefined,outsider,outsider.currentTenantId);assert.equal(none.statusCode,200);assert.equal(none.json().totals.accountCount,0);
    const reviewed=await call('GET',report+q);assert.equal(reviewed.statusCode,200,reviewed.body);const evidence=reviewed.json();
    assert.deepEqual(evidence.totals,{accountCount:2,entryCount:4,openingCents:2501,issueCents:300,useCents:1401,reverseIssueCents:300,reverseUseCents:1401,closingCents:2501});
    const csv=await call('GET',report+'.csv'+q+'&digest='+evidence.digest);assert.equal(csv.statusCode,200,csv.body);assert.equal(csv.headers['x-consignment-credit-digest'],evidence.digest);assert.doesNotMatch(csv.body,/00000000-0000-4000-8000-|approved_adjustment|external_credit_use/);assert.deepEqual(await privateRows(),before);
    const invalid=before.find(r=>r.id===entry.id)!;await db.update(moduleWorkflowItems).set({data:{...invalid.data,delta:-1400}}).where(eq(moduleWorkflowItems.id,entry.id));assert.equal((await call('GET',report+q)).statusCode,409);await db.update(moduleWorkflowItems).set({data:invalid.data}).where(eq(moduleWorkflowItems.id,entry.id));
    assert.equal((await call('POST',secondPath,{...issue,reference:ref(22),cents:100,revision:2})).statusCode,201);
    assert.equal((await call('GET',report+'.csv'+q+'&digest='+evidence.digest)).statusCode,409);
    const native=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,tenant),eq(moduleWorkflowItems.moduleSlug,'consignment')));
    assert.deepEqual(native,[]);
  }finally{
    await app?.close();
    const ids=people.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantUserModuleAccess).where(inArray(tenantUserModuleAccess.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    if(people[0]&&people.length>1)await db.delete(tenantUsers).where(and(
      eq(tenantUsers.tenantId,people[0].currentTenantId),inArray(tenantUsers.userId,people.slice(1).map(u=>u.id))));
    for(const u of people)await cleanupUser(u.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
