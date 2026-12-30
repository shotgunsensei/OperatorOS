import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Internal Church communication review rejects stale same-count consent and never queues a send',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-communication-disposable-only';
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
    const patch=(record:{id:string;version:number},status:string,user=owner,data?:Record<string,unknown>,title?:string)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version,...(data?{data}:{}),...(title?{title}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const volunteer=(name:string,team='AV',user=owner)=>post('volunteer',name,{team,roleNotes:''},user);
    const a=check(await volunteer('Synthetic A'),201),b=check(await volunteer('Synthetic B'),201);
    const otherTeam=check(await volunteer('Synthetic C','Welcome'),201);
    const foreign=check(await volunteer('Other tenant','AV',outsider),201);
    const data=(volunteerId:string,channel='email')=>({volunteerId,channel,attestation:'explicit'});
    const opt=(values:Record<string,unknown>,user=owner)=>post('volunteer_consent','Explicit opt-in',values,user);
    check(await opt(data(a.id),staff),403);
    check(await opt(data(foreign.id)),404);
    const initial=check(await opt(data(a.id)),201);
    check(await opt(data(a.id)),409);
    check(await opt(data(a.id,'sms')),201);
    check(await opt(data(otherTeam.id)),201);
    check(await opt(data(foreign.id),outsider),201);
    const digest=(ids:string[])=>createHash('sha256').update(JSON.stringify([...ids].sort())).digest('hex');
    const draft={team:'AV',channel:'email',message:'Fictional service time',audienceDigest:'',audienceCount:''};
    check(await post('communication_draft','Internal draft',draft,staff),403);
    const doc=check(await post('communication_draft','Internal draft',draft),201);
    check(await patch(doc,'reviewed',staff,{audienceDigest:digest([initial.id]),audienceCount:'1'}),404);
    const staged={audienceDigest:digest([initial.id]),audienceCount:'1'};
    check(await patch(initial,'withdrawn'),200);
    check(await patch(doc,'reviewed',owner,staged),409);
    const second=check(await opt(data(b.id)),201);
    check(await patch(doc,'reviewed',owner,staged),409);
    const current={audienceDigest:digest([second.id]),audienceCount:'1'};
    check(await patch(doc,'reviewed',owner,{...current,message:'Changed copy'}),409);
    check(await patch(doc,'reviewed',owner,current,'Changed title'),409);
    const reviewed=check(await patch(doc,'reviewed',owner,current),200);
    assert.equal(reviewed.status,'reviewed');
    assert.equal(reviewed.data.audienceCount,'1');
    const template=check(await post('communication_draft','Service reminder',{...draft,message:'Service starts at [date and local time].'}),201);
    check(await patch(template,'reviewed',owner,current),409);
    check(await patch(template,'draft',staff,{message:'Unauthorized edit'}),404);
    const edited=check(await patch(template,'draft',owner,{message:'Service starts Sunday at 09:00.'}),200);
    assert.equal(edited.version,template.version+1);assert.equal(edited.data.audienceDigest,'');assert.equal(edited.data.audienceCount,'');
    check(await patch(template,'reviewed',owner,current),409);
    const fresh=check(await patch(edited,'reviewed',owner,current),200);assert.equal(fresh.status,'reviewed');
    const clone=check(await post('communication_draft',reviewed.title,{team:reviewed.data.team,channel:reviewed.data.channel,message:reviewed.data.message,
      audienceDigest:'',audienceCount:''}),201);
    assert.notEqual(clone.id,reviewed.id);assert.equal(clone.status,'draft');assert.equal(clone.data.audienceDigest,'');

    // Native service-derived reminders retain only the exact internal plan identity and version.
    const serviceFields={date:'2027-12-06',time:'10:00',location:'Synthetic North campus',handoff:''};
    const plan=check(await post('service','Synthetic service',serviceFields),201);
    const foreignPlan=check(await post('service','Foreign service',serviceFields,outsider),201);
    const linked={...draft,message:'Service starts 2027-12-06 at 10:00 local time.',serviceId:plan.id,serviceVersion:String(plan.version)};
    check(await post('communication_draft','Stale service', {...linked,serviceVersion:String(plan.version+1)}),409);
    check(await post('communication_draft','Foreign service', {...linked,serviceId:foreignPlan.id}),409);
    const linkedDraft=check(await post('communication_draft','Current reminder',linked),201);
    assert.equal(linkedDraft.data.serviceId,plan.id);
    check(await patch(linkedDraft,'reviewed',owner,{...current,serviceVersion:String(plan.version+1)}),409);
    check(await patch(plan,'cancelled'),200);
    check(await patch(linkedDraft,'reviewed',owner,current),409);
    const cancelled=check(await patch(linkedDraft,'cancelled'),200);
    assert.equal(cancelled.data.serviceId,plan.id);
    assert.equal(cancelled.status,'cancelled');

    check(await patch(reviewed,'reviewed',owner,current),409);
    check(await patch(second,'withdrawn'),200);
    const stored=check(await list(),200).records as Array<{id:string;kind:string;status:string;data:Record<string,unknown>}>;
    assert.deepEqual(stored.find(row=>row.id===reviewed.id)?.data,{...draft,...current});
    assert.equal(stored.some(r=>r.kind==='communication_draft'&&r.status==='sent'),false);
    assert.equal(check(await list(staff),200).records.some((r:{kind:string})=>['communication_draft','volunteer_consent'].includes(r.kind)),false);
    assert.equal(check(await list(outsider),200).records.some((r:{id:string})=>r.id===reviewed.id),false);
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
