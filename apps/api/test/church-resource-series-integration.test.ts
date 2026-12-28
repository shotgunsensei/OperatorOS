import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Recurring campus resource requests review each occurrence and preserve individual approval and durable receipt',async()=>{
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
    const date=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
    const campus=check(await post('church_campus','Eastern campus',{code:'EAST',timeZone:'America/New_York'}),201);
    const resource=check(await post('church_resource','Room with clock',{code:'SERIES-ROOM',category:'room',location:'Hall',campusId:campus.id,campusTimeZone:'America/New_York'}),201);
    const data=(n:number)=>({resourceId:resource.id,date:date(n),setupStart:'21:00',useStart:'21:15',useEndDate:date(n+1),useEnd:'00:30',resetDate:date(n+1),resetEnd:'01:00'});
    const reserve=(title:string,n:number)=>post('resource_reservation',title,data(n),staff);
    const source=check(await patch(check(await reserve('Original rehearsal',3),201),'approved'),200);
    const blocked=check(await patch(check(await reserve('Conflicting approved hold',17),201),'approved'),200);
    const pending=check(await reserve('Competing pending request',24),201);
    const draft={sourceId:source.id,sourceVersion:source.version,firstDate:date(10),intervalWeeks:1,count:4};
    const path=base+'/resource-series';const call=(step:string,payload:Record<string,unknown>,user=owner)=>app.inject({method:'POST',url:path+'/'+step,headers:headers(user),payload});
    const get=(suffix:string,user=owner)=>app.inject({method:'GET',url:path+'/'+suffix,headers:headers(user)});
    check(await call('review',draft,staff),404);check(await call('review',draft,outsider),404);
    const reviewed=check(await call('review',draft),200).review;
    assert.deepEqual(reviewed.occurrences.map((o:any)=>[o.date,!!o.reason]),[[date(10),false],[date(17),true],[date(24),true],[date(31),false]]);
    assert.equal(reviewed.occurrences[0].window.resetDate,date(11));assert.equal(reviewed.occurrences[2].overlappingPending,pending.id);
    const requestId=randomUUID(),chosen=[date(10),date(31)],confirm={...draft,requestId,digest:reviewed.digest,dates:chosen,confirmed:true};
    check(await call('confirm',{...confirm,dates:[date(17)]}),409);
    const newBlock=check(await reserve('New pending collision',31),201);
    check(await call('confirm',confirm),409);check(await get('receipt/'+requestId),404);
    check(await patch(newBlock,'cancelled'),200);
    assert.equal(check(await call('review',draft),200).review.digest,reviewed.digest);
    const results=await Promise.all([call('confirm',confirm),call('confirm',confirm)]);assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,201]);
    const receipt=results[0].json().receipt;assert.deepEqual(receipt,results[1].json().receipt);assert.equal(receipt.entries.length,2);assert(receipt.entries.every((e:any)=>e.currentStatus==='requested'));
    check(await call('confirm',{...confirm,dates:[date(10)]}),409);check(await get('receipt/'+requestId,outsider),404);check(await get('source/'+source.id,staff),404);
    const first=receipt.entries[0];const approved=check(await patch({id:first.id,version:1},'approved'),200);assert.equal(approved.status,'approved');
    const history=check(await get('source/'+source.id),200);assert.equal(history.receipts.length,1);assert.equal(history.receipts[0].entries[0].currentStatus,'approved');assert.equal(history.receipts[0].entries[1].currentStatus,'requested');
    const generic=check(await list(),200).records;assert(generic.some((r:any)=>r.id===source.id&&r.status==='approved'));assert(generic.some((r:any)=>r.id===blocked.id&&r.status==='approved'));assert(!generic.some((r:any)=>r.id===receipt.id));assert.equal(generic.filter((r:any)=>r.kind==='resource_reservation'&&r.data.date===date(10)).length,1);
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
