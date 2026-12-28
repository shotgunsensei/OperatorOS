import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Active producer retimes exact unfinished cue order and durations while preserving holds and completed evidence',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-producer-control-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),first=await actor(),second=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([first,second].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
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
    const patch=(record:{id:string;version:number},status:string,user=owner)=>
      app.inject({method:'PATCH',url:base+'/'+record.id,headers:headers(user),payload:{status,expectedVersion:record.version}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/producer-control';
    const api=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:self+path,headers:headers(user),...(payload?{payload}:{})});
    const service=check(await post('service','Synthetic Sunday',{date:'2027-12-05',time:'09:00',location:'Hall',handoff:'Private workspace team note'}),201);
    const cue=(title:string,time:string)=>post('service_cue',title,{serviceId:service.id,time,owner:'Fixture crew',instruction:'Fixture instructions'});
    const done=check(await cue('Opening','09:00'),201),a=check(await cue('Music','09:05'),201),b=check(await cue('Reading','09:10'),201),c=check(await cue('Closing','09:15'),201);
    const manager='/manager/'+service.id,producer='/mine/'+service.id,plan=producer+'/plan';
    const assign=(operator:Actor,expectedVersion:number|null)=>api(owner,manager,{action:'assign',operatorUserId:operator.id,expectedVersion});
    const request=(action:string,controlVersion:number,more:Record<string,unknown>={})=>({action,controlVersion,serviceVersion:service.version,requestKey:randomUUID(),...more});
    const now=async(who=first)=>check(await api(who,producer),200);
    const offer=check(await assign(first,null),200).control;check(await api(first,plan),404);check(await api(second,plan),404);check(await api(owner,plan),404);
    check(await api(first,producer,request('acknowledge',offer.version)),200);const opened=await now();
    check(await api(first,producer,request('advance',opened.control.version,{cueId:done.id,cueVersion:done.version})),200);
    const before=await now();const original=check(await api(first,plan),200);assert.equal(original.completed,1);assert.equal(original.entries.length,3);
    check(await api(first,producer,request('hold',before.control.version,{cueId:a.id,cueVersion:a.version,reason:'technical-check'})),200);check(await api(first,plan),409);
    const held=await now();check(await api(first,producer,request('resume',held.control.version,{cueId:a.id,cueVersion:a.version,reason:'checks-complete'})),200);
    const fresh=check(await api(first,plan),200);const entries=[{id:b.id,version:b.version,time:'09:05',durationMinutes:7},{id:a.id,version:a.version,time:'09:12',durationMinutes:3},{id:c.id,version:c.version,time:'09:15',durationMinutes:5}];
    const command={serviceVersion:fresh.serviceVersion,controlVersion:fresh.controlVersion,sheetDigest:fresh.sheetDigest,requestKey:randomUUID(),entries,confirmed:true};
    check(await api(first,plan,{...command,controlVersion:original.controlVersion,sheetDigest:original.sheetDigest}),409);
    check(await api(first,plan,{...command,entries:[...entries.slice(0,2),{...entries[2],time:'09:14'}]}),409);
    check(await api(first,plan,{...command,entries:[...entries.slice(0,2),{...entries[2],id:done.id}]}),409);
    check(await api(first,plan,{...command,entries:entries.slice(0,2)}),409);check(await api(second,plan,command),404);
    const race=await Promise.all([api(first,plan,command),api(first,plan,command)]);const receipt=check(race[0],200).receipt;assert.deepEqual(check(race[1],200).receipt,receipt);assert.equal(receipt.resultControlVersion,fresh.controlVersion+1);assert.equal(receipt.entries.length,3);
    assert.deepEqual(check(await api(first,plan+'/receipt/'+command.requestKey),200).receipt,receipt);check(await api(first,plan,{...command,requestKey:randomUUID()}),409);
    const latest=await now();assert.equal(latest.current.id,b.id);assert.equal(latest.current.durationMinutes,7);assert.equal(latest.next.id,a.id);assert.equal(latest.complete,1);
    const monitor=check(await api(first,producer+'/monitor'),200);assert.equal(monitor.current.id,b.id);assert.equal(monitor.next.id,a.id);
    const records=check(await list(),200).records;assert.equal(records.find((r:any)=>r.id===done.id).version,done.version+1);assert.equal(records.find((r:any)=>r.id===done.id).status,'done');assert.equal(records.find((r:any)=>r.id===done.id).data.durationMinutes,undefined);assert.equal(records.find((r:any)=>r.id===b.id).data.durationMinutes,'7');
    const history=check(await api(owner,manager),200).history;assert.equal(history.filter((r:any)=>r.action==='retime-plan').length,1);assert.equal(history.find((r:any)=>r.action==='retime-plan').planChanges[0].durationMinutes,7);
    check(await api(first,producer,request('advance',fresh.controlVersion,{cueId:a.id,cueVersion:a.version})),409);check(await patch(b,'done'),409);
    check(await api(first,producer,request('advance',latest.control.version,{cueId:b.id,cueVersion:latest.current.version})),200);const after=await now();assert.equal(after.current.id,a.id);assert.equal(after.complete,2);
    const transfer=check(await assign(second,after.control.version),200).control;check(await api(first,plan),404);check(await api(first,plan+'/receipt/'+command.requestKey),404);check(await api(second,plan),404);
    check(await api(second,producer,request('acknowledge',transfer.version)),200);const successor=await now(second);assert.equal(successor.current.id,a.id);assert.equal(successor.current.durationMinutes,3);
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
