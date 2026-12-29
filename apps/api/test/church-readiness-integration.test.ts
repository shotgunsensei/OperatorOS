import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Church readiness keeps manager exceptions and after-action evidence locked under the service transaction',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-readiness-disposable-only';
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
    const serviceData={date:'2027-12-05',time:'09:00',location:'Main',handoff:''};
    const service=check(await post('service','Sunday',serviceData),201);
    const evidence={serviceId:service.id,owner:'AV',due:'2027-12-04',detail:'Power test incomplete',decision:''};
    check(await post('service_blocker','Power',evidence,outsider),404);
    const blocker=check(await post('service_blocker','Power',evidence,staff),201);
    check(await patch(service,'completed'),409);
    const decision={...evidence,decision:'Use verified backup outlet'};
    check(await patch(blocker,'exception',staff,decision),403);
    check(await patch(blocker,'exception',outsider,decision),404);
    check(await patch(blocker,'exception',owner,{...decision,detail:'Overwritten'}),409);
    const signed=check(await patch(blocker,'exception',owner,decision),200);
    check(await patch(signed,'exception',owner,{...decision,decision:'Overwrite'}),409);
    const packet={serviceId:service.id,summary:'Held on verified backup power',followUp:'Replace outlet'};
    check(await post('service_after_action','Review',packet,owner),409);
    check(await patch(service,'completed'),200);
    check(await post('service_blocker','Late edit',evidence,staff),409);
    check(await post('service_after_action','Review',packet,staff),403);
    const saved=check(await post('service_after_action','Review',packet),201);
    check(await patch(saved,'recorded',owner,{...packet,summary:'Overwrite'}),409);
    assert.deepEqual(check(await list(staff),200).records.find((row:{id:string})=>row.id===saved.id).data,packet);
    assert.equal(check(await list(outsider),200).records.some((row:{id:string})=>row.id===saved.id),false);
    const planned=check(await post('service','Batch Sunday',serviceData),201);
    const path=base+'/readiness-batch/'+planned.id;
    const batch=(user:Actor,body?:unknown,suffix='')=>app.inject({method:body?'POST':'GET',url:path+suffix,headers:headers(user),...(body?{payload:body as object}:{})});
    check(await batch(staff),404);
    const basis=check(await batch(owner),200);
    const lines=[{title:'Check power',owner:'AV',due:'2027-12-04',detail:'Verify available outlets'},
      {title:'Set chairs',owner:'Hosts',due:'2027-12-05',detail:'Prepare seating'}];
    const cmd={requestId:randomUUID(),serviceVersion:basis.serviceVersion,sheetSha256:basis.sheetSha256,confirmed:true,lines};
    check(await batch(owner,{...cmd,lines:[lines[0],{...lines[1],due:'2027-12-06'}]}),409);
    check(await post('service_blocker','New intervening item',{...evidence,serviceId:planned.id}),201);
    check(await batch(owner,cmd),409);
    const fresh=check(await batch(owner),200),current={...cmd,sheetSha256:fresh.sheetSha256};
    check(await batch(owner,{...current,lines:[lines[0],lines[0]]}),409);
    const savedBatch=check(await batch(owner,current),201);
    assert.deepEqual(check(await batch(owner,current),200),savedBatch);
    assert.deepEqual(check(await batch(owner,undefined,'/receipts/'+current.requestId),200),savedBatch);
    check(await batch(owner,{...current,lines:[lines[0],{...lines[1],title:'Changed'}]}),409);
    const native=check(await list(owner),200).records.filter((r:any)=>r.kind==='service_blocker'&&r.data.serviceId===planned.id);
    assert.equal(native.length,3);for(const l of savedBatch.lines){assert.ok(native.some((r:any)=>r.id===l.id&&r.status==='open'&&!r.data.decision));}
    check(await patch(planned,'completed'),409);
    const other=check(await post('service','Other Sunday',serviceData),201);
    const results=await Promise.all([patch(other,'completed'),post('service_blocker','Late race',{...evidence,serviceId:other.id},staff)]);
    assert.ok((results[0].statusCode===200&&results[1].statusCode===409)||
      (results[0].statusCode===409&&results[1].statusCode===201),results.map(r=>r.body).join('\n'));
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
