import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Free Church event caps seats, protects other members and promotes oldest eligible waitlist account',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-free-events-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),a=await actor(),b=await actor(),c=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([a,b,c].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values([{tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'},
      {tenantId:outsider.currentTenantId,userId:outsider.id,moduleId:module.id,accessLevel:'manager'}]);
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const patch=(record:{id:string;version:number},status:string,user=owner)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/free-events';
    const api=(user:Actor,path='',payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload}:{})});
    const draft=check(await post('church_free_event','Synthetic free event',{date:'2027-12-05',time:'09:00',location:'Hall',capacity:'1'}),201);
    check(await list(a),403);
    assert.deepEqual(check(await api(a),200).events,[]);
    const draftData={date:'2027-12-06',time:'10:00',location:'Revised Hall',capacity:'1'};
    const edit=(user:Actor,version:number=draft.version)=>app.inject({method:'PATCH',url:base+'/'+draft.id,
      headers:headers(user),payload:{title:'Revised free event',data:draftData,expectedVersion:version}});
    check(await edit(a),403);
    check(await edit(outsider),404);
    const revised=check(await edit(owner),200);
    assert.equal(revised.status,'draft');
    assert.equal(revised.version,draft.version+1);
    assert.deepEqual(revised.data,draftData);
    assert.equal(revised.title,'Revised free event');
    check(await patch(draft,'open'),409);
    assert.deepEqual(check(await api(a),200).events,[]);
    check(await app.inject({method:'PATCH',url:base+'/'+draft.id,headers:headers(owner),
      payload:{status:'open',expectedVersion:revised.version,data:{...draftData,location:'Unreviewed Hall'}}}),409);
    check(await app.inject({method:'PATCH',url:base+'/'+draft.id,headers:headers(owner),
      payload:{status:'open',expectedVersion:revised.version,title:'Unreviewed title'}}),409);
    const published=check(await patch(revised,'open'),200);
    assert.equal(check(await api(a),200).events[0].location,'Revised Hall');
    check(await edit(owner,published.version),409);
    const cmd=(action='register')=>({eventId:published.id,eventVersion:published.version,requestId:randomUUID(),action});
    check(await api(outsider,'/request',cmd()),404);
    check(await api(a,'/'+published.id+'/coordinator'),403);
    const own=[a,b];
    const attempts=own.map(()=>cmd());
    const both=await Promise.all(own.map((actor,i)=>api(actor,'/request',attempts[i])));
    const answers=both.map(result=>check(result,200));
    assert.deepEqual(answers.map(answer=>answer.status).sort(),['confirmed','waitlisted']);
    const confirmedIndex=answers.findIndex(answer=>answer.status==='confirmed');
    const waitingIndex=1-confirmedIndex;
    assert.deepEqual(check(await api(own[confirmedIndex],'/request',attempts[confirmedIndex]),200),answers[confirmedIndex]);
    check(await api(own[confirmedIndex],'/request',cmd()),409);
    assert.equal(check(await api(c,'/request',cmd()),200).status,'waitlisted');
    const before=check(await api(owner,'/'+published.id+'/coordinator'),200).registrations;
    assert.equal(before.filter((row:{status:string})=>row.status==='confirmed').length,1);
    assert.equal(before.filter((row:{status:string})=>row.status==='waitlisted').length,2);
    const mine=check(await api(own[waitingIndex]),200).events;
    assert.equal(mine.length,1);
    assert.deepEqual(Object.keys(mine[0]).sort(),['date','id','location','registrationId','registrationStatus','status','time','title','version']);
    assert.equal(mine[0].registrationStatus,'waitlisted');
    assert.equal(JSON.stringify(mine).includes(own[confirmedIndex].id),false);
    const cancel=cmd('cancel');
    assert.equal(check(await api(own[confirmedIndex],'/request',cancel),200).status,'cancelled');
    assert.equal(check(await api(own[waitingIndex]),200).events[0].registrationStatus,'confirmed');
    assert.equal(check(await api(c),200).events[0].registrationStatus,'waitlisted');
    const promoted=check(await api(own[waitingIndex]),200).events[0].registrationId;
    const queuePath='/'+published.id+'/coordinator';
    const old=before.find((r:{id:string})=>r.id===promoted);
    const promotedState=check(await api(owner,queuePath),200);
    const current=promotedState.registrations.find((r:{id:string})=>r.id===promoted);
    const oldCommand={registrationId:promoted,eventVersion:promotedState.eventVersion,registrationVersion:old.version,
      expectedStatus:'waitlisted',confirmed:true};
    const freshCommand={...oldCommand,registrationVersion:current.version,expectedStatus:'confirmed'};
    check(await api(owner,queuePath+'/remove',{registrationId:promoted}),400);
    check(await api(a,queuePath+'/remove',freshCommand),403);
    check(await api(outsider,queuePath+'/remove',freshCommand),404);
    check(await api(owner,queuePath+'/remove',oldCommand),409);
    check(await api(owner,queuePath+'/remove',{...freshCommand,eventVersion:freshCommand.eventVersion-1}),409);
    assert.deepEqual(check(await api(owner,queuePath),200),promotedState);
    assert.equal(check(await api(own[waitingIndex]),200).events[0].registrationStatus,'confirmed');
    assert.equal(check(await api(c),200).events[0].registrationStatus,'waitlisted');
    check(await api(owner,queuePath+'/remove',freshCommand),200);
    check(await api(owner,queuePath+'/remove',freshCommand),404);
    assert.equal(check(await api(c),200).events[0].registrationStatus,'confirmed');
    const closed=check(await patch(published,'closed'),200);
    assert.equal(check(await api(c),200).events[0].status,'closed');
    assert.equal(check(await api(a),200).events.length,0);
    check(await api(a,'/request',{...cmd(),eventVersion:closed.version}),409);
    const repeatPath='/'+closed.id+'/coordinator/repeat-drafts';
    const repeatInput={sourceVersion:closed.version,title:'Reviewed repeat service',dates:['2027-12-13','2027-12-20','2027-12-27'],time:'10:00',location:'Revised Hall',capacity:'5'};
    check(await api(a,repeatPath+'/review',repeatInput),403);
    check(await api(outsider,repeatPath+'/review',repeatInput),404);
    const repeat=check(await api(owner,repeatPath+'/review',repeatInput),200);
    const repeatCmd={...repeatInput,requestId:randomUUID(),digest:repeat.digest,confirmed:true};
    check(await api(owner,repeatPath+'/confirm',{...repeatCmd,digest:'0'.repeat(64)}),409);
    assert.equal(check(await api(c),200).events.length,1);
    const repeats=await Promise.all([api(owner,repeatPath+'/confirm',repeatCmd),api(owner,repeatPath+'/confirm',repeatCmd)]);
    const created=check(repeats[0],200);assert.deepEqual(check(repeats[1],200),created);
    assert.equal(created.drafts.length,3);
    assert.deepEqual(created.drafts.map((d:any)=>[d.status,d.data.date,d.data.capacity]),repeatInput.dates.map(d=>['draft',d,'5']));
    assert.equal(check(await api(a),200).events.length,0);
    assert.equal(check(await api(c),200).events.length,1);
    check(await api(owner,repeatPath+'/review',repeatInput),409);
    const visible=check(await list(),200).records as Array<{kind:string}>;
    assert.equal(visible.some(row=>['church_free_registration','church_free_event_receipt'].includes(row.kind)),false);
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
