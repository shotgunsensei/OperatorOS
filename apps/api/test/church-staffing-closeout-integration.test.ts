import assert from 'node:assert/strict';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Concluded staff closeout freezes exact arrival evidence without inventing no-shows or rewriting coverage',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-adult-attendance-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),outsider=await actor(),manager=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([{tenantId:tenant,userId:staff.id,role:'member'},
      {tenantId:tenant,userId:manager.id,role:'admin'}]);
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
    const date='2027-12-05';
    const service=check(await post('service','Sunday closeout',{date,time:'09:00',location:'Fixture Hall',handoff:'Private operations detail'}),201);
    const claim=async(role:string,name:string,confirmed=true)=>{
      const person=check(await post('volunteer',name,{team:'AV',roleNotes:'No roster detail in closeout'}),201);
      const slot=check(await post('coverage',role,{serviceId:service.id,assignment:'',handoff:'Private assignment note',volunteerId:''}),201);
      const assigned=check(await patch(slot,'assigned',owner,{assignment:name,volunteerId:person.id}),200);
      return {person,slot:confirmed?check(await patch(assigned,'confirmed'),200):assigned};
    };
    const first=await claim('Sound desk','Synthetic named operator');
    const missing=await claim('Stage manager','Synthetic missing volunteer');
    const notConfirmed=await claim('Lighting','Synthetic offered worker',false);
    const stale=await claim('Projection','Synthetic prior worker');
    const empty=check(await post('coverage','Open setup',{serviceId:service.id,assignment:'',handoff:'',volunteerId:''}),201);
    const arrival=({slot,person}:typeof first)=>post('volunteer_attendance',slot.title,{serviceId:service.id,serviceDate:date,
      serviceVersion:String(service.version),coverageId:slot.id,coverageVersion:String(slot.version),volunteerId:person.id});
    const observed=check(await arrival(first),201);
    const earlier=check(await arrival(stale),201);
    // A real arrival cannot be undone by routine release. An observed inability
    // permits the coordinator's reviewed replacement without rewriting the prior receipt.
    assert.match(check(await patch(stale.slot,'open',owner,{assignment:'',volunteerId:''}),409).error,/verified arrival/i);
    const replacement=check(await post('volunteer','Synthetic emergency backup',{team:'AV',roleNotes:''}),201);
    const inability=check(await post('church_no_show_case','Private staffed no-show review',{
      serviceId:service.id,serviceVersion:String(service.version),coverageId:stale.slot.id,coverageVersion:String(stale.slot.version),
      absentVolunteerId:stale.person.id,reason:'unable-to-serve',backupVolunteerId:'',
    }),201);
    const reviewedBackup=check(await patch(inability,'reported',owner,{backupVolunteerId:replacement.id}),200);
    assert.equal(check(await patch(reviewedBackup,'backup-assigned'),200).status,'backup-assigned');
    const replacementRecords=check(await list(),200).records as typeof earlier[];
    const replaced= replacementRecords.find(row=>row.id===stale.slot.id);
    assert.equal(replaced?.status,'assigned');
    assert.equal(replaced?.data.volunteerId,replacement.id);
    assert.equal(replaced?.version,stale.slot.version+1);
    assert.deepEqual(replacementRecords.find(row=>row.id===earlier.id),earlier);
    assert.ok(!replacementRecords.some(row=>row.kind==='volunteer_attendance'&&row.data.volunteerId===replacement.id));
    const route=base+'/staffing-closeout/'+service.id;
    const read=(record=service,user=owner)=>app.inject({method:'GET',url:route+'?serviceVersion='+record.version,headers:headers(user)});
    check(await read(),409);
    const completed=check(await patch(service,'completed'),200);
    const reviewed=await read(completed);
    assert.equal(reviewed.headers['cache-control'],'private, no-store');
    const prepared=check(reviewed,200).review;
    const byRole=Object.fromEntries(prepared.summary.rows.map((row:{roleId:string;state:string})=>[row.roleId,row.state]));
    assert.deepEqual(byRole,{[first.slot.id]:'matched-arrival',[missing.slot.id]:'no-arrival-record',[notConfirmed.slot.id]:'not-confirmed',
      [stale.slot.id]:'unmatched-arrival',[empty.id]:'open'});
    assert.equal(prepared.summary.rows.find((row:{roleId:string})=>row.roleId===first.slot.id).arrivalId,observed.id);
    assert.equal(prepared.summary.rows.find((row:{roleId:string})=>row.roleId===stale.slot.id).arrivalId,null);
    assert.doesNotMatch(reviewed.body,/Synthetic named operator|Private operations detail|Private assignment note|No roster detail/);
    assert.ok(!reviewed.body.includes(first.person.id));
    check(await read(completed,staff),404);
    check(await read(completed,outsider),404);
    check(await read({...completed,version:completed.version+1}),409);
    const commit=(digest=prepared.digest,confirmed=true)=>app.inject({method:'POST',url:route+'/seal',headers:headers(owner),
      payload:{serviceVersion:completed.version,digest,confirmed}});
    const recover=(digest=prepared.digest,user=owner,serviceVersion=completed.version)=>app.inject({
      method:'GET',url:route+'/seal-receipt?serviceVersion='+serviceVersion+'&digest='+digest,headers:headers(user),
    });
    const prior=check(await list(),200).records;
    check(await recover(),404);
    check(await commit('0'.repeat(64)),409);
    check(await commit(prepared.digest,false),400);
    const outcomes=await Promise.all([commit(),commit()]);
    assert.deepEqual(outcomes.map(row=>row.statusCode).sort(),[200,201]);
    const sealed=outcomes.find(row=>row.statusCode===201)!.json().receipt;
    assert.deepEqual(sealed,check(await read(completed),200).receipt);
    assert.notEqual(sealed.digest,prepared.digest);
    const recovered=await recover();
    assert.equal(recovered.headers['cache-control'],'private, no-store');
    assert.deepEqual(check(recovered,200),{receipt:sealed,reviewDigest:prepared.digest,followups:[]});
    check(await recover('0'.repeat(64)),404);
    check(await recover(prepared.digest,owner,completed.version+1),404);
    assert.deepEqual(check(await read(completed,manager),200).receipt,sealed);
    check(await recover(prepared.digest,manager),404);
    check(await recover(prepared.digest,staff),404);
    check(await recover(prepared.digest,outsider),404);
    assert.deepEqual(sealed.summary,prepared.summary);
    assert.deepEqual(check(await list(),200).records,prior);
    assert.ok(prior.some((row:{id:string})=>row.id===earlier.id));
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
