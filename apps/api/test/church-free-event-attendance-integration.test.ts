import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Manager observes an exact confirmed linked adult seat without affecting capacity or immutable registration history',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-free-event-attendance-disposable-only';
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
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    let attendance201Sent=false;
    app.addHook('onSend',async(request,reply)=>{
      if(request.method==='POST'&&request.url.startsWith(base+'/free-event-attendance/')&&reply.statusCode===201)
        attendance201Sent=true;
    });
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
    const self=base+'/free-events',arrival=base+'/free-event-attendance';
    const api=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:path,headers:headers(user),...(payload?{payload}:{})});
    const date=new Date(Date.now()-2*86_400_000).toISOString().slice(0,10);
    const draft=check(await post('church_free_event','Synthetic adult event',{date,time:'09:00',location:'Hall',capacity:'1'}),201);
    const open=check(await patch(draft,'open'),200);
    const cmd=()=>({eventId:draft.id,eventVersion:open.version,requestId:randomUUID(),action:'register'});
    assert.equal(check(await api(a,self+'/request',cmd()),200).status,'confirmed');
    assert.equal(check(await api(b,self+'/request',cmd()),200).status,'waitlisted');
    const rosterA=check(await post('volunteer','Synthetic linked adult A',{team:'Fixture',roleNotes:''}),201);
    const rosterB=check(await post('volunteer','Synthetic linked adult B',{team:'Fixture',roleNotes:''}),201);
    const attend=arrival+'/'+draft.id;
    check(await api(a,attend),403);
    check(await api(outsider,attend),403);
    assert.equal(check(await api(owner,attend),200).candidates.length,0);
    const link=(account:Actor,volunteerId:string)=>api(owner,base+'/volunteer-self/link',{action:'link',userId:account.id,volunteerId});
    check(await link(a,rosterA.id),200);
    check(await link(b,rosterB.id),200);
    const before=check(await api(owner,self+'/'+draft.id+'/coordinator'),200).registrations;
    const available=check(await api(owner,attend),200);
    assert.equal(available.confirmedCount,1);
    assert.equal(available.candidates.length,1);
    assert.equal(available.candidates[0].rosterId,rosterA.id);
    const key=available.candidates[0];
    const source={registrationId:key.registrationId,registrationVersion:key.registrationVersion,eventVersion:open.version,
      outcome:'no-show',rosterId:rosterA.id,adultVerified:true,observedVerified:true,requestId:randomUUID()};
    check(await api(owner,attend,source),409);
    const closed=check(await patch(open,'closed'),200);
    const input={...source,eventVersion:closed.version};
    check(await api(owner,attend,source),409);
    check(await api(owner,attend,{...input,adultVerified:false}),400);
    check(await api(owner,attend,{...input,rosterId:rosterB.id}),409);
    const standby=before.find((row:{status:string})=>row.status==='waitlisted');
    check(await api(owner,attend,{...input,registrationId:standby.id,rosterId:rosterB.id}),404);
    const competing=[input,{...input,outcome:'attended',requestId:randomUUID()}];
    const originalTransaction=db.transaction;
    type Transaction=Parameters<Parameters<typeof originalTransaction>[0]>[0];
    let notifyHeld!:()=>void,release!:()=>void;
    const held=new Promise<void>(resolve=>{notifyHeld=resolve;});
    const proceed=new Promise<void>(resolve=>{release=resolve;});
    let gateClaimed=false, settled=0;
    db.transaction=function<T>(this:typeof db,work:(tx:Transaction)=>Promise<T>,
      options?:Parameters<typeof originalTransaction>[1]):Promise<T>{
      return originalTransaction.call(this,async tx=>{
        const value=await work(tx); // the rejected competitor never takes the gate
        if(!gateClaimed){
          gateClaimed=true;notifyHeld();
          await proceed; // real Drizzle wrapper has not issued COMMIT
        }
        return value;
      },options) as Promise<T>;
    };
    const requests=competing.map(async command=>{
      const response=await api(owner,attend,command);
      if(response.statusCode===201){
        settled++;
        const receipt=response.json().receipt;
        const [committed]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,receipt.id)).limit(1);
        assert.ok(committed,'HTTP 201 cannot precede durable attendance evidence.');
        assert.equal(committed.data.requestId,command.requestId);
        assert.equal(committed.data.eventVersion,command.eventVersion);
        assert.equal(committed.data.registrationId,command.registrationId);
        assert.equal(committed.data.outcome,command.outcome);
      }
      return response;
    });
    const completion=Promise.allSettled(requests);
    let limit:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([held,new Promise<never>((_,reject)=>{
        limit=setTimeout(()=>reject(new Error('Attendance transaction did not reach the held-commit seam.')),5000);
      })]);
      assert.equal(attendance201Sent,false,'Fastify sent HTTP 201 while the real attendance COMMIT was held.');
      assert.equal(settled,0,'HTTP 201 resolved while the real attendance COMMIT was held.');
    }finally{
      clearTimeout(limit);release();
      await completion;
      db.transaction=originalTransaction;
    }
    const results=await Promise.all(requests);
    assert.deepEqual(results.map(r=>r.statusCode).sort(),[201,409]);
    const acceptedIndex=results.findIndex(r=>r.statusCode===201);
    const saved=results[acceptedIndex].json().receipt;
    assert.deepEqual(check(await api(owner,attend,competing[acceptedIndex]),200).receipt,saved);
    check(await api(owner,attend,{...input,requestId:randomUUID()}),409);
    assert.equal(check(await api(owner,attend),200).receipts.length,1);
    assert.deepEqual(check(await api(owner,self+'/'+draft.id+'/coordinator'),200).registrations,before);
    assert.equal(check(await api(a,self),200).events[0].registrationStatus,'confirmed');
    assert.equal(check(await api(b,self),200).events[0].registrationStatus,'waitlisted');
    const retained=check(await list(),200).records as Array<{kind:string}>;
    assert.equal(retained.some(row=>row.kind==='church_free_event_attendance'),false);
    const removalQueue=check(await api(owner,self+'/'+draft.id+'/coordinator'),200);
    const removable=removalQueue.registrations.find((r:{id:string})=>r.id===key.registrationId);
    check(await api(owner,self+'/'+draft.id+'/coordinator/remove',{registrationId:removable.id,eventVersion:removalQueue.eventVersion,
      registrationVersion:removable.version,expectedStatus:removable.status,confirmed:true}),200);
    assert.deepEqual(check(await api(owner,attend),200).receipts,[saved]);
    assert.equal(check(await api(owner,attend),200).confirmedCount,0);
    assert.equal(check(await api(b,self),200).events[0].registrationStatus,'waitlisted');
    const future=check(await post('church_free_event','Future event',{date:'2099-12-05',time:'09:00',location:'Hall',capacity:'1'}),201);
    const futureOpen=check(await patch(future,'open'),200);
    check(await api(c,self+'/request',{eventId:future.id,eventVersion:futureOpen.version,requestId:randomUUID(),action:'register'}),200);
    const futureClosed=check(await patch(futureOpen,'closed'),200);
    check(await api(owner,arrival+'/'+future.id,{...input,eventVersion:futureClosed.version,requestId:randomUUID()}),409);
    // A single reviewed batch records two independent, explicitly observed
    // adult outcomes in the existing immutable receipt ledger. No inferred
    // family attendance, registration changes, shared feed or partial write.
    const batchDraft=check(await post('church_free_event','Synthetic batch adult event',{date,time:'11:00',location:'Hall',capacity:'2'}),201);
    const batchOpen=check(await patch(batchDraft,'open'),200);
    check(await api(a,self+'/request',{eventId:batchDraft.id,eventVersion:batchOpen.version,requestId:randomUUID(),action:'register'}),200);
    check(await api(b,self+'/request',{eventId:batchDraft.id,eventVersion:batchOpen.version,requestId:randomUUID(),action:'register'}),200);
    const batchClosed=check(await patch(batchOpen,'closed'),200),batchEvent=arrival+'/'+batchDraft.id;
    const priorSeats=check(await api(owner,self+'/'+batchDraft.id+'/coordinator'),200).registrations;
    const candidates=check(await api(owner,batchEvent),200).candidates;
    assert.equal(candidates.length,2);
    const batch={eventVersion:batchClosed.version,batchId:randomUUID(),observations:candidates.map((row:any,index:number)=>({
      registrationId:row.registrationId,registrationVersion:row.registrationVersion,rosterId:row.rosterId,outcome:index===0?'attended':'no-show',
      adultVerified:true,observedVerified:true,requestId:randomUUID()}))};
    check(await api(a,batchEvent+'/batch',batch),403);
    check(await api(outsider,batchEvent+'/batch',batch),403);
    check(await api(owner,batchEvent+'/batch',{...batch,observations:[batch.observations[0],{...batch.observations[1],registrationVersion:999}]}),409);
    assert.equal(check(await api(owner,batchEvent),200).receipts.length,0);
    check(await api(owner,batchEvent+'/batch',{...batch,observations:[batch.observations[0],{...batch.observations[0],requestId:randomUUID()}]}),400);
    const batchRace=await Promise.all([api(owner,batchEvent+'/batch',batch),api(owner,batchEvent+'/batch',batch)]);
    assert.deepEqual(batchRace.map(r=>r.statusCode).sort(),[200,201]);
    const batchSaved=batchRace[0].json();
    assert.deepEqual(batchRace[1].json(),batchSaved);
    assert.equal(batchSaved.batchId,batch.batchId);assert.deepEqual(batchSaved.receipts.map((row:any)=>row.outcome),['attended','no-show']);
    check(await api(owner,batchEvent+'/batch',{...batch,observations:[batch.observations[0],{...batch.observations[1],outcome:'attended'}]}),409);
    check(await api(owner,batchEvent,{...batch.observations[0],eventVersion:batch.eventVersion}),409);
    assert.equal(check(await api(owner,batchEvent),200).receipts.length,2);
    assert.deepEqual(check(await api(owner,self+'/'+batchDraft.id+'/coordinator'),200).registrations,priorSeats);
    const closeout=check(await api(owner,batchEvent+'/closeout'),200);
    assert.equal(closeout.basis.counts.attended,1);assert.equal(closeout.basis.counts.noShow,1);assert.equal(closeout.basis.counts.unobserved,0);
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
