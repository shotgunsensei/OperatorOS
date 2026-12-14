import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed warranty duplicate review matches exact same-job evidence without modifying either callback',async()=>{
  await ensureSchemaReady();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  let membership:{tenantId:string;userId:string}|undefined;
  let fixtureModule:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty';
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>
    app.inject({method,url:base+path,headers:auth(u),payload});
  const expectStatus=(r:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  try{
    const owner=await createTestUser();actors.push(owner);
    const other=await createTestUser();actors.push(other);
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    membership={tenantId:owner.currentTenantId,userId:staff.id};
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values({...membership,role:'member'});
    await db.insert(tenantUserModuleAccess).values({...membership,moduleId:fixtureModule.id,accessLevel:'user'});
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    // The root registration passes its existing effective manager resolver.
    if(!app.hasRoute({method:'POST',url:base+'/projects/:projectId/closeout-packets'})){
      registerConstructionCloseoutRoutes(app,(raw:unknown)=>{
        const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
        return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
          ['owner','admin'].includes(request.tenantContext?.role??''));
      });
    }
    await app.ready();
    const add=(kind:string,title:string,data:Record<string,string>)=>call(owner,'POST','/industry-operations',{kind,title,data});
    const data={site:'Example address',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add('project','Synthetic closeout job',data),201);
    const neighborJob=expectStatus(await add('project','Different job',data),201);
    const addCallback=(jobId:string,title:string,reported='2026-12-10')=>add('warranty',title,{projectId:jobId,
      reported,due:'2026-12-20',contact:'Synthetic private contact not returned',note:'Synthetic private details not compared',resolution:''});
    const primary=expectStatus(await addCallback(project.id,'Primary repair call'),201);
    const duplicate=expectStatus(await addCallback(project.id,'Repeated repair call'),201);
    const different=expectStatus(await addCallback(project.id,'Same ID on different reported day','2026-12-11'),201);
    const foreign=expectStatus(await addCallback(neighborJob.id,'Other job call'),201);
    const basePath='/projects/'+project.id+'/warranty-duplicate-review';
    const initial=expectStatus(await call(owner,'GET',basePath),200);
    assert.deepEqual(initial.candidates,[]);
    assert.ok(!JSON.stringify(initial).includes('Synthetic private'));
    expectStatus(await call(staff,'GET',basePath),404);
    expectStatus(await call(other,'GET',basePath),404);
    const evidence=(callback:{id:string;version:number},ref='WRK-CASE-188')=>({requestId:randomUUID(),callbackId:callback.id,
      expectedVersion:callback.version,reference:ref,previousEvidenceId:null,confirmed:true});
    expectStatus(await call(owner,'POST',basePath+'/evidence',evidence(foreign)),404);
    expectStatus(await call(staff,'POST',basePath+'/evidence',evidence(duplicate)),403);
    const cmd=evidence(primary);
    const a=expectStatus(await call(owner,'POST',basePath+'/evidence',cmd),201).evidence;
    expectStatus(await call(owner,'POST',basePath+'/evidence',cmd),200);
    const b=expectStatus(await call(owner,'POST',basePath+'/evidence',evidence(duplicate,'wrk-case-188')),201).evidence;
    expectStatus(await call(owner,'POST',basePath+'/evidence',evidence(different)),201);
    const current=expectStatus(await call(owner,'GET',basePath),200);
    assert.equal(current.candidates.length,1);
    assert.deepEqual(current.candidates[0].callbacks.map((r:{id:string})=>r.id).sort(),[primary.id,duplicate.id].sort());
    const mark={requestId:randomUUID(),canonicalId:primary.id,duplicateId:duplicate.id,
      canonicalSha256:a.sha256,duplicateSha256:b.sha256,previousLinkId:null,note:'One previously recorded intake notice for one callback.',confirmed:true};
    expectStatus(await call(other,'POST',basePath+'/links',mark),404);
    expectStatus(await call(owner,'POST',basePath+'/links',{...mark,duplicateSha256:'a'.repeat(64)}),409);
    const saved=expectStatus(await call(owner,'POST',basePath+'/links',mark),201).link;
    expectStatus(await call(owner,'POST',basePath+'/links',mark),200);
    expectStatus(await call(owner,'POST',basePath+'/links',{...mark,requestId:randomUUID(),canonicalId:duplicate.id,
      duplicateId:primary.id,canonicalSha256:b.sha256,duplicateSha256:a.sha256}),409);
    const still=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    assert.equal(still.find((v:{id:string})=>v.id===duplicate.id).version,duplicate.version);
    assert.equal(still.find((v:{id:string})=>v.id===duplicate.id).status,duplicate.status);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+duplicate.id,{expectedVersion:duplicate.version,status:'scheduled'}),200);
    const stale=expectStatus(await call(owner,'GET',basePath),200);
    assert.equal(stale.candidates.length,0);
    assert.equal(stale.links[0].id,saved.id);
    assert.equal(stale.links[0].current,false);
    const staleMark={...mark,requestId:randomUUID(),previousLinkId:saved.id};
    expectStatus(await call(owner,'POST',basePath+'/links',staleMark),409);
    const removed=expectStatus(await call(owner,'POST',basePath+'/links/'+saved.id+'/withdraw',{
      requestId:randomUUID(),note:'Withdraw after callback record changed.'}),201).link;
    assert.equal(removed.kind,'withdrawal');
    assert.equal(removed.previousLinkId,saved.id);
  }finally{
    await app.close();
    if(membership){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
