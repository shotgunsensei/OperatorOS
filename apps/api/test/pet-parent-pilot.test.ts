import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('default-off Pet parent pilot permits one signed nonmember report only after exact manager release and consent',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='isolated-pet-parent-pilot-test';
  const [{default:fastify},{default:cookie},{signToken},{registerIndustryOperationsRoutes},{registerPetParentPilotRoutes}]=
    await Promise.all([import('fastify'),import('@fastify/cookie'),import('../src/lib/auth.js'),
      import('../src/routes/industry-operations-routes.js'),import('../src/routes/pet-parent-pilot-routes.js')]);
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,member,ownerAccount,otherParent,outsider]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('pet-service-manager');
    moduleId=module.id;
    await db.insert(tenantModules).values([
      {tenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
      {tenantId:outsider.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
    ]);
    await db.insert(tenantUsers).values({tenantId,userId:member.id,role:'viewer'});
    const stock=fastify();
    registerPetParentPilotRoutes(stock);
    assert.equal((await stock.inject('/v1/pet-parent-pilot/access')).statusCode,404);
    await stock.close();
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    registerPetParentPilotRoutes(app,{syntheticPilot:true});
    const modulePath='/v1/modules/pet-service-manager';
    const stockPet=modulePath+'/industry-operations';
    const admin=modulePath+'/pet-parent-pilot/grants';
    const parent='/v1/pet-parent-pilot';
    const headers=(user:typeof manager,tenant=tenantId)=>({'x-tenant-id':tenant,authorization:'Bearer '+
      signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})});
    const req=(method:'GET'|'POST'|'PATCH',url:string,actor=manager,payload?:Record<string,unknown>,tenant=tenantId)=>
      app.inject({method,url,headers:headers(actor,tenant),payload});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const household=async(title:string)=>check(await req('POST',stockPet,manager,{kind:'household',title,data:{handoff:'Private household'}}),201);
    const [mossHouse,birchHouse]=await Promise.all([household('Synthetic House A'),household('Synthetic House B')]);
    const setupVisit=async(householdId:string,petName:string,startTime:string)=>{
      const pet=check(await req('POST',stockPet,manager,{kind:'pet_profile',title:petName,
        data:{householdId,species:'Dog',handling:'Private handling instructions'}}),201);
      const visit=check(await req('POST',stockPet,manager,{kind:'service_booking',title:'Private booking title',data:{
        petId:pet.id,date:'2027-02-10',startTime,duration:35,staff:'Private Staff',location:'Private location',
        instruction:'Private access instruction',followUp:''}}),201);
      const arrived=check(await req('PATCH',stockPet+'/'+visit.id,manager,{status:'arrived',expectedVersion:visit.version}),200);
      return check(await req('PATCH',stockPet+'/'+visit.id,manager,{status:'completed',expectedVersion:arrived.version,
        data:{careOutcome:'as_planned',ownerSummary:'We practiced a calm wait.',followUp:'Private follow-up',ownerHomework:'Another owned field'}}),200);
    };
    const mossVisit=await setupVisit(mossHouse.id,'Synthetic Moss','11:00');
    const birchVisit=await setupVisit(birchHouse.id,'Synthetic Birch','12:00');
    const requestGrant=(userId:string,householdId=mossHouse.id,visitId=mossVisit.id,visitVersion=mossVisit.version,actor=manager,tenant=tenantId)=>
      req('POST',admin,actor,{userId,householdId,visitId,visitVersion,confirmedIdentity:true},tenant);
    assert.equal((await app.inject(parent+'/access')).statusCode,401);
    check(await req('GET',parent+'/access',ownerAccount),404);
    check(await req('GET',parent+'/report',ownerAccount),404);
    check(await requestGrant(member.id),404);
    check(await requestGrant(ownerAccount.id,birchHouse.id,mossVisit.id),404);
    check(await requestGrant(ownerAccount.id,mossHouse.id,mossVisit.id,mossVisit.version-1),404);
    check(await requestGrant(ownerAccount.id,mossHouse.id,mossVisit.id,mossVisit.version,outsider,outsider.currentTenantId),404);
    check(await req('POST',admin,manager,{userId:ownerAccount.id,householdId:mossHouse.id,visitId:mossVisit.id,visitVersion:mossVisit.version}),400);
    const offers=await Promise.all([requestGrant(ownerAccount.id),requestGrant(ownerAccount.id)]);
    assert.deepEqual(offers.map(response=>response.statusCode).sort(),[200,201]);
    const offer=offers.find(response=>response.statusCode===201)!.json();
    check(await requestGrant(ownerAccount.id,birchHouse.id,birchVisit.id,birchVisit.version),409);
    check(await requestGrant(otherParent.id,birchHouse.id,birchVisit.id,birchVisit.version),201);
    const pre=await req('GET',parent+'/access',ownerAccount);
    assert.equal(pre.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(pre,200),{stage:'consent_required'});
    check(await req('GET',parent+'/report',ownerAccount),404);
    check(await req('POST',parent+'/admit',ownerAccount,{consent:'guessed',householdId:birchHouse.id}),400);
    const accepts=await Promise.all([req('POST',parent+'/admit',ownerAccount,{consent:'read_one_released_visit_v1'}),
      req('POST',parent+'/admit',ownerAccount,{consent:'read_one_released_visit_v1'})]);
    assert.ok(accepts.every(response=>response.statusCode===200));
    const own=await req('GET',parent+'/report',ownerAccount);
    assert.deepEqual(check(own,200),{report:{pet:'Synthetic Moss',date:'2027-02-10',outcome:'as_planned',summary:'We practiced a calm wait.'}});
    assert.doesNotMatch(own.body,/Private|Synthetic Birch|Another owned field|tenantId|petId|visitId|approvedBy/i);
    check(await req('GET',parent+'/report?visitId='+birchVisit.id,ownerAccount),400);
    check(await req('GET',parent+'/report',otherParent),404);
    check(await req('POST',parent+'/admit',otherParent,{consent:'read_one_released_visit_v1'}),200);
    assert.equal(check(await req('GET',parent+'/report',otherParent),200).report.pet,'Synthetic Birch');
    check(await app.inject({method:'GET',url:parent+'/report',headers:{authorization:'Bearer '+
      signToken({userId:ownerAccount.id,email:ownerAccount.email,role:ownerAccount.role,tokenVersion:ownerAccount.tokenVersion,
        sessionType:'module',moduleId:'food-truck-ops',tenantId:ownerAccount.currentTenantId})}}),403);
    const [birchProfile]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,String(birchVisit.data.petId)));
    const renamed=check(await req('PATCH',stockPet+'/'+birchProfile.id,manager,{title:'Different pet display name',expectedVersion:birchProfile.version}),200);
    check(await req('GET',parent+'/report',otherParent),404);
    check(await req('PATCH',stockPet+'/'+birchProfile.id,manager,{title:'Synthetic Birch',expectedVersion:renamed.version}),200);
    assert.equal(check(await req('GET',parent+'/report',otherParent),200).report.pet,'Synthetic Birch');

    check(await req('GET',stockPet,ownerAccount),404);
    check(await req('POST',stockPet,ownerAccount,{kind:'household',title:'No unauthorized write',data:{handoff:''}}),404);
    check(await req('PATCH',stockPet+'/'+offer.id,manager,{status:'revoked',expectedVersion:1}),404);
    check(await req('GET',admin,ownerAccount),404);
    const options=check(await req('GET',admin),200).grants.find((grant:{id:string})=>grant.id===offer.id);
    assert.equal(options.version,2);
    check(await req('PATCH',admin+'/'+offer.id+'/revoke',manager,{expectedVersion:1}),409);
    assert.equal(check(await req('PATCH',admin+'/'+offer.id+'/revoke',manager,{expectedVersion:options.version}),200).status,'revoked');
    check(await req('GET',parent+'/report',ownerAccount),404);
    check(await req('GET',parent+'/access',ownerAccount),404);
    const memberships=await db.select().from(tenantUsers).where(and(eq(tenantUsers.tenantId,tenantId),
      inArray(tenantUsers.userId,[ownerAccount.id,otherParent.id])));
    assert.equal(memberships.length,0);
    // An independently changed central role must not keep both pilot and workspace access.
    await db.insert(tenantUsers).values({tenantId,userId:otherParent.id,role:'viewer'});
    check(await req('GET',parent+'/report',otherParent),404);
    const [untouched]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,mossVisit.id));
    assert.equal(untouched.version,mossVisit.version);
    assert.equal(untouched.data.ownerSummary,'We practiced a calm wait.');
  }finally{
    await app.close();
    const tenantIds=people.map(user=>user.currentTenantId);
    if(tenantIds.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,tenantIds));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenantIds));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,tenantIds),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
