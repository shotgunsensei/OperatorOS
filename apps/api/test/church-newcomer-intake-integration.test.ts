import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers, users } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Newcomer consent and exact reference intake isolate an internal owner and keep opt-out irreversible',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-newcomer-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),assignee=await actor(),other=await actor(),outsider=await actor(),inactive=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([assignee,other,inactive].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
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
    const self=base+'/newcomer-followups';
    const api=(user:Actor,path='',payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload}:{})});
    await db.update(users).set({status:'suspended'}).where(eq(users.id,inactive.id));
    const lookup=(user:Actor,email:string)=>api(user,'/owner-lookup',{email});
    const exact=await lookup(owner,' '+assignee.email.toUpperCase()+' ');
    const picked=check(exact,200);
    assert.equal(exact.headers['cache-control'],'no-store');
    assert.deepEqual(picked,{id:assignee.id,name:assignee.name});
    assert.ok(!exact.body.includes(assignee.email));
    check(await lookup(owner,'not-an-email'),400);
    check(await lookup(owner,inactive.email),404);
    check(await lookup(owner,outsider.email),404);
    check(await lookup(assignee,other.email),403);
    const details={reference:'VC-A1B2C3',alias:'Synthetic',visitDate:'2027-12-05',ownerUserId:assignee.id,due:'2027-12-06',contact:'not-recorded'};
    const intake=(data:Record<string,unknown>=details,user=owner)=>post('church_newcomer_intake','Newcomer internal intake',data,user);
    check(await intake(details,assignee),403);
    check(await intake({...details,ownerUserId:outsider.id}),404);
    check(await intake({...details,ownerUserId:inactive.id}),404);
    check(await intake({...details,contact:'allowed'}),400);
    check(await intake({...details,phone:'not accepted'}),400);
    const race=await Promise.all([intake(),intake({...details,reference:' vc-a1b2c3 '})]);
    assert.deepEqual(race.map(result=>result.statusCode).sort(),[201,409]);
    const stored=race.find(result=>result.statusCode===201)!.json();
    const second=check(await intake({...details,reference:'VC-D4E5F6',ownerUserId:other.id}),201);
    check(await list(assignee),403);
    assert.deepEqual(check(await api(assignee),200).tasks.map((r:{id:string})=>r.id),[stored.id]);
    assert.deepEqual(check(await api(other),200).tasks.map((r:{id:string})=>r.id),[second.id]);
    assert.equal(check(await api(assignee),200).tasks[0].alias,'Synthetic');
    const no=check(await patch(stored,'assigned',owner,{contact:'opted-out'}),200);
    assert.equal(check(await api(assignee),200).tasks[0].alias,null);
    check(await patch(no,'assigned',owner,{contact:'not-recorded'}),409);
    check(await api(other,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:no.version}),404);
    check(await api(outsider,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:no.version}),404);
    check(await api(assignee,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:stored.version}),409);
    check(await api(assignee,'/'+stored.id+'/action',{action:'complete',expectedVersion:no.version}),409);
    const ack=check(await api(assignee,'/'+stored.id+'/action',{action:'acknowledge',expectedVersion:no.version}),200).task;
    const complete=check(await api(assignee,'/'+stored.id+'/action',{action:'complete',expectedVersion:ack.version}),200).task;
    assert.equal(complete.status,'completed');
    assert.equal(complete.contact,'opted-out');
    assert.equal(complete.alias,null);
    assert.ok(complete.acknowledgedAt);
    assert.ok(complete.completedAt);
    const anonymous=check(await intake({...details,reference:'VC-G7H8J9',alias:'',contact:'opted-out'}),201);
    const route='/'+anonymous.id+'/reassign';
    const transfer={expectedVersion:anonymous.version,expectedOwnerUserId:assignee.id,nextOwnerUserId:other.id,
      requestId:randomUUID(),reason:'owner-unavailable',confirmed:true};
    check(await api(assignee,route,transfer),403);
    check(await api(owner,route,{...transfer,expectedOwnerUserId:other.id}),409);
    check(await api(owner,route,{...transfer,nextOwnerUserId:assignee.id}),409);
    check(await api(owner,route,{...transfer,nextOwnerUserId:inactive.id}),404);
    check(await api(owner,route,{...transfer,nextOwnerUserId:outsider.id}),404);
    check(await api(owner,'/'+second.id+'/reassign',{...transfer,expectedVersion:second.version,expectedOwnerUserId:other.id,
      nextOwnerUserId:assignee.id}),409);
    check(await api(owner,'/'+stored.id+'/reassign',{...transfer,expectedVersion:complete.version}),409);
    const commands=[transfer,{...transfer,requestId:randomUUID()}];
    const attempts=await Promise.all(commands.map(command=>api(owner,route,command)));
    assert.deepEqual(attempts.map(result=>result.statusCode).sort(),[201,409]);
    const index=attempts.findIndex(result=>result.statusCode===201);
    const moved=check(attempts[index],201).receipt;
    assert.deepEqual(check(await api(owner,route,commands[index]),200).receipt,moved);
    assert.equal(check(await api(assignee),200).tasks.some((r:{id:string})=>r.id===anonymous.id),false);
    check(await api(assignee,'/'+anonymous.id+'/action',{action:'acknowledge',expectedVersion:moved.resultVersion}),404);
    const nowOwned=check(await api(other),200).tasks.find((r:{id:string})=>r.id===anonymous.id);
    assert.equal(nowOwned.status,'assigned');
    assert.equal(nowOwned.reference,anonymous.data.reference);
    assert.equal(nowOwned.due,anonymous.data.due);
    assert.equal(nowOwned.contact,'opted-out');
    assert.equal(nowOwned.alias,null);
    assert.equal(nowOwned.acknowledgedAt,null);
    check(await api(other,'/'+anonymous.id+'/action',{action:'acknowledge',expectedVersion:moved.resultVersion}),200);
    assert.equal(check(await list(),200).records.some((r:{id:string})=>r.id===moved.id),false);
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
