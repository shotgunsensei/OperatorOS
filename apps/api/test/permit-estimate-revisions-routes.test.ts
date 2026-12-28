import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed estimate family creates independent numbered revisions without rewriting accepted source',async()=>{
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
    const projectData={site:'Synthetic estimate worksite',owner:'Synthetic contractor',targetDate:'2026-12-23'};
    const job=expectStatus(await add('project','Synthetic scope',projectData),201);
    const neighbor=expectStatus(await add('project','Neighboring scope',projectData),201);
    const today=new Date().toISOString().slice(0,10);
    const sevenDays=new Date(Date.now()+7*86_400_000).toISOString().slice(0,10);
    const original=expectStatus(await add('job_estimate','Original scoped estimate',{projectId:job.id,scope:'Original equipment scope',laborCents:'65000',
      materialCents:'25000',allowanceCents:'10000',validThrough:sevenDays,presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:''}),201);
    const path=(j:string,e:string)=>'/projects/'+j+'/estimates/'+e+'/revisions';
    const rootPath=path(job.id,original.id);
    const command={requestId:randomUUID(),relationship:'revision',expectedVersion:original.version,title:'Revised optional fixture scope',
      scope:'Separate scope and locked predecessor',laborCents:'67550',materialCents:'25000',allowanceCents:'10000',validThrough:sevenDays};
    expectStatus(await call(owner,'POST',rootPath,command),409);
    expectStatus(await call(other,'GET',rootPath),404);
    expectStatus(await call(staff,'GET',rootPath),404);
    const present=(estimate:{id:string;version:number})=>call(owner,'PATCH','/industry-operations/'+estimate.id,{
      expectedVersion:estimate.version,status:'presented',data:{presentedOn:today}});
    const accept=(estimate:{id:string;version:number},approvalRef:string)=>call(owner,'PATCH','/industry-operations/'+estimate.id,{
      expectedVersion:estimate.version,status:'accepted',data:{decidedOn:today,decisionBy:'Synthetic customer',approvalRef}});
    const presented=expectStatus(await present(original),200);
    const accepted=expectStatus(await accept(presented,'BASE-ACCEPTED-1'),200);
    const good={...command,expectedVersion:accepted.version};
    expectStatus(await call(owner,'POST',rootPath,{...good,laborCents:'099'}),400);
    expectStatus(await call(owner,'POST',rootPath,command),409);
    expectStatus(await call(staff,'POST',rootPath,good),404);
    expectStatus(await call(owner,'POST',path(neighbor.id,original.id),good),404);
    const two=await Promise.all([call(owner,'POST',rootPath,good),call(owner,'POST',rootPath,good)]);
    assert.deepEqual(two.map(r=>r.statusCode).sort(),[200,201],two.map(r=>r.body).join(' / '));
    const draft=two[0].json().estimate;
    assert.deepEqual(two[1].json().estimate,draft);
    assert.equal(draft.serial,2);
    assert.equal(draft.parentEstimateId,original.id);
    assert.equal(draft.status,'draft');
    assert.equal(draft.data.laborCents,'67550');
    assert.equal(draft.data.approvalRef,'');
    expectStatus(await call(owner,'POST',rootPath,{...good,title:'Different payload same request'}),409);
    const alt=expectStatus(await call(owner,'POST',rootPath,{...good,requestId:randomUUID(),relationship:'alternate',
      title:'Lower priced alternate',laborCents:'60005'}),201).estimate;
    assert.equal(alt.serial,3);
    assert.equal(alt.relationship,'alternate');
    assert.equal(alt.data.laborCents,'60005');
    const family=expectStatus(await call(owner,'GET',path(job.id,alt.id)),200);
    assert.equal(family.selected.id,alt.id);
    assert.deepEqual(family.versions.map((row:{id:string;serial:number;status:string})=>[row.id,row.serial,row.status]),
      [[original.id,1,'accepted'],[draft.id,2,'draft'],[alt.id,3,'draft']]);
    const publicDraft=await present(draft), shown=expectStatus(publicDraft,200);
    const confirmed=expectStatus(await accept(shown,'REVISED-ACCEPTED-2'),200);
    assert.equal(confirmed.data.laborCents,'67550');
    const successor=expectStatus(await call(owner,'POST',path(job.id,confirmed.id),{...good,requestId:randomUUID(),
      expectedVersion:confirmed.version,title:'Second iteration from written revision',laborCents:'70525'}),201).estimate;
    assert.equal(successor.serial,4);
    assert.equal(successor.parentEstimateId,confirmed.id);
    const unchanged=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===original.id);
    assert.deepEqual(unchanged,accepted);
    const anchored=expectStatus(await call(owner,'GET',path(job.id,successor.id)),200);
    assert.deepEqual(anchored.versions.map((row:{id:string;serial:number})=>[row.id,row.serial]),
      [[original.id,1],[draft.id,2],[alt.id,3],[successor.id,4]]);
    const link=await db.select().from(moduleWorkflowItems).where(and(eq(moduleWorkflowItems.tenantId,owner.currentTenantId),
      eq(moduleWorkflowItems.itemType,'construction_estimate_revision_v1')));
    assert.equal(link.length,3);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+link[0].id,{title:'Try rewriting lineage',expectedVersion:1}),404);
    const unit=expectStatus(await call(owner,'POST','/unit-price-templates',{requestId:randomUUID(),title:'Exact proposal items',lines:[
      {label:'Install fixture',unit:'hour',category:'labor',unitPriceCents:11500},{label:'Fixture kit',unit:'each',category:'material',unitPriceCents:23800}]}),201).template;
    const priced=expectStatus(await call(owner,'POST','/projects/'+job.id+'/estimates/'+successor.id+'/unit-price-snapshots',{
      requestId:randomUUID(),templateId:unit.templateId,templateVersion:1,templateSha256:unit.sha256,expectedEstimateVersion:successor.version,quantitiesMilli:[1500,2000]}),201).snapshot;
    const locked=expectStatus(await present({id:successor.id,version:priced.packet.appliedEstimateVersion}),200);
    const chosen=expectStatus(await accept(locked,'ITEMIZED-ACCEPTANCE'),200);
    const altPresented=expectStatus(await present(alt),200);
    const proposal='/projects/'+job.id+'/estimates/'+successor.id+'/proposal-documents';
    const previewPath=proposal+'/preview?alternates='+alt.id;
    expectStatus(await call(staff,'GET',previewPath),404);
    expectStatus(await call(other,'GET',previewPath),404);
    const preview=expectStatus(await call(owner,'GET',previewPath),200);
    assert.equal(preview.packet.primary.version,chosen.version);
    assert.equal(preview.packet.primary.itemization.lines.length,2);
    assert.equal(preview.packet.primary.totalCents,64850);
    assert.equal(preview.packet.primary.approvalRef,'ITEMIZED-ACCEPTANCE');
    assert.equal(preview.packet.alternates[0].id,alt.id);
    assert.equal(preview.packet.alternates[0].itemization,null);
    assert.equal(preview.packet.alternates[0].version,altPresented.version);
    const save={requestId:randomUUID(),expectedSha256:preview.sha256,alternateIds:[alt.id]};
    expectStatus(await call(owner,'POST',proposal,{...save,expectedSha256:'0'.repeat(64)}),409);
    const saved=expectStatus(await call(owner,'POST',proposal,save),201).document;
    assert.deepEqual(saved.packet,preview.packet);
    assert.deepEqual(expectStatus(await call(owner,'POST',proposal,save),200).document,saved);
    expectStatus(await call(owner,'POST',proposal,{...save,alternateIds:[]}),409);
    expectStatus(await call(staff,'GET',proposal),404);
    expectStatus(await call(other,'GET',proposal),404);
    expectStatus(await accept(altPresented,'ALTERNATE-DECISION'),200);
    expectStatus(await call(owner,'POST',proposal,{...save,requestId:randomUUID()}),409);
    assert.deepEqual(expectStatus(await call(owner,'GET',proposal),200).documents,[saved]);
    const preserved=expectStatus(await call(owner,'GET','/industry-operations'),200).records.find((r:{id:string})=>r.id===successor.id);
    assert.deepEqual(preserved,chosen);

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
