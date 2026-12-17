import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Reviewed outage replacement admits one concurrent swap and retains the original approval',async()=>{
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
    const alt=(code:string,campusId=campus.id,category='room')=>post('church_resource',code,{
      code,category,location:'Hall',campusId,campusTimeZone:'America/New_York',
    });
    const free=check(await alt('ALT-FREE'),201),occupied=check(await alt('ALT-HELD'),201);
    const unavailable=check(await alt('ALT-OUTAGE'),201);
    check(await alt('ALT-EQUIP',campus.id,'equipment'),201);
    const west=check(await post('church_campus','Second campus',{code:'SECOND',timeZone:'America/New_York'}),201);
    check(await alt('ALT-OTHER',west.id),201);
    const legacy=check(await post('church_resource','Legacy room',{code:'LEGACY',category:'room',location:'Hall'}),201);
    const data={resourceId:resource.id,date,setupStart:'09:00',useStart:'09:15',useEnd:'10:00',resetEnd:'10:30'};
    const reserve=(title:string,fields=data)=>post('resource_reservation',title,fields,staff);
    const earlier=check(await reserve('Previously approved'),201);
    const approval=check(await patch(earlier,'approved'),200);
    const hold=check(await reserve('Occupied only during reset',{...data,resourceId:occupied.id,setupStart:'10:15',useStart:'10:30',useEnd:'11:00',resetEnd:'11:30'}),201);
    check(await patch(hold,'approved'),200);
    const pending=check(await reserve('Was pending'),201);
    const period={resourceId:resource.id,startDate:date,startTime:'10:15',endDate:date,endTime:'12:00',reason:'maintenance'};
    const outage=(fields:Record<string,unknown>=period,user=owner)=>post('church_resource_outage','Temporary resource outage',fields,user);
    check(await outage(period,staff),403);
    check(await outage(period,outsider),404);
    check(await outage({...period,resourceId:legacy.id}),409);
    check(await outage({...period,startDate:'2020-01-01',endDate:'2020-01-01'}),409);
    check(await outage({...period,startEpoch:'1796000000000'}),409);
    const closed=check(await outage(),201);
    assert.equal(closed.data.conflictsAtCreate,'1');
    check(await outage({...period,resourceId:unavailable.id}),201);
    const command={reservationId:approval.id,reservationVersion:approval.version,outageId:closed.id,outageVersion:closed.version,candidateId:free.id};
    const call=(step:string,payload:Record<string,unknown>,user=owner)=>app.inject({method:'POST',url:base+'/resource-replacement/'+step,headers:headers(user),payload});
    const get=(id:string,user=owner)=>app.inject({method:'GET',url:base+'/resource-replacement/receipt/'+id,headers:headers(user)});
    check(await call('review',command,staff),404);
    check(await call('review',command,outsider),404);
    check(await call('review',{...command,reservationVersion:1}),409);
    check(await call('review',{...command,candidateId:occupied.id}),409);
    check(await call('review',{...command,candidateId:unavailable.id}),409);
    const review=check(await call('review',command),200).review;
    assert.equal(review.source.id,resource.id);
    assert.equal(review.replacement.id,free.id);
    assert.equal(review.window.resetEnd,'10:30');
    const selected={...command,confirmed:true,reviewDigest:review.digest};
    check(await call('confirm',{...selected,confirmed:false}),400);
    check(await call('confirm',{...selected,reviewDigest:'0'.repeat(64)}),409);
    const competing=check(await reserve('New candidate conflict',{...data,resourceId:free.id}),201);
    const held=check(await patch(competing,'approved'),200);
    check(await call('confirm',selected),409);
    assert.equal(check(await list(),200).records.find((r:{id:string})=>r.id===approval.id).status,'approved');
    check(await get(approval.id),404);
    check(await patch(held,'cancelled'),200);
    check(await patch(closed,'released'),200);
    check(await call('confirm',selected),409);
    const recent=check(await outage(),201);
    const fresh={...command,outageId:recent.id,outageVersion:recent.version};
    const final=check(await call('review',fresh),200).review;
    const move={...fresh,confirmed:true,reviewDigest:final.digest};
    const pair=await Promise.all([call('confirm',move),call('confirm',move)]);
    assert.deepEqual(pair.map(r=>r.statusCode).sort(),[200,409]);
    const receipt=pair.find(r=>r.statusCode===200)!.json().receipt;
    const result=await get(approval.id);
    assert.equal(result.headers['cache-control'],'no-store');
    assert.deepEqual(check(result,200).receipt,receipt);
    check(await get(approval.id,staff),404);
    check(await get(approval.id,outsider),404);
    assert.equal(receipt.originalApprovedVersion,approval.version);
    assert.equal(receipt.originalApprovedAt,approval.updatedAt);
    assert.equal(receipt.originalReleasedVersion,approval.version+1);
    assert.equal(receipt.outageId,recent.id);
    assert.equal(receipt.reviewDigest,final.digest);
    assert.notEqual(receipt.reviewDigest,review.digest);
    const records=check(await list(),200).records as Array<{id:string;status:string;kind:string;data:Record<string,unknown>}>;
    const original=records.find(r=>r.id===approval.id),replacement=records.find(r=>r.id===receipt.replacementId);
    assert.equal(original?.status,'cancelled');
    assert.deepEqual(original?.data,approval.data);
    assert.equal(replacement?.status,'approved');
    assert.deepEqual(replacement?.data,{...approval.data,resourceId:free.id});
    assert.equal(records.filter(r=>r.kind==='resource_reservation'&&r.status==='approved'&&r.data.resourceId===free.id).length,1);
    assert.equal(records.some(r=>r.id===receipt.id),false);
    const directPatch=await patch({id:receipt.id,version:1},'cancelled');
    assert.ok([404,409].includes(directPatch.statusCode),directPatch.body);
    assert.deepEqual(check(await get(approval.id),200).receipt,receipt);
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
