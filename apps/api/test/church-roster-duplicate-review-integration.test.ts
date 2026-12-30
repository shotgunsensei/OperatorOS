import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Two exact roster entries expose only authorized reference evidence and never merge',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-roster-preview-disposable-fixture-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values({tenantId:tenant,userId:staff.id,role:'member'});
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:true,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:staff.id,moduleId:module.id,accessLevel:'user'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();

    const request=(path:string,payload:Record<string,unknown>,user=owner)=>app.inject({
      method:'POST',url:base+path,headers:headers(user),payload,
    });
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(result:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(result.statusCode,status,result.body);return result.json();
    }
    const userPayload=(title:string,team:string)=>({kind:'volunteer',title,data:{team,roleNotes:'Preserve me'}});
    const rows=[{name:'Taylor Example',team:'Media'}];
    const preview=check(await request('/roster-import/preview',{rows}),200);
    check(await request('/roster-import/commit',{rows,requestId:randomUUID(),previewDigest:preview.previewDigest}),201);
    const imported=check(await list(),200).records[0];
    const explicit=check(await request('',userPayload('taylor example','MEDIA')),201);
    const unrelated=check(await request('',userPayload('Other person','Welcome')),201);
    const foreign=check(await request('',userPayload('Taylor Example','Media'),outsider),201);
    await db.insert(moduleWorkflowItems).values([
      {tenantId:tenant,createdByUserId:owner.id,moduleSlug:slug,itemType:'industry_v1:volunteer_identity_link',
        title:'PRIVATE_ACCOUNT',status:'revoked',deletedAt:new Date(),data:{volunteerId:imported.id,userId:staff.id}},
      {tenantId:tenant,createdByUserId:owner.id,moduleSlug:slug,itemType:'industry_v1:coverage_receipt',
        title:'PRIVATE_COVERAGE',status:'recorded',data:{previousVolunteerId:explicit.id,serviceId:randomUUID()}},
      {tenantId:tenant,createdByUserId:owner.id,moduleSlug:slug,itemType:'industry_v1:church_adult_service_presence',
        title:'PRIVATE_ATTENDANCE',status:'present',data:{rosterId:explicit.id,accountId:staff.id}},
      {tenantId:outsider.currentTenantId,createdByUserId:outsider.id,moduleSlug:slug,itemType:'industry_v1:volunteer_qualification',
        title:'FOREIGN_REFERENCE',status:'verified',data:{volunteerId:imported.id}},
    ]);
    const review=(left=imported,right=explicit,user=owner)=>app.inject({method:'GET',url:base+'/roster-duplicate-review?'+
      new URLSearchParams({leftId:left.id,leftVersion:String(left.version),rightId:right.id,rightVersion:String(right.version)}),headers:headers(user)});
    check(await review(imported,explicit,staff),404);
    check(await review(imported,explicit,outsider),404);
    check(await review(imported,foreign),404);
    check(await review(imported,imported),400);
    check(await review({...imported,version:imported.version+1},explicit),409);
    const original=check(await list(),200).records;
    const response=await review();
    assert.equal(response.headers['cache-control'],'no-store');
    const comparison=check(response,200);
    assert.equal(comparison.labelMatch,'same-import-label');
    assert.equal(comparison.consolidation,'blocked-no-stable-source');
    assert.equal(comparison.left.id,imported.id);
    assert.equal(comparison.right.version,explicit.version);
    assert.deepEqual(comparison.left.referenceCategories,['Account link history']);
    assert.deepEqual(comparison.right.referenceCategories,['Coverage or staffing history','Adult staffed attendance history']);
    assert.equal(response.body.includes(staff.id),false);
    assert.doesNotMatch(response.body,/PRIVATE_|FOREIGN_REFERENCE|Preserve me/);
    const different=check(await review(imported,unrelated),200);
    assert.equal(different.labelMatch,'different-import-label');
    assert.deepEqual(different.right.referenceCategories,[]);
    assert.equal(different.consolidation,'blocked-no-stable-source');
    check(await request('/roster-duplicate-review',{leftId:imported.id,rightId:explicit.id}),404);
    assert.deepEqual(check(await list(),200).records,original);
    const teamPath='/roster-team-change',people=[{id:explicit.id,version:explicit.version},{id:unrelated.id,version:unrelated.version}],teamPlan={team:'Service team',people};
    check(await request(teamPath+'/review',teamPlan,staff),403);check(await request(teamPath+'/review',teamPlan,outsider),409);
    check(await request(teamPath+'/review',{team:'New team',people:[{id:imported.id,version:imported.version},{id:explicit.id,version:explicit.version}]}),409);
    check(await request(teamPath+'/review',{team:'Media',people:[{id:explicit.id,version:explicit.version}]}),409);
    const teamReview=check(await request(teamPath+'/review',teamPlan),200);
    assert.equal(teamReview.facts.team,'Service team');assert.equal(teamReview.facts.people.length,2);assert.doesNotMatch(JSON.stringify(teamReview),/Preserve me|PRIVATE_|FOREIGN_REFERENCE/);
    const teamCommand={plan:teamPlan,digest:teamReview.digest,requestId:randomUUID(),confirmed:true};
    check(await request(teamPath+'/confirm',{...teamCommand,digest:'0'.repeat(64)}),409);
    const race=await Promise.all([request(teamPath+'/confirm',teamCommand),request(teamPath+'/confirm',teamCommand)]);
    const changed=check(race[0],200);assert.deepEqual(check(race[1],200),changed);
    assert.equal(changed.changes.length,2);check(await request(teamPath+'/confirm',{...teamCommand,requestId:randomUUID()}),409);
    const latest=check(await list(),200).records;
    for(const previous of [explicit,unrelated]){
      const saved=latest.find((r:any)=>r.id===previous.id);assert.equal(saved.version,previous.version+1);assert.equal(saved.title,previous.title);assert.equal(saved.status,previous.status);assert.deepEqual(saved.data,{...previous.data,team:'Service team'});
    }
    assert.deepEqual(latest.find((r:any)=>r.id===imported.id),imported);
    const afterComparison=check(await review(imported,latest.find((r:any)=>r.id===explicit.id)),200);
    assert.deepEqual(afterComparison.right.referenceCategories,comparison.right.referenceCategories);
    assert.equal(afterComparison.consolidation,'blocked-no-stable-source');

  } finally {
    await app.close();
    const ids=actors.map(user=>user.currentTenantId);
    if(ids.length) {
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      if(fixture) {
        await db.delete(tenantUserModuleAccess).where(and(inArray(tenantUserModuleAccess.tenantId,ids),inArray(tenantUserModuleAccess.moduleId,[fixture.id])));
        await db.delete(tenantModules).where(and(inArray(tenantModules.tenantId,ids),inArray(tenantModules.moduleId,[fixture.id])));
      }
    }
    for(const user of actors.reverse())await cleanupUser(user.id);
    if(fixture)await cleanupModule(fixture.id);
  }
});
