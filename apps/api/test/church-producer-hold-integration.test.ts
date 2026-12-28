import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Exact named cue holds survive transfer, need independent safety clearance and never complete a cue',async()=>{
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
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:first.id,moduleId:module.id,accessLevel:'manager'});
    const scheduled=new Date(Date.now()+14*86_400_000);
    scheduled.setUTCDate(scheduled.getUTCDate()+((7-scheduled.getUTCDay())%7));
    const date=scheduled.toISOString().slice(0,10);
    const schedule=(step:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule'+step,headers:headers(owner),payload});
    async function campusService(code:string,zone:string,title:string){
      const campus=check(await post('church_campus',code+' campus',{code,timeZone:zone}),201);
      const series=check(await post('church_service_series',title,{campusId:campus.id}),201);
      check(await post('church_series_version','Exact producer service basis',{seriesId:series.id,effectiveFrom:date,weeklyDay:'0',
        time:'09:00',durationMinutes:'60',location:code+' hall',serviceName:title}),201);
      const args={seriesId:series.id,date};
      const reviewed=check(await schedule('/preview',args),200).review;
      const id=check(await schedule('/materialize',{...args,digest:reviewed.digest}),200).serviceId;
      return check(await list(),200).records.find((row:{id:string})=>row.id===id);
    }
    const service=await campusService('EAST','America/New_York','Synthetic Sunday');
    const other=await campusService('WEST','America/Los_Angeles','Synthetic second site');
    const cue=(holder:typeof service,title:string,time:string)=>post('service_cue',title,{serviceId:holder.id,time,owner:'Fixture crew',instruction:'Fixture instructions'});
    const one=check(await cue(service,'First cue','09:00'),201),two=check(await cue(service,'Second cue','09:05'),201);
    const foreignCue=check(await cue(other,'Wrong site cue','09:00'),201);
    const manager='/manager/'+service.id,producer='/mine/'+service.id;
    const assign=(operator:Actor,expectedVersion:number|null)=>api(owner,manager,{action:'assign',operatorUserId:operator.id,expectedVersion});
    const request=(action:string,controlVersion:number,extra:Record<string,unknown>={})=>({action,controlVersion,serviceVersion:service.version,
      requestKey:randomUUID(),...extra});
    const ack=(who:Actor,v:number)=>api(who,producer,request('acknowledge',v));
    const now=(who:Actor)=>api(who,producer);
    const visible=async()=>check(await list(),200).records;
    const exact={cueId:one.id,cueVersion:one.version};
    const offer=check(await assign(first,null),200).control;
    check(await ack(first,offer.version),200);
    const active=check(await now(first),200);
    check(await api(first,producer,request('hold',active.control.version,{cueId:foreignCue.id,cueVersion:foreignCue.version,reason:'safety-check'})),409);
    check(await api(outsider,producer,request('hold',active.control.version,{...exact,reason:'technical-check'})),404);
    const hold=request('hold',active.control.version,{...exact,reason:'safety-check'});
    const held=check(await api(first,producer,hold),200);
    assert.deepEqual(check(await api(first,producer,hold),200),held);
    const after=check(await now(first),200);
    assert.deepEqual(after.control.hold,{...exact,reason:'safety-check'});
    assert.equal(after.control.holdReceipt.id,held.receiptId);
    assert.equal(new Date(after.control.holdReceipt.recordedAt).toISOString(),after.control.holdReceipt.recordedAt);
    assert.deepEqual(Object.keys(after.control.holdReceipt).sort(),['id','recordedAt']);
    assert.equal(after.current.id,one.id);
    assert.equal(after.next.id,two.id);
    assert.equal(after.complete,0);
    const monitorPath=producer+'/monitor';
    const privateHold={cueId:one.id,cueRevision:one.version,reason:'safety-check',recordedAt:after.control.holdReceipt.recordedAt};
    const monitorReply=await api(first,monitorPath);
    assert.equal(monitorReply.headers['cache-control'],'no-store');
    const heldMonitor=check(monitorReply,200);
    assert.equal(heldMonitor.held,true);
    assert.deepEqual(heldMonitor.hold,privateHold);
    check(await api(owner,monitorPath),404);
    check(await api(outsider,monitorPath),404);
    check(await patch(one,'done'),409);
    check(await api(first,producer,request('advance',after.control.version,exact)),409);
    check(await api(first,producer,request('skip',after.control.version,{...exact,reason:'program-item-cancelled',confirmed:true})),409);
    assert.equal(check(await now(first),200).canSkip,undefined);
    check(await api(first,producer,request('resume',after.control.version,{...exact,reason:'checks-complete'})),409);
    check(await api(owner,manager,{action:'release',expectedVersion:after.control.version}),409);
    const oversight=(user:Actor,expectedVersion:number,reason='manager-verified-safe')=>api(user,manager,{action:'clear-hold',
      expectedVersion,serviceVersion:service.version,...exact,reason,confirmed:true});
    check(await oversight(first,after.control.version),409);
    check(await oversight(owner,after.control.version,'operator-unavailable'),409);
    const transfer=check(await assign(second,after.control.version),200).control;
    check(await api(first,producer,hold),404);
    check(await now(first),404);
    assert.equal(check(await now(second),200).control.holdReceipt,null);
    check(await api(first,monitorPath),404);
    check(await api(second,monitorPath),404);
    check(await ack(second,transfer.version),200);
    const onHand=check(await now(second),200);
    assert.equal(onHand.control.hold.reason,'safety-check');
    assert.deepEqual(onHand.control.holdReceipt,after.control.holdReceipt);
    assert.deepEqual(check(await api(second,monitorPath),200).hold,privateHold);
    check(await api(second,producer,request('resume',onHand.control.version,{...exact,reason:'checks-complete'})),409);
    const verdict=await Promise.all([oversight(owner,onHand.control.version),oversight(owner,onHand.control.version)]);
    assert.deepEqual(verdict.map(r=>r.statusCode).sort(),[200,409]);
    const cleared=check(await now(second),200);
    assert.equal(cleared.control.hold,null);
    assert.equal(cleared.control.holdReceipt,null);
    assert.equal(cleared.current.id,one.id);
    assert.equal(cleared.current.version,one.version);
    assert.equal(cleared.complete,0);
    const clearedMonitor=check(await api(second,monitorPath),200);
    assert.equal(clearedMonitor.held,false);
    assert.equal(clearedMonitor.hold,undefined);
    check(await api(second,producer,request('advance',onHand.control.version,exact)),409);
    check(await api(second,producer,request('hold',cleared.control.version,{...exact,reason:'technical-check'})),200);
    const routine=check(await now(second),200);
    check(await api(second,producer,request('resume',routine.control.version,{...exact,reason:'checks-complete'})),200);
    const resumed=check(await now(second),200);
    assert.equal(resumed.control.holdReceipt,null);
    assert.equal(resumed.current.version,one.version);
    assert.equal(resumed.complete,0);
    assert.equal((await visible()).find((row:{id:string})=>row.id===one.id).status,'waiting');
    assert.equal((await visible()).find((row:{id:string})=>row.id===foreignCue.id).status,'waiting');
    check(await api(second,producer,request('advance',resumed.control.version,exact)),200);
    const done=check(await now(second),200);
    assert.equal(done.current.id,two.id);
    assert.equal(done.complete,1);
    const history=check(await api(owner,manager),200).history as Array<{action:string;reason:string|null;cueTitle?:string}>;
    assert.deepEqual(history.filter(row=>['hold','resume','clear-hold'].includes(row.action)).map(row=>[row.action,row.reason,row.cueTitle]),[
      ['resume','checks-complete','First cue'],['hold','technical-check','First cue'],['clear-hold','manager-verified-safe','First cue'],
      ['hold','safety-check','First cue'],
    ]);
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
