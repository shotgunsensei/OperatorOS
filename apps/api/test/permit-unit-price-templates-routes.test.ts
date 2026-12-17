import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed unit-price library applies the exact selected immutable version only to a same-job draft',async()=>{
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
    const today=new Date().toISOString().slice(0,10);
    const future=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
    const project=expectStatus(await add('project','Synthetic unit-price job',{site:'Synthetic site',owner:'Synthetic contact',targetDate:future}),201);
    const neighboring=expectStatus(await add('project','Other synthetic job',{site:'Synthetic site B',owner:'Synthetic contact',targetDate:future}),201);
    const estimate=async (projectId:string)=>expectStatus(await add('job_estimate','Synthetic draft estimate',{projectId,scope:'Synthetic estimate scope',
      laborCents:'100',materialCents:'200',allowanceCents:'300',validThrough:future,presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''}),201);
    const first=await estimate(project.id),second=await estimate(neighboring.id);
    const library='/unit-price-templates';
    const cmd={requestId:randomUUID(),title:'Synthetic rough-in prices',lines:[
      {label:'Prep',unit:'hour',category:'labor',unitPriceCents:101},
      {label:'Fixture',unit:'piece',category:'material',unitPriceCents:2505},
      {label:'Contingency',unit:'line',category:'allowance',unitPriceCents:99},
    ]};
    expectStatus(await call(staff,'GET',library),404);
    expectStatus(await call(staff,'POST',library,cmd),404);
    expectStatus(await call(owner,'POST',library,{...cmd,lines:[cmd.lines[0],{...cmd.lines[0],label:'prep'}]}),409);
    expectStatus(await call(owner,'POST',library,{...cmd,lines:[{...cmd.lines[0],unitPriceCents:12.5}]}),400);
    const one=expectStatus(await call(owner,'POST',library,cmd),201).template;
    assert.equal(one.version,1);
    assert.equal(expectStatus(await call(owner,'POST',library,cmd),200).template.templateId,one.templateId);
    const template=library+'/'+one.templateId;
    expectStatus(await call(other,'GET',template),404);
    const subsequent={requestId:randomUUID(),title:'Synthetic revised unit prices',expectedVersion:1,
      lines:cmd.lines.map((line,i)=>i===0?{...line,unitPriceCents:700}:line)};
    const two=expectStatus(await call(owner,'POST',template+'/versions',subsequent),201).template;
    assert.equal(two.version,2);
    expectStatus(await call(owner,'POST',template+'/versions',{...subsequent,requestId:randomUUID()}),409);
    const older=expectStatus(await call(owner,'GET',template+'?version=1'),200);
    assert.equal(older.template.sha256,one.sha256);
    assert.equal(older.template.lines[0].unitPriceCents,101);
    assert.deepEqual(older.versions.map((r:{version:number})=>r.version),[2,1]);
    const apply=(j:string,id:string)=>'/projects/'+j+'/estimates/'+id+'/unit-price-snapshots';
    const path=apply(project.id,first.id);
    const request={requestId:randomUUID(),templateId:one.templateId,templateVersion:1,templateSha256:one.sha256,expectedEstimateVersion:first.version,
      quantitiesMilli:[500,1250,0]};
    expectStatus(await call(staff,'POST',path,request),404);
    expectStatus(await call(other,'POST',path,request),404);
    expectStatus(await call(owner,'POST',apply(neighboring.id,first.id),request),404);
    expectStatus(await call(owner,'POST',path,{...request,templateSha256:two.sha256}),409);
    expectStatus(await call(owner,'POST',path,{...request,quantitiesMilli:[500,1250]}),409);
    expectStatus(await call(owner,'POST',path,{...request,quantitiesMilli:[0,0,0]}),409);
    const parallel=await Promise.all([call(owner,'POST',path,request),call(owner,'POST',path,request)]);
    assert.deepEqual(parallel.map(r=>r.statusCode).sort(),[200,201],parallel.map(r=>r.body).join(' / '));
    const applied=parallel[0].json().snapshot;
    assert.deepEqual(parallel[1].json().snapshot,applied);
    assert.deepEqual(applied.packet.before,{labor:100,material:200,allowance:300});
    assert.deepEqual(applied.packet.totals,{labor:51,material:3131,allowance:0});
    assert.equal(applied.packet.amount,3182);
    assert.equal(applied.packet.templateVersion,1);
    assert.equal(applied.packet.lines[0].unitPriceCents,101);
    assert.equal(applied.packet.appliedEstimateVersion,first.version+1);
    expectStatus(await call(owner,'POST',path,{...request,requestId:randomUUID()}),409);
    const reused=expectStatus(await call(owner,'POST',apply(neighboring.id,second.id),{...request,requestId:randomUUID(),templateVersion:2,
      templateSha256:two.sha256,expectedEstimateVersion:second.version}),201).snapshot;
    assert.equal(reused.packet.totals.labor,350);
    const estimateList=expectStatus(await call(owner,'GET','/industry-operations'),200).records;
    const changed=estimateList.find((r:{id:string})=>r.id===first.id);
    assert.equal(changed.data.laborCents,'51');
    assert.equal(changed.data.materialCents,'3131');
    assert.equal(changed.data.scope,'Synthetic estimate scope');
    assert.equal(changed.data.approvalRef,'');
    const present=expectStatus(await call(owner,'PATCH','/industry-operations/'+first.id,{status:'presented',expectedVersion:changed.version,
      data:{presentedOn:today}}),200);
    expectStatus(await call(owner,'POST',path,{...request,requestId:randomUUID(),expectedEstimateVersion:present.version}),409);
    const saved=expectStatus(await call(owner,'GET',path),200);
    assert.equal(saved.estimate.status,'presented');
    assert.equal(saved.snapshots.length,1);
    assert.deepEqual(saved.snapshots[0],applied);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+applied.id,{title:'Rewriting the old estimate price',expectedVersion:1}),404);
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
