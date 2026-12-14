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
    const past=(days:number)=>new Date(Date.now()-days*86_400_000).toISOString().slice(0,10);
    const consignorId=ref(40);
    const [terms]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',
      itemType:'industry_v1:custody_terms',title:'Synthetic dated donation terms',status:'recorded',
      data:{consignorId,effectiveOn:past(7),saleWindowDays:2,minimumNoticeDays:1,donationAllowed:true,sourceReference:'SYNTH-TERMS'}}).returning();
    const originalDonation={consignorId,sku:'SYNTH-DONATION',custodyCause:'expiry_reviewed',handoffOn:today,handoffReference:'SYNTH-ACTUAL-DONATION',
      noticeSentOn:past(3),noticeReference:'SYNTH-ORIGINAL-NOTICE',pickupDueOn:past(1),donationAuthorization:'SYNTH-WRITTEN-AUTH',
      custodyTermsId:terms.id,custodyTermsSnapshot:JSON.stringify({intakeOn:past(6),expiresOn:past(4),minimumNoticeDays:1,donationAllowed:true})};
    const [donated,legacy,copied]=await db.insert(moduleWorkflowItems).values([
      originalDonation,{...originalDonation,custodyTermsId:null,custodyTermsSnapshot:null},{...originalDonation,consignorId:ref(41)},
    ].map(data=>({tenantId:tenant,createdByUserId:owner.id,moduleSlug:'consignment',itemType:'industry_v1:stock_item',
      title:'Synthetic original completed donation',status:'donated',data}))).returning();
    const donation=scope+'/physical-handbacks/'+donated.id;
    const donationReport={...report,expectedVersion:donated.version,reference:ref(6),reason:'reported_donation_documentation_gap'};
    assert.equal((await call('GET',scope+'/physical-handbacks/'+legacy.id)).statusCode,404);
    assert.equal((await call('GET',scope+'/physical-handbacks/'+copied.id)).statusCode,404);
    assert.equal((await call('GET',donation,undefined,staff)).statusCode,403);
    assert.equal((await call('GET',donation,undefined,outsider,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('POST',donation,{...donationReport,reason:'reported_physical_return'})).statusCode,409);
    assert.equal((await call('POST',donation,{...donationReport,expectedVersion:donated.version+1})).statusCode,409);
    const dReported=await call('POST',donation,donationReport);
    assert.equal(dReported.statusCode,201,dReported.body);
    assert.equal(dReported.json().stockId,donated.id);
    assert.equal(dReported.json().stage,'donated');
    assert.equal(dReported.json().report.canConfirm,false);
    assert.doesNotMatch(dReported.body,/SYNTH-WRITTEN-AUTH|SYNTH-ORIGINAL-NOTICE/);
    const dClose={...close,reportId:dReported.json().report.id,expectedVersion:donated.version,reason:'verified_donation_documentation',reference:ref(7)};
    assert.equal((await call('POST',donation,dClose)).statusCode,409);
    assert.equal((await call('POST',donation,{...dClose,reportId:caseId},reviewer)).statusCode,409);
    const dClosed=await Promise.all([call('POST',donation,dClose,reviewer),call('POST',donation,dClose,reviewer)]);
    assert.deepEqual(dClosed.map(result=>result.statusCode).sort(),[200,201]);
    assert.equal(dClosed[0].json().closure.outcome,'verified_donation_documentation');
    const [originalAfterReview]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,donated.id));
    assert.deepEqual(originalAfterReview,donated);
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
