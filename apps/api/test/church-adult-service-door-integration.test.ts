import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Staffed adult service door prevents concurrent overfill and retains exact arrival/departure receipts',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-adult-door-disposable-only';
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
    let sentDoor201=false;
    app.addHook('onSend',async(request,reply)=>{
      if(request.method==='POST'&&request.url.startsWith(base+'/adult-service-door/')&&reply.statusCode===201)sentDoor201=true;
    });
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
    const self=base+'/adult-service-door';
    const api=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:path,headers:headers(user),...(payload?{payload}:{})});
    const date=new Date().toISOString().slice(0,10);
    const service=check(await post('service','Synthetic staffed same-day service',{date,time:'09:00',location:'Hall',handoff:'Private service notes'}),201);
    const route=self+'/'+service.id;
    const personA=check(await post('volunteer','Synthetic adult A',{team:'Fixture',roleNotes:'Internal notes'}),201);
    const personB=check(await post('volunteer','Synthetic adult B',{team:'Fixture',roleNotes:'Internal notes'}),201);
    const unverified=check(await post('volunteer','Synthetic unlinked person',{team:'Fixture',roleNotes:''}),201);
    const link=(account:Actor,volunteerId:string)=>api(owner,base+'/volunteer-self/link',{action:'link',userId:account.id,volunteerId});
    check(await link(a,personA.id),200);
    check(await link(b,personB.id),200);
    check(await api(a,route),403);
    check(await api(outsider,route),403);
    const startDoor={action:'open',serviceVersion:service.version,capacity:1,requestId:randomUUID()};
    check(await api(owner,route,{...startDoor,capacity:301}),400);
    // Hold the real Drizzle callback after its writes and before the transaction wrapper can commit.
    const originalTransaction=db.transaction;
    type Transaction=Parameters<Parameters<typeof originalTransaction>[0]>[0];
    let reached!:()=>void,release!:()=>void;
    const held=new Promise<void>(resolve=>{reached=resolve;});
    const wait=new Promise<void>(resolve=>{release=resolve;});
    db.transaction=function<T>(this:typeof db,work:(tx:Transaction)=>Promise<T>,
      options?:Parameters<typeof originalTransaction>[1]):Promise<T>{
      return originalTransaction.call(this,async tx=>{
        const response=await work(tx);
        reached();await wait;
        return response;
      },options) as Promise<T>;
    };
    let settled=false;
    const opening=Promise.resolve(api(owner,route,startDoor)).then(response=>{settled=true;return response;});
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      await Promise.race([held,new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Door transaction did not reach held commit.')),5000);
      })]);
      assert.equal(sentDoor201,false,'HTTP 201 entered Fastify send while real door COMMIT was held.');
      assert.equal(settled,false,'Door response resolved before real COMMIT.');
    }finally{
      clearTimeout(timer);release();
      await Promise.allSettled([opening]);db.transaction=originalTransaction;
    }
    const opened=check(await opening,201).receipt;
    const [durable]=await db.select({id:moduleWorkflowItems.id}).from(moduleWorkflowItems)
      .where(eq(moduleWorkflowItems.id,opened.id)).limit(1);
    assert.equal(durable?.id,opened.id);
    const first=check(await api(owner,route),200);
    assert.equal(first.desk.capacity,1);
    assert.equal(first.linked.length,2);
    assert.equal(JSON.stringify(first).includes('Private service notes'),false);
    assert.equal(JSON.stringify(first).includes('Internal notes'),false);
    const admit=(user:Actor,rosterId:string,deskVersion=first.desk.version)=>({
      action:'admit',deskId:first.desk.id,deskVersion,accountId:user.id,rosterId,adultPresentVerified:true,requestId:randomUUID(),
    });
    check(await api(owner,route,{...admit(a,personA.id),adultPresentVerified:false}),400);
    check(await api(owner,route,admit(c,unverified.id)),404);
    // Membership alone does not make a stale linked account eligible to enter.
    await db.update(users).set({status:'suspended'}).where(eq(users.id,b.id));
    const suspended=check(await api(owner,route),200);
    assert.deepEqual(suspended.linked.map((row:{accountId:string})=>row.accountId),[a.id]);
    check(await api(owner,route,admit(b,personB.id)),404);
    const deniedSnapshot=check(await api(owner,route),200);
    assert.deepEqual(deniedSnapshot.desk,first.desk);
    assert.deepEqual(deniedSnapshot.inside,first.inside);
    assert.deepEqual(deniedSnapshot.receipts,first.receipts);
    await db.update(users).set({status:'active'}).where(eq(users.id,b.id));
    assert.equal(check(await api(owner,route),200).linked.length,2);
    const commands=[admit(a,personA.id),admit(b,personB.id)];
    const race=await Promise.all(commands.map(action=>api(owner,route,action)));
    assert.deepEqual(race.map(row=>row.statusCode).sort(),[201,409]);
    const winner=race.findIndex(row=>row.statusCode===201),arrived=race[winner].json().receipt;
    const pending=winner===0?1:0;
    assert.deepEqual(check(await api(owner,route,commands[winner]),200).receipt,arrived);
    const full=check(await api(owner,route),200);
    assert.equal(full.inside.length,1);
    const newRequest={...commands[pending],deskVersion:full.desk.version,requestId:randomUUID()};
    const capacity=check(await api(owner,route,newRequest),409);
    assert.match(capacity.error,/capacity is full/);
    check(await api(owner,route,{action:'close',deskId:full.desk.id,deskVersion:full.desk.version,requestId:randomUUID()}),409);
    const changed=check(await patch(service,'planned',owner,{time:'09:15'}),200);
    check(await api(owner,route,newRequest),409);
    // An account change cannot erase or trap an existing occupant in the headcount.
    const winningAccount=winner===0?a:b;
    await db.update(users).set({status:'suspended'}).where(eq(users.id,winningAccount.id));
    const suspendedInside=check(await api(owner,route),200);
    assert.equal(suspendedInside.linked.some((row:{accountId:string})=>row.accountId===winningAccount.id),false);
    assert.equal(suspendedInside.inside[0].id,full.inside[0].id);
    assert.equal(suspendedInside.inside[0].title,'Previously verified adult entry');
    const presence=full.inside[0];
    const departure={action:'depart',deskId:full.desk.id,deskVersion:full.desk.version,presenceId:presence.id,presenceVersion:presence.version,
      requestId:randomUUID()};
    const departed=check(await api(owner,route,departure),201).receipt;
    const empty=check(await api(owner,route),200);
    assert.equal(empty.inside.length,0);
    assert.equal(empty.service.version,changed.version);
    const closed=check(await api(owner,route,{action:'close',deskId:empty.desk.id,deskVersion:empty.desk.version,requestId:randomUUID()}),201).receipt;
    const retained=check(await api(owner,route),200);
    assert.equal(retained.desk.status,'closed');
    assert.deepEqual(retained.receipts.map((row:{id:string})=>row.id),[closed.id,departed.id,arrived.id,opened.id]);
    await db.update(users).set({status:'active'}).where(eq(users.id,winningAccount.id));
    check(await api(owner,route,{action:'open',serviceVersion:changed.version,capacity:2,requestId:randomUUID()}),201);
    const batchDoor=check(await api(owner,route),200).desk;
    const batch={action:'admit',requestId:randomUUID(),deskId:batchDoor.id,deskVersion:batchDoor.version,confirmed:true,
      entries:[{rosterId:personA.id,accountId:a.id,adultPresentVerified:true},{rosterId:personB.id,accountId:b.id,adultPresentVerified:true}]};
    check(await api(a,route+'/batch',batch),403);
    check(await api(outsider,route+'/batch',batch),403);
    check(await api(owner,route+'/batch',{...batch,entries:[batch.entries[0],batch.entries[0]]}),409);
    check(await api(owner,route+'/batch',{...batch,entries:[batch.entries[0],{...batch.entries[1],rosterId:unverified.id}]}),404);
    assert.equal(check(await api(owner,route),200).inside.length,0);
    const raceBatch=await Promise.all([api(owner,route+'/batch',batch),api(owner,route+'/batch',batch)]);
    assert.deepEqual(raceBatch.map(r=>r.statusCode).sort(),[200,201]);
    const committed=raceBatch[0].json().batch;assert.deepEqual(committed,raceBatch[1].json().batch);assert.equal(committed.entries.length,2);
    const insideBatch=check(await api(owner,route),200);assert.equal(insideBatch.inside.length,2);
    assert.equal(insideBatch.desk.version,batchDoor.version+1);
    assert.ok(committed.entries.every((e:any)=>insideBatch.receipts.some((r:any)=>r.id===e.receiptId&&r.presenceId===e.presenceId&&r.rosterId===e.rosterId)));
    assert.deepEqual(check(await api(owner,route+'/batch/receipt/'+batch.requestId),200).batch,committed);
    const departBatch={action:'depart',requestId:randomUUID(),deskId:batchDoor.id,deskVersion:insideBatch.desk.version,confirmed:true,
      entries:insideBatch.inside.map((e:any)=>({presenceId:e.id,presenceVersion:e.version,rosterId:e.rosterId,departureObserved:true}))};
    check(await api(owner,route+'/batch',{...departBatch,entries:departBatch.entries.map((e:any,i:number)=>i?{...e,presenceVersion:e.presenceVersion+1}:e)}),409);
    assert.equal(check(await api(owner,route),200).inside.length,2);
    const departedBatch=check(await api(owner,route+'/batch',departBatch),201).batch;
    assert.equal(departedBatch.entries.length,2);assert.equal(check(await api(owner,route),200).inside.length,0);
    assert.deepEqual(check(await api(owner,route+'/batch/receipt/'+departBatch.requestId),200).batch,departedBatch);
    const visible=check(await list(),200).records as Array<{kind:string}>;
    assert.equal(visible.some(row=>row.kind.startsWith('church_adult_service')),false);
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
