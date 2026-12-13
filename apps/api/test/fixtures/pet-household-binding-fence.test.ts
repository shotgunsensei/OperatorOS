import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {and,eq,inArray,sql} from 'drizzle-orm';
import fastify from 'fastify';
import cookie from '@fastify/cookie';
import {db} from '../../src/db.js';
import {activityFeed,moduleWorkflowItems as items,tenantModules,tenantUsers,users} from '../../src/schema.js';
import {signToken} from '../../src/lib/auth.js';
import {registerIndustryOperationsRoutes} from '../../src/routes/industry-operations-routes.js';
import {cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady} from '../_setup.js';
import {fixtureBindingType,fixtureManagerPath,fixturePath,registerPetHouseholdFenceFixture,type ExternalAuthority} from './pet-household-binding-fence.js';

test('test-only signed Pet household fence denies unsafe authority before any manifest fetch',async()=>{
  await ensureSchemaReady();
  const app=fastify();
  const people:Awaited<ReturnType<typeof createTestUser>>[]=[];
  const create=async()=>{const user=await createTestUser();people.push(user);return user;};
  let moduleId:string|undefined;
  try{
    const [own,other,subject,unlinked,viewer]=await Promise.all([create(),create(),create(),create(),create()]);
    const tenantId=own.currentTenantId,otherTenant=other.currentTenantId;
    const mod=await createTestModule('pet-service-manager');moduleId=mod.id;
    await db.insert(tenantModules).values([tenantId,otherTenant].map(tenantId=>
      ({tenantId,moduleId:mod.id,status:'enabled',source:'admin',allowAllMembers:true})));
    await db.insert(tenantUsers).values({tenantId,userId:viewer.id,role:'viewer'});
    const authorities=new Map<string,ExternalAuthority[]>();
    const manifestCalls:{tenantId:string;householdId:string}[]=[];
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    registerPetHouseholdFenceFixture(app,{
      authorityFor:async user=>authorities.get(user)??[],
      readSafeManifest:async scope=>{
        manifestCalls.push(scope);
        const [value]=await db.select({petCount:sql<number>`count(*)::int`}).from(items).where(and(eq(items.tenantId,scope.tenantId),
          eq(items.moduleSlug,'pet-service-manager'),eq(items.itemType,'industry_v1:pet_profile'),sql`${items.data}->>'householdId'=${scope.householdId}`));
        return value;
      },
    });
    const stock=fastify();registerPetHouseholdFenceFixture(stock);
    assert.equal((await stock.inject(fixturePath)).statusCode,404);
    await stock.close();
    const ops='/v1/modules/pet-service-manager/industry-operations';
    const request=(method:'GET'|'POST'|'PATCH',url:string,user=own,workspace?:string,payload?:Record<string,unknown>)=>
      app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,
        tokenVersion:user.tokenVersion,sessionType:'platform'}),...(workspace?{'x-tenant-id':workspace}:{})}});
    const check=(response:{statusCode:number;body:string;json():any},status:number)=>{
      assert.equal(response.statusCode,status,response.body);return response.json();
    };
    const post=async(kind:string,title:string,data:Record<string,unknown>,actor=own,workspace=tenantId)=>
      check(await request('POST',ops,actor,workspace,{kind,title,data}),201);
    const house=await post('household','Same display title',{handoff:'PRIVATE household notes'});
    const wrongHouse=await post('household','Same display title',{handoff:''});
    const foreign=await post('household','Same display title',{handoff:''},other,otherTenant);
    await post('pet_profile','PRIVATE Moss',{householdId:house.id,species:'Dog',handling:'PRIVATE handling'});
    await post('pet_profile','PRIVATE foreign pet',{householdId:foreign.id,species:'Dog',handling:''},other,otherTenant);
    const first:ExternalAuthority={authorityId:randomUUID(),sequence:1,subjectId:subject.id,tenantId,householdId:house.id,status:'active'};
    const bind=(authority=first,actor=own,workspace=tenantId,overrides:Record<string,unknown>={})=>
      request('POST',fixtureManagerPath+'/bind',actor,workspace,{subjectId:authority.subjectId,householdId:authority.householdId,
        authorityId:authority.authorityId,authoritySequence:authority.sequence,...overrides});
    const read=(actor=subject)=>request('GET',fixturePath,actor);
    const deny=async(response:Promise<{statusCode:number;body:string;json():any}>,status:number)=>{
      const count=manifestCalls.length;check(await response,status);assert.equal(manifestCalls.length,count);
    };
    await deny(app.inject(fixturePath),401);
    await deny(read(),404);
    await deny(bind(),404); // Signed manager does not create trusted authority.
    authorities.set(subject.id,[first]);
    await deny(bind(first,viewer),403);
    await deny(bind(first,other,otherTenant),404);
    await deny(bind(first,own,tenantId,{householdId:wrongHouse.id}),404);
    await deny(bind(first,own,tenantId,{email:subject.email}),400);
    await deny(read(),404); // Trusted proof alone is not a binding.
    const bindings=await Promise.all([bind(),bind()]);
    assert.deepEqual(bindings.map(r=>r.statusCode).sort(),[200,201]);
    const binding=bindings[0].json();
    await deny(read(unlinked),404);
    await deny(request('GET',fixturePath+'?householdId='+foreign.id,subject),400);
    await deny(request('GET',fixturePath,subject,otherTenant),404);
    const actual=await read();
    assert.equal(actual.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(actual,200),{manifest:{petCount:1}});
    assert.deepEqual(manifestCalls,[{tenantId,householdId:house.id}]);
    assert.doesNotMatch(actual.body,/PRIVATE|householdId|subjectId|tenantId|authorityId|contact/);
    check(await request('GET',ops,subject,tenantId),404); // No generic workspace access was granted.
    authorities.set(subject.id,[first,{...first,authorityId:randomUUID(),sequence:2}]);
    await deny(read(),404); // Duplicate authoritative proofs.
    authorities.set(subject.id,[{...first,status:'deactivated'}]);
    await deny(read(),404);
    authorities.set(subject.id,[{...first,tenantId:otherTenant,householdId:foreign.id}]);
    await deny(read(),404);
    authorities.set(subject.id,[{...first,householdId:wrongHouse.id}]);
    await deny(read(),404);
    const second={...first,authorityId:randomUUID(),sequence:2};
    authorities.set(subject.id,[second]);
    await deny(read(),404); // Matching subject with newer proof invalidates old binding.
    await deny(bind(first),409);
    authorities.set(subject.id,[first]);
    const [duplicate]=await db.insert(items).values({tenantId,moduleSlug:'pet-service-manager',itemType:fixtureBindingType,
      title:'Synthetic integrity fault',status:'bound',createdByUserId:own.id,
      data:{subjectId:subject.id,householdId:wrongHouse.id,authorityId:randomUUID(),authoritySequence:1}}).returning({id:items.id});
    await deny(read(),404); // Duplicate live database rows, even under trusted source.
    await db.delete(items).where(eq(items.id,duplicate.id));
    await db.update(users).set({status:'inactive'}).where(eq(users.id,subject.id));
    await deny(read(),404);
    await db.update(users).set({status:'active'}).where(eq(users.id,subject.id));
    await db.insert(tenantUsers).values({tenantId,userId:subject.id,role:'viewer'});
    await deny(read(),404);
    await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,subject.id)));
    const revoke=(actor=own,workspace=tenantId,expectedVersion=1)=>
      request('PATCH',fixtureManagerPath+'/'+binding.id+'/revoke',actor,workspace,{expectedVersion});
    await deny(revoke(other,otherTenant),404);
    await deny(revoke(own,tenantId,2),409);
    assert.equal(check(await revoke(),200).state,'revoked');
    await deny(read(),404);
    await deny(bind(),409);
    authorities.set(subject.id,[{...first,sequence:2}]);
    await deny(bind({...first,sequence:2}),409); // Same proof ID cannot be rebadged.
    authorities.set(subject.id,[second]);
    check(await bind(second),201);
    assert.deepEqual(check(await read(),200),{manifest:{petCount:1}});
    assert.deepEqual(manifestCalls,[{tenantId,householdId:house.id},{tenantId,householdId:house.id}]);
    const memberships=await db.select().from(tenantUsers).where(and(eq(tenantUsers.tenantId,tenantId),eq(tenantUsers.userId,subject.id)));
    assert.equal(memberships.length,0);
  }finally{
    await app.close();
    const ids=people.map(person=>person.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(items).where(inArray(items.tenantId,ids));
      if(moduleId)await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),eq(tenantModules.moduleId,moduleId)));
    }
    for(const person of people.reverse())await cleanupUser(person.id);
    if(moduleId)await cleanupModule(moduleId);
  }
});
