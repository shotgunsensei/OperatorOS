import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Only exact named producer advances first cue and stale devices cannot cross handoff or overwrite evidence',async()=>{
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
    const one=check(await cue('First cue','09:00'),201),two=check(await cue('Second cue','09:05'),201);
    const manager='/manager/'+service.id,producer='/mine/'+service.id;
    const assign=(operator:Actor,expectedVersion:number|null,user=owner)=>api(user,manager,{action:'assign',operatorUserId:operator.id,expectedVersion});
    check(await list(first),403);
    check(await assign(first,null,first),403);
    check(await assign(outsider,null),404);
    const offer=check(await assign(first,null),200).control;
    check(await patch(one,'done'),409);
    check(await cue('Bypass cue edit','09:30'),409);
    check(await api(second,producer),404);
    check(await api(outsider,producer),404);
    for(const actor of [first,second,outsider,owner])check(await api(actor,producer+'/monitor'),404);
    const waiting=check(await api(first,producer),200);
    assert.equal(waiting.current,null);
    assert.equal(waiting.next,null);
    assert.equal(JSON.stringify(waiting).includes('Private workspace team note'),false);
    const request=(action:string,controlVersion:number,more:Record<string,unknown>={})=>({action,controlVersion,serviceVersion:service.version,
      requestKey:randomUUID(),...more});
    check(await api(first,producer,request('advance',offer.version,{cueId:one.id,cueVersion:one.version})),409);
    check(await api(first,producer,request('acknowledge',offer.version)),200);
    const active=check(await api(first,producer),200);
    const syncPath=producer+'/control-sync?syncToken='+active.syncToken;
    const unchanged=check(await api(first,syncPath),200);
    assert.equal(unchanged.unchanged,true);assert.equal(unchanged.syncToken,active.syncToken);
    assert.equal(Object.hasOwn(unchanged,'view'),false);
    check(await api(second,syncPath),404);
    assert.equal(active.current.id,one.id);
    assert.equal(active.next.id,two.id);
    const originalHistory=check(await api(owner,manager),200).history;
    const monitor=await api(first,producer+'/monitor');
    assert.equal(monitor.headers['cache-control'],'no-store');
    const view=check(monitor,200);
    assert.deepEqual(view,{serviceId:service.id,serviceRevision:service.version,controlRevision:active.control.version,
      verifiedAt:view.verifiedAt,current:{id:one.id,revision:one.version,title:'First cue'},
      next:{id:two.id,revision:two.version,title:'Second cue'},held:false});
    assert.equal(new Date(view.verifiedAt).toISOString(),view.verifiedAt);
    assert.deepEqual(check(await api(owner,manager),200).history,originalHistory);
    check(await api(first,producer,request('advance',active.control.version,{cueId:two.id,cueVersion:two.version})),409);
    const progress=request('advance',active.control.version,{cueId:one.id,cueVersion:one.version});
    const race=await Promise.all([api(first,producer,progress),api(first,producer,progress)]);
    assert.deepEqual(check(race[0],200),check(race[1],200));
    const after=check(await api(first,producer),200);
    const changed=check(await api(first,syncPath),200);
    assert.equal(changed.unchanged,false);assert.deepEqual(changed.view,after);
    assert.equal(changed.view.current.id,two.id);assert.notEqual(changed.syncToken,active.syncToken);
    assert.equal(after.current.id,two.id);
    assert.equal(after.complete,1);
    const advancedMonitor=check(await api(first,producer+'/monitor'),200);
    assert.equal(advancedMonitor.controlRevision,after.control.version);
    assert.deepEqual(advancedMonitor.current,{id:two.id,revision:two.version,title:'Second cue'});
    assert.equal(advancedMonitor.next,null);
    check(await api(first,producer,request('advance',active.control.version,{cueId:two.id,cueVersion:two.version})),409);
    check(await assign(second,active.control.version),409);
    const transfer=check(await assign(second,after.control.version),200).control;
    check(await api(first,producer),404);
    check(await api(first,producer+'/monitor'),404);
    check(await api(first,syncPath),404);
    check(await api(second,producer+'/monitor'),404); // offered successor must accept controlling the service first
    check(await api(first,producer,progress),404);
    assert.deepEqual(check(await api(first,'/mine'),200).services,[]);
    check(await api(second,producer,request('acknowledge',transfer.version)),200);
    const secondView=check(await api(second,producer),200);
    const finish=request('advance',secondView.control.version,{cueId:two.id,cueVersion:two.version});
    check(await api(second,producer,finish),200);
    const finished=check(await api(second,producer),200);
    assert.equal(finished.current,null);
    check(await api(second,producer+'/monitor'),404); // no current source, no synthetic playback state
    assert.equal(finished.complete,2);
    const history=check(await api(owner,manager),200).history as Array<{id:string;action:string;cueTitle:string;operatorUserId:string}>;
    assert.deepEqual(history.filter(row=>row.action==='advance').map(row=>[row.cueTitle,row.operatorUserId]),
      [['Second cue',second.id],['First cue',first.id]]);
    assert.equal(finished.reopen.cueId,two.id);
    assert.equal(finished.reopen.cueVersion,two.version+1);
    const correction=request('reopen',finished.control.version,{cueId:two.id,cueVersion:finished.reopen.cueVersion,
      completionReceiptId:finished.reopen.completionReceiptId,reason:'accidental-completion',confirmed:true});
    check(await api(first,producer,correction),404);
    check(await api(second,producer,{...correction,completionReceiptId:randomUUID()}),409);
    const corrected=check(await api(second,producer,correction),200);
    assert.deepEqual(check(await api(second,producer,correction),200),corrected);
    const reopened=check(await api(second,producer),200);
    assert.equal(reopened.complete,1);assert.equal(reopened.current.id,two.id);
    assert.equal(reopened.current.version,two.version+2);assert.equal(reopened.reopen,undefined);
    check(await api(second,producer,{...correction,requestKey:randomUUID()}),409);
    assert.equal(check(await api(second,producer+'/monitor'),200).current.id,two.id);
    check(await api(second,producer,request('advance',reopened.control.version,{cueId:two.id,cueVersion:reopened.current.version})),200);
    const finalAgain=check(await api(second,producer),200);
    assert.equal(finalAgain.complete,2);
    const correctedHistory=check(await api(owner,manager),200).history;
    assert.ok(correctedHistory.some((r:any)=>r.id===corrected.receiptId&&r.action==='reopen'&&r.reason==='accidental-completion'));
    const last={cueId:finalAgain.reopen.cueId,cueVersion:finalAgain.reopen.cueVersion,completionReceiptId:finalAgain.reopen.completionReceiptId};
    check(await api(second,producer,request('reopen',finalAgain.control.version,{...last,reason:'cue-still-in-progress',confirmed:true})),200);
    const beforeSkip=check(await api(second,producer),200);
    assert.equal(beforeSkip.canSkip,true);
    const skip=request('skip',beforeSkip.control.version,{cueId:beforeSkip.current.id,cueVersion:beforeSkip.current.version,
      reason:'program-item-cancelled',confirmed:true});
    check(await api(second,producer,{...skip,cueId:one.id}),409);
    const omitted=check(await api(second,producer,skip),200);
    assert.deepEqual(check(await api(second,producer,skip),200),omitted);
    const finalOmitted=check(await api(second,producer),200);
    assert.equal(finalOmitted.complete,1);assert.equal(finalOmitted.skipped,1);assert.equal(finalOmitted.total,2);
    assert.equal(finalOmitted.current,null);assert.equal(finalOmitted.reopen,undefined);
    assert.ok(check(await api(owner,manager),200).history.some((row:any)=>row.id===omitted.receiptId&&row.action==='skip'));
    check(await api(owner,manager,{action:'release',expectedVersion:finalOmitted.control.version}),200);
    check(await api(second,producer),404);
    check(await cue('Normal edits available again','09:15'),201);
    assert.equal(check(await api(owner,manager),200).history.filter((row:{action:string})=>row.action==='advance').length,3);
    const visible=check(await list(),200).records as Array<{kind:string}>;
    assert.equal(visible.some(row=>row.kind.startsWith('church_service_producer_')),false);
    // Real materialized service, approved linked room and exact required cue reference.
    const dateRef=new Date(Date.now()+14*86400000);dateRef.setUTCDate(dateRef.getUTCDate()+((7-dateRef.getUTCDay())%7));const date=dateRef.toISOString().slice(0,10);
    const campus=check(await post('church_campus','Resource campus',{code:'CUE-ROOM',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Cue room service',{campusId:campus.id}),201);
    check(await post('church_series_version','Cue resource version',{seriesId:series.id,effectiveFrom:date,weeklyDay:'0',time:'09:00',durationMinutes:'60',location:'Room',serviceName:'Cue resource service'}),201);
    const schedule=(step:string,payload:Record<string,unknown>)=>app.inject({method:'POST',url:base+'/campus-schedule/'+step,headers:headers(owner),payload});
    const preview=check(await schedule('preview',{seriesId:series.id,date}),200).review;
    const materialized=check(await schedule('materialize',{seriesId:series.id,date,digest:preview.digest}),200);
    const exactService=(check(await list(),200).records as any[]).find(r=>r.id===materialized.serviceId);
    const exactCue=check(await post('service_cue','Required room cue',{serviceId:exactService.id,time:'09:00',owner:'Crew',instruction:'Use reserved room'}),201);
    const makeRoom=async(code:string)=>{const r=check(await post('church_resource',code,{code,category:'room',location:'Hall',campusId:campus.id,campusTimeZone:'America/New_York'}),201);const booking=check(await post('resource_reservation','Room for cue',{resourceId:r.id,date,setupStart:'08:45',useStart:'09:00',useEnd:'10:00',resetEnd:'10:15',serviceId:exactService.id,serviceVersion:String(exactService.version)}),201);return {r,booking:check(await patch(booking,'approved'),200)};};
    const roomA=await makeRoom('CUE-A'),roomB=await makeRoom('CUE-B');
    const mr='/manager/'+exactService.id,pr='/mine/'+exactService.id;
    const resourceCommand=(r:typeof roomA,priorId:string|null,priorVersion:number|null)=>({action:'pin',serviceVersion:exactService.version,cueId:exactCue.id,cueVersion:exactCue.version,requestKey:randomUUID(),confirmed:true,priorId,priorVersion,reservationId:r.booking.id,reservationVersion:r.booking.version,resourceId:r.r.id,resourceVersion:r.r.version});
    const initial=resourceCommand(roomA,null,null);
    check(await api(first,mr+'/resources'),403);
    check(await api(owner,mr+'/resources',{...initial,reservationVersion:initial.reservationVersion+1}),409);
    const saved=check(await api(owner,mr+'/resources',initial),200);assert.deepEqual(check(await api(owner,mr+'/resources',initial),200),saved);
    const current=check(await api(owner,mr+'/resources'),200).bindings.find((r:any)=>r.status==='active');assert.equal(current.resourceId,roomA.r.id);
    const offered=check(await api(owner,mr,{action:'assign',operatorUserId:first.id,expectedVersion:null}),200).control;
    const command=(action:string,controlVersion:number,more:Record<string,unknown>={})=>({action,controlVersion,serviceVersion:exactService.version,requestKey:randomUUID(),...more});
    check(await api(first,pr+'/resources'),404);check(await api(first,pr,command('acknowledge',offered.version)),200);
    const operator=check(await api(first,pr),200);
    check(await api(second,pr+'/resources'),404);check(await api(outsider,pr+'/resources'),404);
    const review=check(await api(first,pr+'/resources'),200);assert.equal(review.binding.current,true);assert.equal(review.binding.acknowledgement,null);
    check(await api(first,pr,command('skip',operator.control.version,{cueId:exactCue.id,cueVersion:exactCue.version,
      reason:'program-item-cancelled',confirmed:true})),409);
    const move=command('advance',operator.control.version,{cueId:exactCue.id,cueVersion:exactCue.version});check(await api(first,pr,move),409);
    const ack={serviceVersion:exactService.version,controlVersion:operator.control.version,cueId:exactCue.id,cueVersion:exactCue.version,bindingId:review.binding.id,bindingVersion:review.binding.version,requestKey:randomUUID(),confirmed:true};
    const receipt=check(await api(first,pr+'/resources',ack),200);assert.deepEqual(check(await api(first,pr+'/resources',ack),200),receipt);
    check(await patch(roomA.booking,'cancelled'),200);check(await api(first,pr,move),409);assert.equal(check(await api(first,pr+'/resources'),200).binding.current,false);
    check(await api(owner,mr+'/resources',resourceCommand(roomB,current.id,current.version)),200);
    const newPin=check(await api(first,pr+'/resources'),200).binding;assert.equal(newPin.resourceId,roomB.r.id);assert.equal(newPin.acknowledgement,null);
    const transfer2=check(await api(owner,mr,{action:'assign',operatorUserId:second.id,expectedVersion:operator.control.version}),200).control;check(await api(first,pr+'/resources'),404);check(await api(second,pr,command('acknowledge',transfer2.version)),200);
    const successor=check(await api(second,pr),200);const finish2=command('advance',successor.control.version,{cueId:exactCue.id,cueVersion:exactCue.version});check(await api(second,pr,finish2),409);
    check(await api(second,pr+'/resources',{...ack,controlVersion:successor.control.version,bindingId:newPin.id,bindingVersion:newPin.version,requestKey:randomUUID()}),200);
    check(await api(second,pr,finish2),200);
    const resourceHistory=check(await api(owner,mr+'/resources'),200).bindings;assert(resourceHistory.some((r:any)=>r.id===current.id&&r.status==='replaced'));assert(resourceHistory.some((r:any)=>r.id===newPin.id));
    const generic=check(await list(),200).records;assert(!generic.some((r:any)=>String(r.kind).startsWith('church_producer_cue_resource')));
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
