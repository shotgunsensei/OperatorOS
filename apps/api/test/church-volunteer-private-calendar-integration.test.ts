import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Private signed calendar subscription is expiring, account-bound, live, revocable and excludes stale or unaccepted assignments',async()=>{
  await ensureSchemaReady();
  process.env.SESSION_SECRET ||= 'church-volunteer-calendar-disposable-only';
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=(await import('fastify')).default();
  const actors:Actor[]=[];
  const actor=async()=>{const next=await createTestUser();actors.push(next);return next;};
  let fixture:Awaited<ReturnType<typeof createTestModule>>|undefined;
  try {
    const owner=await actor(),staff=await actor(),second=await actor(),outsider=await actor();
    const tenant=owner.currentTenantId;
    const module=fixture=await createTestModule(slug);
    await db.insert(tenantUsers).values([staff,second].map(user=>({tenantId:tenant,userId:user.id,role:'member' as const})));
    await db.insert(tenantModules).values([tenant,outsider.currentTenantId].map(tenantId=>({
      tenantId,moduleId:module.id,source:'admin' as const,allowAllMembers:false,status:'enabled' as const,
    })));
    await db.insert(tenantUserModuleAccess).values({tenantId:tenant,userId:owner.id,moduleId:module.id,accessLevel:'manager'});
    const headers=(user:Actor)=>({authorization:'Bearer '+signToken({
      userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform',
    }),'x-tenant-id':user.id===outsider.id?user.currentTenantId:tenant});
    await app.register((await import('@fastify/cookie')).default);
    process.env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_ENABLED='1';
    process.env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_TENANT_ID=tenant;
    await registerIndustryOperationsRoutes(app);
    await app.ready();
    const post=(kind:string,title:string,data:Record<string,unknown>,user=owner,status?:string)=>
      app.inject({method:'POST',url:base,headers:headers(user),payload:{kind,title,data,...(status?{status}:{})}});
    const list=(user=owner)=>app.inject({method:'GET',url:base,headers:headers(user)});
    function check(r:{statusCode:number;body:string;json:()=>any},status:number) {
      assert.equal(r.statusCode,status,r.body);return r.json();
    }
    const self=base+'/volunteer-self';
    const actorApi=(user:Actor,path:string,payload?:Record<string,unknown>)=>app.inject({
      method:payload?'POST':'GET',url:path,headers:headers(user),...(payload?{payload}:{})});
    const link=(target:Actor,volunteerId:string,action='link')=>actorApi(owner,self+'/link',{action,userId:target.id,volunteerId});
    const candidate=new Date(Date.now()+14*86_400_000);candidate.setUTCDate(candidate.getUTCDate()+((7-candidate.getUTCDay())%7));
    const date=candidate.toISOString().slice(0,10),next=new Date(candidate.getTime()+7*86_400_000).toISOString().slice(0,10);
    const campus=check(await post('church_campus','Sensitive campus',{code:'CAL',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Sensitive series',{campusId:campus.id}),201);
    check(await post('church_series_version','Fixture version',{seriesId:series.id,effectiveFrom:date,weeklyDay:'0',time:'10:00',durationMinutes:'75',location:'Sensitive location fixture',serviceName:'Sensitive title fixture'}),201);
    const campusRoute=base+'/campus-schedule';async function materialize(day:string){const reviewed=check(await actorApi(owner,campusRoute+'/preview',{seriesId:series.id,date:day}),200).review;return check(await actorApi(owner,campusRoute+'/materialize',{seriesId:series.id,date:day,digest:reviewed.digest}),200);}
    const planned=await materialize(date),planned2=await materialize(next);
    const person=check(await post('volunteer','Sensitive roster name',{team:'Fixture',roleNotes:'Sensitive role notes'}),201),peer=check(await post('volunteer','Sensitive peer',{team:'Fixture',roleNotes:''}),201);
    check(await link(staff,person.id),200);check(await link(second,peer.id),200);
    const patch=(id:string,expectedVersion:number,payload:Record<string,unknown>)=>app.inject({method:'PATCH',url:base+'/'+id,headers:headers(owner),payload:{expectedVersion,...payload}});
    async function assign(serviceId:string,title:string){const open=check(await post('coverage',title,{serviceId,volunteerId:'',assignment:'',handoff:'Sensitive handoff note'}),201);return check(await patch(open.id,open.version,{status:'assigned',data:{assignment:person.title,volunteerId:person.id}}),200);}
    const a=await assign(planned.serviceId,'Sensitive role fixture'),b=await assign(planned2.serviceId,'Sensitive next role'),no=await assign(planned.serviceId,'Manager-only confirmation');
    check(await patch(no.id,no.version,{status:'confirmed'}),200);
    const assignments=check(await actorApi(staff,self),200).assignments as Array<{coverageId:string;serviceVersion:number}>;
    const accept=(row:{id:string;version:number})=>actorApi(staff,self+'/respond',{coverageId:row.id,coverageVersion:row.version,serviceVersion:assignments.find(r=>r.coverageId===row.id)!.serviceVersion,response:'accept',requestId:randomUUID()});
    check(await accept(a),200);check(await accept(b),200);
    const path=self+'/calendar-subscription',api=(user:Actor,sub='',payload?:Record<string,unknown>)=>actorApi(user,path+sub,payload);
    const {registerChurchPrivateCalendarSubscription}=await import('../src/routes/church-volunteer-private-calendar-routes.js');const disabled=(await import('fastify')).default();registerChurchPrivateCalendarSubscription(disabled,async()=>null,{});check(await disabled.inject({method:'GET',url:path}),404);await disabled.close();
    assert.equal(check(await api(staff),200).grant,null);check(await api(owner),404);check(await api(outsider),404);check(await app.inject({method:'GET',url:path}),401);
    const create={action:'enable',days:7,requestId:randomUUID(),confirmed:true};const g=check(await api(staff,'',create),200).grant;
    assert.deepEqual(check(await api(staff,'',create),200).grant,g);check(await api(staff,'',{...create,requestId:randomUUID()}),409);check(await api(staff,'',{...create,days:30}),409);
    const feedPath='/feed/'+g.id;check(await api(second,feedPath),404);check(await api(outsider,feedPath),404);check(await api(owner,feedPath),404);
    const feed=check(await api(staff,feedPath),200);assert.equal(feed.events.length,2);assert.equal(feed.actorId,staff.id);assert(feed.events.every((e:any)=>Object.keys(e).sort().join()==='endUtc,sequence,startUtc,uid'));
    const ics=await api(staff,feedPath+'?format=ics');assert.equal(ics.statusCode,200);assert.equal((ics.body.match(/BEGIN:VEVENT/g)||[]).length,2);assert.doesNotMatch(ics.body,/Sensitive|LOCATION|ATTENDEE|ORGANIZER|URL|DESCRIPTION|VALARM/);assert(!ics.body.includes(a.id));
    const blocked=check(await post('volunteer_blackout','Unavailable date',{volunteerId:person.id,from:date,through:date}),201);
    assert.equal(check(await api(staff,feedPath),200).events.length,1);check(await patch(blocked.id,blocked.version,{status:'withdrawn'}),200);assert.equal(check(await api(staff,feedPath),200).events.length,2);
    const ver=assignments.find(row=>row.coverageId===a.id)!.serviceVersion;check(await patch(planned.serviceId,ver,{status:'cancelled'}),200);assert.equal(check(await api(staff,feedPath),200).events.length,1);
    const revoke={action:'revoke',requestId:randomUUID(),grantId:g.id,expectedVersion:g.version,confirmed:true};const revoked=check(await api(staff,'',revoke),200).grant;assert.equal(revoked.status,'revoked');assert.deepEqual(check(await api(staff,'/receipt/'+revoke.requestId),200).grant,revoked);check(await api(staff,feedPath),404);
    const newer=check(await api(staff,'',{...create,requestId:randomUUID()}),200).grant;
    const expiredEpoch=Date.now()-1000,expiredAt=new Date(expiredEpoch).toISOString(),issuedAt=new Date(expiredEpoch-7*86400000).toISOString();const [old]=await db.select().from(moduleWorkflowItems).where(eq(moduleWorkflowItems.id,newer.id));await db.update(moduleWorkflowItems).set({data:{...old.data,issuedAt,expiresAt:expiredAt}}).where(eq(moduleWorkflowItems.id,newer.id));
    check(await api(staff,'/feed/'+newer.id),404);assert.equal(check(await api(staff),200).grant,null);
    const latest=check(await api(staff,'',{...create,days:30,requestId:randomUUID()}),200).grant;check(await link(staff,person.id,'revoke'),200);check(await api(staff,'/feed/'+latest.id),404);check(await link(staff,person.id),200);check(await api(staff,'/feed/'+latest.id),404);assert.equal(check(await api(staff),200).grant,null);
    const rows=check(await list(),200).records;assert(!rows.some((r:any)=>[g.id,newer.id,latest.id].includes(r.id)));
  } finally {
    delete process.env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_ENABLED;delete process.env.OPERATOROS_CHURCH_PRIVATE_CALENDAR_PILOT_TENANT_ID;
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
