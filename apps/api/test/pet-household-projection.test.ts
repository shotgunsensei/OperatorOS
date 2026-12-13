import assert from 'node:assert/strict';
import {test} from 'node:test';
import {and,eq,inArray} from 'drizzle-orm';
import {db} from '../src/db.js';
import {activityFeed,moduleWorkflowItems,tenantModules,tenantUserModuleAccess,tenantUsers} from '../src/schema.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from './_setup.js';

test('dormant Pet household projection requires a signed exact link and never grants the generic module',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET||='isolated-pet-household-projection-test';
  const [{default:fastify},{default:cookie},{signToken},{registerIndustryOperationsRoutes},{registerDormantPetHouseholdProjectionRoutes}]=
    await Promise.all([import('fastify'),import('@fastify/cookie'),import('../src/lib/auth.js'),
      import('../src/routes/industry-operations-routes.js'),import('../src/routes/pet-household-projection-routes.js')]);
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [manager,alice,beth,unbound,staff,outsider]=await Promise.all([create(),create(),create(),create(),create(),create()]);
    const tenantId=manager.currentTenantId;
    const module=await createTestModule('pet-service-manager');
    moduleId=module.id;
    await db.insert(tenantModules).values([
      {tenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
      {tenantId:outsider.currentTenantId,moduleId,status:'enabled',source:'admin',allowAllMembers:true},
    ]);
    await db.insert(tenantUsers).values([
      {tenantId,userId:alice.id,role:'viewer'},{tenantId,userId:beth.id,role:'viewer'},
      {tenantId,userId:unbound.id,role:'viewer'},{tenantId,userId:staff.id,role:'member'},
    ]);
    await db.insert(tenantUserModuleAccess).values([alice,beth].map(user=>({tenantId,userId:user.id,moduleId:module.id,accessLevel:'none'})));
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    const root='/v1/modules/pet-service-manager';
    // Nothing is mounted by the production Pet factory.
    const stock=await fastify().register(cookie);
    await registerIndustryOperationsRoutes(stock);
    assert.equal((await stock.inject(root+'/my-pet-household')).statusCode,404);
    await stock.close();
    await registerDormantPetHouseholdProjectionRoutes(app);
    const headers=(user:typeof manager,tenant=tenantId)=>({'x-tenant-id':tenant,authorization:'Bearer '+
      signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'})});
    const req=(method:'GET'|'POST'|'PATCH',path:string,user=manager,payload?:Record<string,unknown>,tenant=tenantId)=>
      app.inject({method,url:root+path,headers:headers(user,tenant),payload});
    const check=(r:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(r.statusCode,status,r.body);return r.json();
    };
    const post=(data:Record<string,unknown>,actor=manager,ts=tenantId)=>req('POST','/industry-operations',actor,data,ts);
    const houseInput=(title:string)=>({kind:'household',title,data:{handoff:'Private household marker'}});
    const a=check(await post(houseInput('Synthetic Household A')),201);
    const b=check(await post(houseInput('Synthetic Household B')),201);
    const outside=check(await post(houseInput('Outside household'),outsider,outsider.currentTenantId),201);
    const profile=async(title:string,householdId:string)=>check(await post({kind:'pet_profile',title,data:{householdId,species:'Dog',handling:'Private handling marker'}}),201);
    const [petA,petB]=await Promise.all([profile('Synthetic Moss',a.id),profile('Synthetic Birch',b.id)]);
    const booking=(petId:string,startTime='09:00')=>post({kind:'service_booking',title:'Private booking label',data:{petId,date:'2027-01-13',
      startTime,duration:45,staff:'Private worker label',location:'Private location',instruction:'Private staff instructions',followUp:''}});
    await booking(petA.id).then(r=>check(r,201));await booking(petB.id,'10:00').then(r=>check(r,201));
    const bind=(memberId:string,householdId:string,user=manager)=>req('POST','/pet-household-links',user,{memberId,householdId});
    assert.equal((await app.inject(root+'/my-pet-household')).statusCode,401);
    check(await req('GET','/my-pet-household',alice),404);
    check(await req('GET','/my-pet-household',unbound),404);
    check(await req('GET','/my-pet-household',staff),404);
    check(await bind(alice.id,a.id,staff),404);
    check(await bind(unbound.id,a.id),404); // Viewer with inherited broad Pet access is not eligible.
    check(await bind(staff.id,a.id),404);
    check(await bind(alice.id,outside.id),404);
    const concurrent=await Promise.all([bind(alice.id,a.id),bind(alice.id,a.id)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,201]);
    const link=concurrent.find(r=>r.statusCode===201)!.json();
    assert.equal(concurrent.find(r=>r.statusCode===200)!.json().id,link.id);
    check(await bind(alice.id,b.id),409);
    check(await bind(beth.id,b.id),201);
    const response=await req('GET','/my-pet-household',alice);
    const payload=check(response,200);
    assert.equal(response.headers['cache-control'],'private, no-store');
    assert.deepEqual(payload,{appointments:[{pet:'Synthetic Moss',date:'2027-01-13',localTime:'09:00',status:'booked'}]});
    assert.deepEqual(check(await req('GET','/my-pet-household',beth),200).appointments.map((r:{pet:string})=>r.pet),['Synthetic Birch']);
    assert.equal(/Private|Synthetic Birch|email|ownerSummary|worker|tenantId/i.test(response.body),false);
    check(await req('GET','/my-pet-household?householdId='+b.id,alice),400);
    check(await app.inject({method:'GET',url:root+'/my-pet-household',headers:{'x-tenant-id':tenantId,authorization:'Bearer '+
      signToken({userId:alice.id,email:alice.email,role:alice.role,tokenVersion:alice.tokenVersion,sessionType:'module',
        moduleId:'food-truck-ops',tenantId})}}),403);
    check(await req('GET','/my-pet-household',alice,undefined,outsider.currentTenantId),404);
    check(await req('GET','/industry-operations',alice),403);
    check(await req('PATCH','/industry-operations/'+link.id,manager,{status:'active',expectedVersion:1}),404);
    const management=check(await req('GET','/pet-household-links'),200);
    assert.equal(management.links.length,2);
    check(await req('GET','/pet-household-links',staff),404);
    check(await req('PATCH','/pet-household-links/'+link.id,manager,{status:'revoked',expectedVersion:2}),409);
    assert.equal(check(await req('PATCH','/pet-household-links/'+link.id,manager,{status:'revoked',expectedVersion:1}),200).status,'revoked');
    check(await req('GET','/my-pet-household',alice),404);
    check(await req('GET','/my-pet-household',beth),200);
    // If central entitlement is changed independently, scoped reads fail closed.
    await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,tenantId),eq(tenantUserModuleAccess.userId,beth.id)));
    check(await req('GET','/my-pet-household',beth),404);
    const retained=check(await req('GET','/pet-household-links'),200).links.find((row:{id:string})=>row.id===link.id);
    assert.deepEqual([retained.status,retained.householdId,retained.memberId],['revoked',a.id,alice.id]);
  }finally{
    await app.close();
    const ids=people.map(user=>user.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));
    }
    for(const user of people.reverse())await cleanupUser(user.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
