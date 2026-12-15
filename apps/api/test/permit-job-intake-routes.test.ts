import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed manager lead intake requires a fresh duplicate review and creates one receipt and job',async()=>{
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
    const intake='/job-intake';
    const addJob=(u:Actor,title:string,site:string,ownerName:string)=>
      call(u,'POST','/industry-operations',{kind:'project',title,data:{site,owner:ownerName,targetDate:'2026-12-23'}});
    const request={requestId:randomUUID(),title:'Synthetic remodel lead',site:'123 FICTIONAL   AVENUE',contact:'Avery Test',
      targetDate:'2026-12-23',scopeNote:'Internal estimated scope only'};
    expectStatus(await call(staff,'POST',intake,request),404);
    expectStatus(await call(staff,'GET',intake),404);
    expectStatus(await call(owner,'POST',intake,{...request,targetDate:'2026-02-30'}),400);
    const created=expectStatus(await call(owner,'POST',intake,request),201).lead;
    assert.equal(created.status,'pending');
    assert.equal(expectStatus(await call(owner,'POST',intake,request),200).lead.id,created.id);
    expectStatus(await call(owner,'POST',intake,{...request,title:'Different retry'}),409);
    const leadPath=intake+'/'+created.id;
    expectStatus(await call(other,'GET',leadPath),404);
    expectStatus(await call(staff,'GET',leadPath),404);
    const initially=expectStatus(await call(owner,'GET',leadPath),200);
    assert.deepEqual(initially.matches,[]);
    assert.match(initially.reviewToken,/^[a-f0-9]{64}$/);
    expectStatus(await addJob(other,'Other tenant duplicate','123 fictional avenue','Avery Test'),201);
    assert.equal(expectStatus(await call(owner,'GET',leadPath),200).reviewToken,initially.reviewToken);
    const former=expectStatus(await addJob(owner,'Existing remodel','123 fictional avenue','Different name'),201);
    const drafted={requestId:randomUUID(),reviewToken:initially.reviewToken,disposition:'new_job',reason:''};
    expectStatus(await call(owner,'POST',leadPath+'/convert',drafted),409);
    const reviewed=expectStatus(await call(owner,'GET',leadPath),200);
    assert.equal(reviewed.matches.length,1);
    assert.equal(reviewed.matches[0].sameSite,true);
    assert.equal(reviewed.matches[0].sameContact,false);
    assert.equal(reviewed.matches[0].id,former.id);
    expectStatus(await call(owner,'POST',leadPath+'/convert',{...drafted,reviewToken:reviewed.reviewToken}),409);
    const link={...drafted,reviewToken:reviewed.reviewToken,disposition:'link_existing',
      existingJobId:former.id,reason:'The same site and scope were already accepted.'};
    expectStatus(await call(staff,'POST',leadPath+'/convert',link),404);
    expectStatus(await call(other,'POST',leadPath+'/convert',link),404);
    const linked=expectStatus(await call(owner,'POST',leadPath+'/convert',link),201).lead;
    assert.equal(linked.status,'linked');
    assert.equal(linked.receipt.jobId,former.id);
    assert.equal(linked.receipt.reviewedBy,owner.id);
    assert.deepEqual(expectStatus(await call(owner,'POST',leadPath+'/convert',link),200).lead,linked);

    const secondRequest={...request,requestId:randomUUID(),title:'Separate synthetic storefront',site:'150 Example Road',contact:'Different name'};
    const second=expectStatus(await call(owner,'POST',intake,secondRequest),201).lead;
    const secondPath=intake+'/'+second.id;
    const confirmed=expectStatus(await call(owner,'GET',secondPath),200);
    assert.equal(confirmed.matches[0].sameSite,false);
    assert.equal(confirmed.matches[0].sameContact,true);
    const command={requestId:randomUUID(),reviewToken:confirmed.reviewToken,disposition:'new_job',
      reason:'The same contact owns a separate project at another site.'};
    expectStatus(await call(owner,'POST',secondPath+'/convert',{...command,disposition:'link_existing',existingJobId:former.id}),409);
    const concurrent=await Promise.all([call(owner,'POST',secondPath+'/convert',command),call(owner,'POST',secondPath+'/convert',command)]);
    assert.deepEqual(concurrent.map(x=>x.statusCode).sort(),[200,201],concurrent.map(x=>x.body).join(' / '));
    const saved=concurrent[0].json().lead;
    assert.deepEqual(concurrent[1].json().lead,saved);
    assert.equal(saved.status,'converted');
    expectStatus(await call(owner,'POST',secondPath+'/convert',{...command,requestId:randomUUID()}),409);
    const after=expectStatus(await call(owner,'GET','/industry-operations'),200).records as Array<{id:string;title:string;version:number;data:Record<string,string>}>;
    assert.equal(after.length,2);
    const existing=after.find(row=>row.id===former.id);
    assert.equal(existing?.version,former.version);
    assert.deepEqual(existing?.data,former.data);
    const newJob=after.find(row=>row.id===saved.receipt.jobId);
    assert.deepEqual(newJob?.data,{site:secondRequest.site,owner:secondRequest.contact,targetDate:secondRequest.targetDate});
    expectStatus(await call(owner,'PATCH','/industry-operations/'+second.id,{title:'Overwrite receipt',expectedVersion:2}),404);
    const receiptEvents=await db.select().from(activityFeed).where(and(eq(activityFeed.tenantId,owner.currentTenantId),
      eq(activityFeed.entityId,second.id),eq(activityFeed.action,'permit_job_lead_converted')));
    assert.equal(receiptEvents.length,1);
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
