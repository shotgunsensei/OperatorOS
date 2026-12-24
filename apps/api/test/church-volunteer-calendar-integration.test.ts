import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { churchCivilInstants } from '@operatoros/sdk/church-campus-civil';
import test from 'node:test';
import { and, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUserModuleAccess, tenantUsers } from '../src/schema.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from './_setup.js';

type Actor=Awaited<ReturnType<typeof createTestUser>>;
const slug='church-ops',base='/v1/modules/'+slug+'/industry-operations';
test('Signed calendar attachment requires exact current self acceptance, confirmed campus window and exact owner',async()=>{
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
    const calendar=(user:Actor,id:string)=>actorApi(user,self+'/calendar/'+id);
    const candidate=new Date(Date.now()+14*86_400_000);
    candidate.setUTCDate(candidate.getUTCDate()+((7-candidate.getUTCDay())%7));
    const date=candidate.toISOString().slice(0,10),next=new Date(candidate.getTime()+7*86_400_000).toISOString().slice(0,10);
    const campus=check(await post('church_campus','Synthetic private campus',{code:'CAL',timeZone:'America/New_York'}),201);
    const series=check(await post('church_service_series','Synthetic calendar series',{campusId:campus.id}),201);
    check(await post('church_series_version','Calendar fixture version',{seriesId:series.id,effectiveFrom:date,
      weeklyDay:'0',time:'10:00',durationMinutes:'75',location:'Sensitive location fixture',serviceName:'Sensitive title fixture'}),201);
    const campusRoute=base+'/campus-schedule';
    const reviewed=check(await actorApi(owner,campusRoute+'/preview',{seriesId:series.id,date}),200).review;
    const planned=check(await actorApi(owner,campusRoute+'/materialize',{seriesId:series.id,date,digest:reviewed.digest}),200);
    const legacy=check(await post('service','Legacy item',{date:next,time:'10:00',location:'Sensitive old location',handoff:'Sensitive note'}),201);
    const person=check(await post('volunteer','Sensitive roster name',{team:'Fixture',roleNotes:'Sensitive role notes'}),201);
    const peer=check(await post('volunteer','Synthetic peer',{team:'Fixture',roleNotes:''}),201);
    check(await link(staff,person.id),200);
    check(await link(second,peer.id),200);
    const patch=(id:string,expectedVersion:number,payload:Record<string,unknown>)=>
      app.inject({method:'PATCH',url:base+'/'+id,headers:headers(owner),payload:{expectedVersion,...payload}});
    async function assign(serviceId:string,title:string){
      const open=check(await post('coverage',title,{serviceId,volunteerId:'',assignment:'',handoff:'Sensitive handoff note'}),201);
      return check(await patch(open.id,open.version,{status:'assigned',data:{assignment:person.title,volunteerId:person.id}}),200);
    }
    const a=await assign(planned.serviceId,'Sensitive role fixture'),no=await assign(planned.serviceId,'Manager-only confirmation');
    const b=await assign(legacy.id,'No actual campus clock');
    check(await calendar(staff,a.id),404);
    check(await calendar(second,a.id),404);
    check(await calendar(outsider,a.id),404);
    check(await calendar(owner,a.id),404);
    assert.equal((await app.inject({method:'GET',url:self+'/calendar/'+a.id})).statusCode,401);
    check(await patch(no.id,no.version,{status:'confirmed'}),200);
    check(await calendar(staff,no.id),409);
    const assignments=check(await actorApi(staff,self),200).assignments as Array<{coverageId:string;serviceVersion:number}>;
    const serviceVersion=assignments.find(row=>row.coverageId===a.id)!.serviceVersion;
    const accept=(row:{id:string;version:number},version:number)=>actorApi(staff,self+'/respond',{
      coverageId:row.id,coverageVersion:row.version,serviceVersion:version,response:'accept',requestId:randomUUID(),
    });
    check(await accept(a,serviceVersion),200);
    check(await accept(b,legacy.version),200);
    check(await calendar(staff,b.id),409);
    const attached=await calendar(staff,a.id);
    assert.equal(attached.statusCode,200,attached.body);
    assert.match(String(attached.headers['content-type']),/^text\/calendar/);
    assert.equal(attached.headers['content-disposition'],'attachment; filename="church-volunteer-service.ics"');
    assert.equal(attached.headers['cache-control'],'no-store');
    assert.equal(attached.headers['x-content-type-options'],'nosniff');
    const utc=churchCivilInstants(date,'10:00','America/New_York')[0];
    const stamp=(id:number)=>new Date(id).toISOString().slice(0,19).replace(/[-:]/g,'')+'Z';
    assert.ok(attached.body.includes('DTSTART:'+stamp(utc)+'\r\n'));
    assert.ok(attached.body.includes('DTEND:'+stamp(utc+75*60_000)+'\r\n'));
    assert.match(attached.body,/UID:[a-f0-9]{40}@operatoros\.invalid/);
    assert.doesNotMatch(attached.body,/Sensitive|LOCATION|ATTENDEE|ORGANIZER|URL|DESCRIPTION|VALARM/);
    assert.equal(attached.body.includes(a.id),false);
    assert.equal((await calendar(staff,a.id)).body,attached.body);
    const blocked=check(await post('volunteer_blackout','Unavailable date',{volunteerId:person.id,from:date,through:date}),201);
    check(await calendar(staff,a.id),409);
    check(await patch(blocked.id,blocked.version,{status:'withdrawn'}),200);
    assert.equal((await calendar(staff,a.id)).body,attached.body);
    // A new account-link incarnation does not inherit the old exact acceptance/calendar.
    check(await link(staff,person.id,'revoke'),200);
    check(await link(staff,person.id),200);
    check(await calendar(staff,a.id),409);
    const changed=check(await patch(planned.serviceId,serviceVersion,{data:{durationMinutes:'90'}}),200);
    check(await calendar(staff,a.id),409);
    check(await patch(planned.serviceId,changed.version,{status:'cancelled'}),200);
    check(await calendar(staff,a.id),404);
    check(await link(staff,person.id,'revoke'),200);
    check(await calendar(staff,b.id),404);
    const rows=check(await list(),200).records as Array<{id:string;kind:string;status:string}>;
    assert.equal(rows.find(row=>row.id===a.id)?.status,'confirmed');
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
