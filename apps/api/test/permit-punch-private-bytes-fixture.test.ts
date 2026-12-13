import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db.js';
import { activityFeed, moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../src/schema.js';
import { cleanupModule,cleanupUser,createTestModule,createTestUser,ensureSchemaReady } from './_setup.js';
import {assertDisposablePunchBytes,createDisposablePunchBytes,registerDisposablePunchBytes} from './_permit-punch-bytes-fixture.js';
import { registerConstructionCloseoutRoutes } from '../src/routes/construction-closeout-routes.js';

test('signed private punch PNG has exact current-version assignment scope and a disposable byte round trip',async()=>{
  assertDisposablePunchBytes();
  await ensureSchemaReady();
  const fixture=await createDisposablePunchBytes();
  const fastify=(await import('fastify')).default;
  const cookie=(await import('@fastify/cookie')).default;
  const {signToken}=await import('../src/lib/auth.js');
  const {registerIndustryOperationsRoutes}=await import('../src/routes/industry-operations-routes.js');
  const app=fastify();
  type Actor=Awaited<ReturnType<typeof createTestUser>>;
  const actors:Actor[]=[];
  const memberships:{tenantId:string;userId:string}[]=[];
  let fixtureModule:Awaited<ReturnType<typeof createTestModule>>|undefined;
  const base='/v1/modules/permit-warranty';
  const auth=(u:Actor)=>({
    authorization:'Bearer '+signToken({userId:u.id,email:u.email,role:u.role,tokenVersion:u.tokenVersion,sessionType:'platform'}),
    'x-tenant-id':u.currentTenantId,
  });
  const call=(u:Actor,method:'GET'|'POST'|'PATCH',path:string,payload?:Record<string,unknown>)=>
    app.inject({method,url:base+path,headers:auth(u),payload});
  const expectStatus=(r:Awaited<ReturnType<typeof call>>,status:number)=>{
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  try{
    const owner=await createTestUser();actors.push(owner);
    const other=await createTestUser();actors.push(other);
    const staffAccount=await createTestUser();actors.push(staffAccount);
    const staff={...staffAccount,currentTenantId:owner.currentTenantId};
    const unrelatedAccount=await createTestUser();actors.push(unrelatedAccount);
    const unassigned={...unrelatedAccount,currentTenantId:owner.currentTenantId};
    memberships.push({tenantId:owner.currentTenantId,userId:staff.id},{tenantId:owner.currentTenantId,userId:unassigned.id});
    fixtureModule=await createTestModule('permit-warranty');
    await db.insert(tenantModules).values([owner,other].map(u=>({
      tenantId:u.currentTenantId,moduleId:fixtureModule!.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUsers).values(memberships.map(m=>({...m,role:'member' as const})));
    await db.insert(tenantUserModuleAccess).values(memberships.map(m=>({...m,moduleId:fixtureModule!.id,accessLevel:'user' as const})));
    await app.register(cookie);
    await registerIndustryOperationsRoutes(app);
    // The root registration passes its existing effective manager resolver.
    if(!app.hasRoute({method:'POST',url:base+'/projects/:projectId/closeout-packets'})){
      registerConstructionCloseoutRoutes(app,(raw:unknown)=>{
        const request=raw as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
        return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
          ['owner','admin'].includes(request.tenantContext?.role??''));
      });
    }
    let state:'clean'|'unavailable'|'hold'='clean',entered:(()=>void)|undefined,release:(()=>void)|undefined,scans=0;
    registerDisposablePunchBytes(app,fixture,(r)=>{
      const request=r as {tenantModuleAccessLevel?:string;tenantContext?:{role:string}};
      return request.tenantModuleAccessLevel==='manager'||(request.tenantModuleAccessLevel==='user'&&
        ['owner','admin'].includes(request.tenantContext?.role??''));
    },async ()=>{
      scans++;
      if(state==='hold'){entered?.();await new Promise<void>(done=>{release=done;});return 'clean';}
      return state;
    });
    await app.ready();
    const add=(u:Actor,kind:string,title:string,data:Record<string,string>)=>call(u,'POST','/industry-operations',{kind,title,data});
    const data={site:'Synthetic punch location',owner:'Example contractor',targetDate:'2026-12-23'};
    const project=expectStatus(await add(owner,'project','Synthetic punch job',data),201);
    const neighboring=expectStatus(await add(owner,'project','Second synthetic job',data),201);
    const buildInspection=async (projectId:string)=>{
      const permit=expectStatus(await add(owner,'permit','Synthetic permit',{projectId,authority:'Synthetic jurisdiction',number:'',nextDate:'2026-12-02',note:''}),201);
      const patch=(id:string,version:number,status:string,fields:Record<string,string>={})=>
        call(owner,'PATCH','/industry-operations/'+id,{expectedVersion:version,status,data:fields});
      const sent=expectStatus(await patch(permit.id,permit.version,'submitted'),200);
      expectStatus(await patch(permit.id,sent.version,'issued',{number:'SYN-23'}),200);
      const inspection=expectStatus(await add(owner,'inspection','Synthetic inspection',{permitId:permit.id,date:'2026-12-02',inspector:'',result:''}),201);
      expectStatus(await patch(inspection.id,inspection.version,'passed',{result:'Synthetic pass'}),200);
      return inspection.id as string;
    };
    const inspectionId=await buildInspection(project.id);
    const adjacentId=await buildInspection(neighboring.id);
    const signoff=expectStatus(await add(owner,'closeout','Signed turnover',{projectId:project.id,due:'2026-12-20',signedBy:'',note:'SYN'}),201);
    expectStatus(await call(owner,'PATCH','/industry-operations/'+signoff.id,{status:'signed',expectedVersion:1,data:{signedBy:'Synthetic manager'}}),200);
    const reviewPath='/projects/'+project.id+'/closeout-packets/review';
    expectStatus(await call(owner,'GET',reviewPath),200);
    const evidence=(u:Actor,visit:string,ref:string,observed='2026-12-03')=>add(u,'inspection_evidence',ref,{inspectionId:visit,
      observed,category:'report_reference',observation:'Synthetic bracket record',reference:ref});
    const before=expectStatus(await evidence(owner,inspectionId,'SYN-BEFORE'),201);
    const adjacent=expectStatus(await evidence(staff,adjacentId,'SYN-OTHER-JOB'),201);
    const punch='/projects/'+project.id+'/punch-list';
    const input={requestId:randomUUID(),title:'Secure control bracket',location:'North hall · room 15',trade:'Electrical',
      assigneeId:staff.id,beforeEvidenceId:before.id,instructions:'Tighten bracket and record the after work.'};

    const opened=expectStatus(await call(owner,'POST',punch,input),201).record;
    const second=expectStatus(await call(owner,'POST',punch,{...input,requestId:randomUUID(),title:'Synthetic separate punch',location:'South room'}),201).record;
    const neighborPunch=expectStatus(await call(owner,'POST','/projects/'+neighboring.id+'/punch-list',
      {...input,requestId:randomUUID(),title:'Synthetic other job work',beforeEvidenceId:adjacent.id}),201).record;
    const scope=(job:string,work:string)=>'/projects/'+job+'/punch-list/'+work+'/disposable-byte-proof';
    const endpoint=scope(project.id,opened.id),foreign=scope(neighboring.id,neighborPunch.id),wrong=scope(neighboring.id,opened.id);
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC','base64'),secondPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYWUDAAAgABC75asMAAAAAElFTkSuQmCC','base64');
    const meta=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADnRFWHR0ZXN0AHN5bnRoZXRpY2Gk3AAAAAAMSURBVHicY2BkYgYAAA4AB9dv5HgAAAAASUVORK5CYII=','base64');
    const dataFor=(source:Buffer,expectedVersion:number=opened.version)=>({expectedVersion,mime:'image/png',contentBase64:source.toString('base64'),
      sha256:createHash('sha256').update(source).digest('hex')});
    expectStatus(await call(staff,'GET',endpoint+'?expectedVersion='+opened.version),200);
    expectStatus(await call(other,'POST',endpoint,dataFor(bytes)),404);
    expectStatus(await call(unassigned,'POST',endpoint,dataFor(bytes)),404);
    expectStatus(await call(owner,'POST',endpoint,dataFor(bytes)),403);
    expectStatus(await call(staff,'POST',wrong,dataFor(bytes)),404);
    expectStatus(await call(staff,'POST',endpoint,{...dataFor(bytes),mime:'image/svg+xml'}),400);
    expectStatus(await call(staff,'POST',endpoint,dataFor(meta)),400);
    expectStatus(await call(staff,'POST',endpoint,{...dataFor(bytes),sha256:'0'.repeat(64)}),409);
    assert.equal(scans,0);
    state='unavailable';
    expectStatus(await call(staff,'POST',endpoint,dataFor(bytes)),503);
    assert.deepEqual(expectStatus(await call(owner,'GET',endpoint+'?expectedVersion='+opened.version),200).files,[]);
    state='clean';
    const repeat=await Promise.all([call(staff,'POST',endpoint,dataFor(bytes)),call(staff,'POST',endpoint,dataFor(bytes))]);
    assert.deepEqual(repeat.map(r=>r.statusCode).sort(),[200,201],repeat.map(r=>r.body).join(' / '));
    const saved=repeat[0].json().file;
    assert.deepEqual(saved,repeat[1].json().file);
    assert.deepEqual(Object.keys(saved).sort(),['id','mime','sha256','sizeBytes']);
    expectStatus(await call(staff,'POST',endpoint,dataFor(secondPng)),409);
    const path=endpoint+'/'+saved.id+'/content?expectedVersion='+opened.version;
    expectStatus(await call(other,'GET',path),404);
    expectStatus(await call(unassigned,'GET',path),404);
    expectStatus(await call(staff,'GET',foreign+'/'+saved.id+'/content?expectedVersion='+neighborPunch.version),404);
    for(const actor of [staff,owner]){
      const downloaded=await call(actor,'GET',path);
      assert.equal(downloaded.statusCode,200,downloaded.body);
      assert.deepEqual(downloaded.rawPayload,bytes);
      assert.equal(downloaded.headers['cache-control'],'private, no-store');
      assert.equal(downloaded.headers['content-disposition'],'attachment; filename="permit-punch-proof.png"');
      assert.equal(downloaded.headers['x-content-type-options'],'nosniff');
      assert.equal(downloaded.headers['x-evidence-sha256'],dataFor(bytes).sha256);
    }
    const proof=expectStatus(await evidence(staff,inspectionId,'SYN-AFTER','2026-12-04'),201);
    const moved=expectStatus(await call(staff,'PATCH',punch+'/'+opened.id,{action:'submit',expectedVersion:opened.version,afterEvidenceId:proof.id}),200).record;
    expectStatus(await call(owner,'GET',path),409);
    expectStatus(await call(owner,'GET',endpoint+'/'+saved.id+'/content?expectedVersion='+moved.version),404);
    state='hold';
    const scanning=new Promise<void>(resolve=>{entered=resolve;});
    const secondPath=scope(project.id,second.id);
    const pending=Promise.resolve(call(staff,'POST',secondPath,dataFor(secondPng,second.version)));
    await scanning;
    try{
      const after=expectStatus(await evidence(staff,inspectionId,'SYN-AFTER-CURRENT','2026-12-05'),201);
      expectStatus(await call(staff,'PATCH',punch+'/'+second.id,{action:'submit',expectedVersion:second.version,afterEvidenceId:after.id}),200);
    }finally{release?.();}
    expectStatus(await pending,409);
    assert.equal(await fixture.count(),1);
  }finally{
    await app.close();
    await fixture.dispose();
    for(const membership of memberships){
      await db.delete(tenantUserModuleAccess).where(and(eq(tenantUserModuleAccess.tenantId,membership.tenantId),eq(tenantUserModuleAccess.userId,membership.userId)));
      await db.delete(tenantUsers).where(and(eq(tenantUsers.tenantId,membership.tenantId),eq(tenantUsers.userId,membership.userId)));
    }
    const ids=actors.map(u=>u.currentTenantId);
    if(ids.length){
      await db.delete(activityFeed).where(inArray(activityFeed.tenantId,ids));
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,ids));
      await db.delete(tenantModules).where(inArray(tenantModules.tenantId,ids));
    }
    for(const user of [...actors].reverse())await cleanupUser(user.id);
    if(fixtureModule)await cleanupModule(fixtureModule.id);
  }
});
