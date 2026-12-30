import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyBoardMinutesSchema,verifyPropertyBoardMinutesSchema} from '../../src/lib/industry/property-board-minutes.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/board-minutes';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA board minutes preserve signed history across independent review and explicit supersession', async ()=>{
  await ensureSchemaReady();
  const dbTarget=new URL(databasePool.options.connectionString ?? '');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(dbTarget.hostname));
  assert.ok(!dbTarget.search && !dbTarget.hash && /(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(dbTarget.pathname.slice(1)));
  const safety=await databasePool.query<{safe:boolean}>(`
    SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe
  `,[dbTarget.pathname.slice(1)]);
  assert.equal(safety.rows[0]?.safe,true);
  await applyPropertyCasesSchema(databasePool);
  await applyPropertyBoardMinutesSchema(databasePool);
  await applyPropertyBoardMinutesSchema(databasePool);
  await verifyPropertyBoardMinutesSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<5;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor].map(user=>({
      tenantId:tenant,userId:user.id,role:user===reviewer?'admin' as const:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor].map(user=>({
      tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:'user' as const,
    })));
    const [unit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-1'},
    }).returning();
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerModuleShellRoutes}=await import('../../src/routes/module-shell-routes.js');
    app=Fastify();
    await app.register(cookie);
    await registerModuleShellRoutes(app);
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restriction=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restriction.statusCode,200,restriction.body);
    const [agendaWork]=await db.insert(moduleWorkflowItems).values({tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:maintenance',title:'Synthetic open work',status:'reported',
      data:{unitId:unit.id,category:'grounds',priority:'standard',description:'Synthetic private operational detail not copied into agenda',dueDate:'2026-12-30',assignee:null,scheduledDate:null,resolution:null,reviewNote:null}}).returning();
    assert.equal((await call('GET','/maintenance-agenda-sources',vendor)).statusCode,403);
    const agendaSources=await call('GET','/maintenance-agenda-sources',manager);assert.equal(agendaSources.statusCode,200,agendaSources.body);
    const agendaSource=agendaSources.json().works.find((row:any)=>row.workId===agendaWork.id);assert.equal(agendaSource.unitVersion,unit.version);assert.ok(agendaSource.topic.includes(agendaWork.id));
    assert.ok(!agendaSources.body.includes('Synthetic private operational detail not copied into agenda'));
    const agendaRequest={works:[{workId:agendaWork.id,workVersion:agendaWork.version,unitId:unit.id,unitVersion:unit.version}]};
    assert.equal((await call('PUT','/maintenance-agenda-preview',manager,{works:[{...agendaRequest.works[0],workVersion:99}]})).statusCode,409);
    assert.equal((await call('PUT','/maintenance-agenda-preview',vendor,agendaRequest)).statusCode,403);
    const agendaPreview=await call('PUT','/maintenance-agenda-preview',manager,agendaRequest);assert.equal(agendaPreview.statusCode,200,agendaPreview.body);assert.deepEqual(agendaPreview.json().works,[agendaSource]);
    assert.equal((await call('GET','',manager)).json().meetings.length,0);
    const id=randomUUID(),firstId=randomUUID(),path='/'+id;
    const item={id:randomUUID(),topic:'Exterior rail maintenance',minutes:'The group discussed the exterior rails.',decision:'recorded',
      action:{ownerId:reviewer.id,description:'Obtain a maintenance scope for the exterior rails.',dueOn:'2026-12-20'}};
    const first={meetingOn:'2026-12-11',title:'Synthetic board operating review',expectedRevision:null,correctionReason:null,items:[item]};
    const write=(draftId:string,user:FixtureUser,body:Record<string,unknown>)=>call('PUT',path+'/drafts/'+draftId,user,body);
    assert.equal((await write(firstId,vendor,first)).statusCode,403);
    assert.equal((await call('GET','/action-owners',vendor)).statusCode,403);
    const options=await call('GET','/action-owners',manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().owners.map((person:{id:string})=>person.id).sort(),[manager.id,reviewer.id].sort());
    assert.ok(options.json().owners.every((person:Record<string,unknown>)=>Object.keys(person).sort().join(',')==='id,name'));
    assert.equal((await write(firstId,manager,{...first,items:[{...item,action:{...item.action,ownerId:vendor.id}}]})).statusCode,409);
    const opened=await write(firstId,manager,first);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual((await write(firstId,manager,first)).json(),opened.json());
    const review=(number:number,digest:string,user:FixtureUser)=>call('PUT',path+'/revisions/'+number+'/sign',user,{digest,historicalRecordConfirmed:true});
    assert.equal((await review(1,opened.json().digest,manager)).statusCode,409);
    assert.equal((await call('GET',path,reviewer)).json().canSign,true);
    assert.equal((await call('GET',path,manager)).json().canSign,false);
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const edits=await Promise.all(['Draft review note for scope.', 'Second draft review wording.'].map(minutes=>
      write(randomUUID(),manager,{...first,expectedRevision:1,items:[{...item,minutes}]})));
    assert.deepEqual(edits.map(r=>r.statusCode).sort(),[201,409],edits.map(r=>r.body).join('\n'));
    const next=edits.find(r=>r.statusCode===201)!.json();
    assert.equal((await review(1,opened.json().digest,reviewer)).statusCode,409);
    assert.equal((await review(2,'0'.repeat(64),reviewer)).statusCode,409);
    const signers=await Promise.all([1,2].map(()=>review(2,next.digest,reviewer)));
    assert.ok(signers.every(r=>r.statusCode===200),signers.map(r=>r.body).join('\n'));
    assert.deepEqual(signers[0].json(),signers[1].json());
    assert.ok(signers[0].json().signedAt);
    const proof=signers[0].json();
    assert.equal((await write(randomUUID(),manager,{...first,expectedRevision:2})).statusCode,409);
    const revised=await write(randomUUID(),manager,{...first,expectedRevision:2,
      correctionReason:'Corrected the discussion summary.',items:[{...item,minutes:'Corrected historical summary of the discussion.'}]});
    assert.equal(revised.statusCode,201,revised.body);
    assert.equal(revised.json().supersedesRevision,2);
    const correction=await review(3,revised.json().digest,reviewer);
    assert.equal(correction.statusCode,200,correction.body);
    assert.equal(correction.json().supersedesRevision,2);
    assert.deepEqual((await call('GET',path+'/revisions/2',manager)).json(),proof);
    assert.equal((await call('GET',path,manager)).json().history.length,3);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_board_meetings','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
