import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Approved same-resource time move rechecks new overlap and records one durable atomic change',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-resource-outage-disposable-only';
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
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const date=new Date(Date.now()+3*86_400_000).toISOString().slice(0,10);
    const campus=check(await post('church_campus','Eastern campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const resource=check(await post('church_resource','Room with clock',{code:'ROOM-OUT',category:'room',location:'Hall',
      campusId:campus.id,campusTimeZone:'America/New_York'}),201);
    const data={resourceId:resource.id,date,setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30'};
    const reserve=(title:string,fields=data)=>post('resource_reservation',title,fields,staff);
    const approval=check(await patch(check(await reserve('Previously approved'),201),'approved'),200);
    const draft={reservationId:approval.id,reservationVersion:approval.version,date,setupStart:'09:30',reason:'avoid-conflict'};
    const call=(step:string,payload:Record<string,unknown>,user=owner)=>app.inject({method:'POST',url:base+'/resource-reschedule/'+step,headers:headers(user),payload});
    const get=(id:string,user=owner)=>app.inject({method:'GET',url:base+'/resource-reschedule/receipt/'+id,headers:headers(user)});
    check(await call('review',draft,staff),404);
    check(await call('review',draft,outsider),404);
    check(await call('review',{...draft,date:'2099-02-30'}),409);
    check(await call('review',{...draft,reservationVersion:1}),409);
    const reviewed=check(await call('review',draft),200).review;
    assert.equal(reviewed.old.resetEnd,'10:30');
    assert.equal(reviewed.proposed.useStart,'09:45');
    assert.equal(reviewed.proposed.resetEnd,'11:00');
    check(await get(approval.id),404);
    const confirm={...draft,digest:reviewed.digest,confirmed:true};
    check(await call('confirm',{...confirm,digest:'0'.repeat(64)}),409);
    const other=check(await reserve('Held during new reset',{...data,setupStart:'10:45',useStart:'11:00',useEnd:'11:15',resetEnd:'11:30'}),201);
    const blocker=check(await patch(other,'approved'),200);
    assert.match((await call('confirm',confirm)).body,/overlaps setup, use or reset/);
    check(await get(approval.id),404);
    assert.equal(check(await list(),200).records.find((r:{id:string})=>r.id===approval.id).status,'approved');
    check(await patch(blocker,'cancelled'),200);
    const outage=check(await post('church_resource_outage','Temporary resource outage',
      {resourceId:resource.id,startDate:date,startTime:'10:45',endDate:date,endTime:'11:30',reason:'maintenance'}),201);
    assert.match((await call('confirm',confirm)).body,/out of service/);
    check(await patch(outage,'released'),200);
    const pair=await Promise.all([call('confirm',confirm),call('confirm',confirm)]);
    const saved=check(pair[0],200).receipt;
    assert.deepEqual(check(pair[1],200).receipt,saved);
    const result=await get(approval.id);
    assert.equal(result.headers['cache-control'],'no-store');
    assert.deepEqual(check(result,200).receipt,saved);
    check(await call('confirm',{...confirm,setupStart:'11:30'}),409);
    check(await get(approval.id,staff),404);
    check(await get(approval.id,outsider),404);
    const records=check(await list(),200).records as Array<{id:string;status:string;kind:string;data:Record<string,unknown>}>;
    const original=records.find(r=>r.id===approval.id),winner=records.find(r=>r.id===saved.replacementId);
    assert.equal(original?.status,'cancelled');
    assert.deepEqual(original?.data,approval.data);
    assert.equal(winner?.status,'approved');
    assert.equal(winner?.data.resourceId,resource.id);
    assert.equal(winner?.data.setupStart,'09:30');
    assert.equal(winner?.data.resetEnd,'11:00');
    assert.equal(records.filter(r=>r.kind==='resource_reservation'&&r.status==='approved'&&r.data.resourceId===resource.id).length,1);
    assert.equal(records.some(r=>r.id===saved.id),false);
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
