import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact manager role proof covers the whole service, expires or revokes without rewriting earlier receipts',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-role-qualification-disposable-only';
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
    const code='AUDIO-DESK';
    const service=check(await post('service','Sunday overnight',{date:'2027-12-05',time:'23:30',durationMinutes:'90',location:'Hall',handoff:''}),201);
    const volunteer=check(await post('volunteer','Verified adult operator',{team:'Audio',roleNotes:''}),201);
    const foreign=check(await post('volunteer','Other tenant roster',{team:'Audio',roleNotes:''},outsider),201);
    const roleData={serviceId:service.id,assignment:'',handoff:'',volunteerId:'',qualificationCode:code};
    const role=(title:string,user=owner)=>post('coverage',title,roleData,user);
    check(await role('No unauthorized gate change',staff),403);
    const slot=check(await role('Sound desk'),201);
    const ordinary=check(await post('coverage','Casual role',{...roleData,qualificationCode:''}),201);
    check(await patch(ordinary,'open',staff,{qualificationCode:code}),403);
    const assign=(record:{id:string;version:number})=>patch(record,'assigned',staff,{volunteerId:volunteer.id,assignment:volunteer.title});
    check(await assign(slot),409);
    const proof={volunteerId:volunteer.id,code,from:'2027-12-01',through:'2027-12-04',proofRef:'QF-ABC123',adultAttestation:'verified'};
    const grant=(data=proof,user=owner)=>post('volunteer_qualification','Verified operational role qualification',data,user);
    check(await grant(proof,staff),403);
    check(await grant({...proof,volunteerId:foreign.id}),404);
    check(await grant(proof),201);
    check(await assign(slot),409);
    check(await grant({...proof,through:'2027-12-05',proofRef:'QF-DEC005'}),201);
    check(await assign(slot),409);
    const valid={...proof,through:'2027-12-06',proofRef:'QF-DEC006'};
    const completed=check(await grant(valid),201);
    check(await grant(valid),409);
    const assigned=check(await assign(slot),200);
    check(await patch(assigned,'assigned',staff,{qualificationCode:''}),409);
    const confirmed=check(await patch(assigned,'confirmed',staff),200);
    const before=check(await list(),200).records as Array<{id:string;kind:string;status:string;data:Record<string,unknown>}>;
    const receipts=before.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===slot.id);
    assert.ok(receipts.length>0);
    check(await patch(service,'planned',owner,{date:'2027-12-07'}),409);
    check(await patch(completed,'revoked'),200);
    check(await grant(valid),409);
    const another=check(await role('Second sound desk'),201);
    check(await assign(another),409);
    const arrival={serviceId:service.id,serviceDate:'2027-12-05',serviceVersion:String(service.version),coverageId:slot.id,
      coverageVersion:String(confirmed.version),volunteerId:volunteer.id};
    check(await post('volunteer_attendance','Sound desk',arrival,owner),409);
    const after=check(await list(),200).records as typeof before;
    assert.equal(after.find(row=>row.id===slot.id)?.status,'confirmed');
    assert.deepEqual(after.filter(row=>row.kind==='coverage_receipt'&&row.data.coverageId===slot.id),receipts);
    const staffRows=check(await list(staff),200).records as typeof before;
    assert.equal(staffRows.some(row=>row.kind==='volunteer_qualification'),false);
    check(await assign(ordinary),200);
    const newProof={...valid,proofRef:'QF-NEW006'};
    check(await grant(newProof),201);
    check(await post('volunteer_attendance','Sound desk',arrival,owner),201);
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
