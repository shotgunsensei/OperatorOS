import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Church roster preview is read-only; stale snapshots and non-managers cannot import; replay never duplicates',async()=>{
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
    const existing=check(await request('',userPayload('Taylor Example','Media')),201);
    check(await app.inject({method:'PATCH',url:base+'/'+existing.id,headers:headers(owner),payload:{
      expectedVersion:existing.version,status:'inactive',
    }}),200);
    const rows=[
      {name:' Taylor Example ',team:'MEDIA'},{name:'Kim Example',team:'Hospitality'},
      {name:'kim example',team:'hospitality'},{name:'Morgan Example',team:'Worship'},
    ];
    const preview=()=>request('/roster-import/preview',{rows});
    check(await request('/roster-import/preview',{rows},staff),403);
    check(await request('/roster-import/preview',{rows:[...rows,{name:'Contact Name',team:'Finance',email:'not sent'}]}),400);
    const first=check(await preview(),200);
    assert.deepEqual([first.added,first.existing,first.repeated],[2,1,1]);
    assert.equal(check(await list(),200).records.length,1);
    const commit=(requestId:string,previewDigest:string,user=owner,mapped=rows)=>
      request('/roster-import/commit',{requestId,previewDigest,rows:mapped},user);
    const oldRef=randomUUID();
    check(await commit(oldRef,first.previewDigest,staff),403);
    check(await commit(oldRef,first.previewDigest,outsider),409);
    check(await request('',userPayload('Morgan Example','Worship')),201);
    assert.equal(check(await commit(oldRef,first.previewDigest),409).code,'CHURCH_ROSTER_PREVIEW_STALE');
    assert.equal(check(await list(),200).records.length,2);
    const reviewed=check(await preview(),200);
    assert.deepEqual([reviewed.added,reviewed.existing,reviewed.repeated],[1,2,1]);
    const id=randomUUID();
    const results=await Promise.all([commit(id,reviewed.previewDigest),commit(id,reviewed.previewDigest)]);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201]);
    assert.deepEqual(results[0].json().receipt,results[1].json().receipt);
    assert.deepEqual(results[0].json().receipt,{requestId:id,added:1,existing:2,repeated:1});
    assert.equal(check(await commit(id,reviewed.previewDigest,owner,rows.slice(0,2)),409).code,'CHURCH_ROSTER_RECEIPT_CONFLICT');
    const saved=check(await list(),200).records as Array<{id:string;kind:string;status:string;title:string;data:Record<string,unknown>}>;
    assert.equal(saved.length,3);
    assert.ok(saved.every(row=>row.kind==='volunteer'));
    assert.equal(saved.find(row=>row.id===existing.id)?.status,'inactive');
    assert.equal(saved.find(row=>row.id===existing.id)?.data.roleNotes,'Preserve me');
    assert.equal(saved.filter(row=>row.title==='Kim Example').length,1);
    assert.deepEqual(check(await list(outsider),200).records,[]);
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
