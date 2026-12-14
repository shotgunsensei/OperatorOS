import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyMaintenanceHandoffSchema,verifyPropertyMaintenanceHandoffSchema} from '../../src/lib/industry/property-maintenance-handoff.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/maintenance-handoffs';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('Maintenance handoff pins reviewed resident receipt and accepts or supersedes officer evidence', async ()=>{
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
  await applyPropertyMaintenanceHandoffSchema(databasePool);
  await applyPropertyMaintenanceHandoffSchema(databasePool);
  await verifyPropertyMaintenanceHandoffSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,alternate]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,alternate].map(user=>({
      tenantId:tenant,userId:user.id,role:user===vendor||user===resident?'member' as const:'admin' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,alternate].map(user=>({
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
    const disabled=Fastify();
    try {
      const {mountPropertyMaintenanceHandoffIfEnabled}=await import('../../src/lib/industry/property-maintenance-handoff-integration.js');
      assert.equal(await mountPropertyMaintenanceHandoffIfEnabled(disabled,{}),'disabled');
      const absent=await disabled.inject({url:base+'/access'});
      assert.equal(absent.statusCode,404,absent.body);
    } finally { await disabled.close(); }
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_MAINTENANCE_HANDOFF_ENABLED:'1'});
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const concern='/v1/modules/'+slug+'/private-cases';
    const sourceCall=(method:'GET'|'PUT'|'PATCH',path:string,user:FixtureUser,payload?:Record<string,unknown>)=>
      api.inject({method,url:concern+path,payload,headers:signed(user)});
    const restrict=await sourceCall('PUT','/portal-only/'+vendor.id,manager,{});
    const grant=await sourceCall('PUT','/residency/'+unit.id+'/'+resident.id,manager,{active:true});
    assert.equal(restrict.statusCode,200,restrict.body);
    assert.equal(grant.statusCode,200,grant.body);
    assert.deepEqual((await call('GET','/access',manager)).json(),{enabled:true});
    assert.equal((await call('GET','/access',vendor)).statusCode,403);
    const caseId=randomUUID(),casePath='/'+caseId;
    const privateSummary='Private concern body that must not enter the maintenance desk.';
    const boardNote='Private board evidence that must not enter the maintenance desk.';
    const intake=await sourceCall('PUT',casePath,resident,{unitId:unit.id,description:privateSummary});
    assert.equal(intake.statusCode,201,intake.body);
    assert.deepEqual((await call('GET','',manager)).json().sources,[]);
    const assigned=await sourceCall('PUT',casePath+'/reviewer',manager,{expectedVersion:1,reviewerId:reviewer.id});
    assert.equal(assigned.statusCode,200,assigned.body);
    const update=async(expectedVersion:number)=>sourceCall('PATCH',casePath+'/review',reviewer,{expectedVersion,status:'under_review',
      residentUpdate:'Internal review underway',internalNote:boardNote});
    const reviewed=await update(2);
    assert.equal(reviewed.statusCode,200,reviewed.body);
    const options=await call('GET','',manager);
    assert.equal(options.statusCode,200,options.body);
    const [source]=options.json().sources;
    assert.equal(source.id,caseId);
    assert.equal(source.version,3);
    assert.ok(!options.body.includes(privateSummary)&&!options.body.includes(boardNote));
    const id=randomUUID(),path='/'+id;
    const body={caseId,sourceVersion:3,sourceDigest:source.digest,replacesId:null,title:'Synthetic exterior gate handoff',scope:'Inspect the shared exterior latch.',
      dueOn:'2026-12-01',assigneeId:alternate.id,sourceConfirmed:true};
    assert.equal((await call('PUT',path,manager,{...body,sourceConfirmed:false})).statusCode,400);
    assert.equal((await call('PUT',path,manager,{...body,assigneeId:manager.id})).statusCode,409);
    assert.equal((await call('PUT',path,manager,{...body,assigneeId:vendor.id})).statusCode,409);
    const simultaneous=await Promise.all([1,2].map(()=>call('PUT',path,manager,body)));
    assert.deepEqual(simultaneous.map(item=>item.statusCode).sort(),[200,201],simultaneous.map(item=>item.body).join('\n'));
    const opened=simultaneous.find(item=>item.statusCode===201)!;
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT',path,manager,body)).json(),opened.json());
    assert.equal((await call('PUT','/'+randomUUID(),manager,body)).statusCode,409);
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,resident)).statusCode,403);
    assert.equal((await call('GET',path,reviewer)).statusCode,404);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const assignedQueue=(await call('GET','',alternate)).json();
    assert.equal(assignedQueue.queue[0].timing,'overdue');
    assert.equal(assignedQueue.queue[0].scope,undefined);
    const work={reference:'SYNTHETIC-WORK-1',note:'The fictional service notes were retained.'};
    assert.equal((await call('PUT',path+'/evidence',manager,work)).statusCode,404);
    const evidence=await call('PUT',path+'/evidence',alternate,work);
    assert.equal(evidence.statusCode,200,evidence.body);
    assert.deepEqual((await call('PUT',path+'/evidence',alternate,work)).json(),evidence.json());
    assert.equal((await call('PUT',path+'/evidence',alternate,{...work,note:'Attempt to change first recorded evidence.'})).statusCode,409);
    const reviewedAgain=await update(3);
    assert.equal(reviewedAgain.statusCode,200,reviewedAgain.body);
    const acceptance={snapshotDigest:evidence.json().snapshotDigest,outcome:'accepted',reason:'Reviewed the fictional retained evidence.',internalOnlyConfirmed:true};
    assert.equal((await call('PUT',path+'/finish',manager,acceptance)).statusCode,409);
    const superseded=await call('PUT',path+'/finish',manager,{...acceptance,outcome:'superseded',reason:'The source concern was revised after assignment.'});
    assert.equal(superseded.statusCode,200,superseded.body);
    assert.equal(superseded.json().evidenceRef,work.reference);
    const [fresh]=(await call('GET','',manager)).json().sources;
    assert.equal(fresh.version,4);
    const nextId=randomUUID(),next='/'+nextId;
    const replacement={...body,sourceVersion:fresh.version,sourceDigest:fresh.digest,replacesId:id};
    const replaced=await call('PUT',next,manager,replacement);
    assert.equal(replaced.statusCode,201,replaced.body);
    assert.equal((await call('PUT','/'+randomUUID(),manager,replacement)).statusCode,409);
    const revised=await call('PUT',next+'/evidence',alternate,{...work,reference:'SYNTHETIC-WORK-2'});
    assert.equal(revised.statusCode,200,revised.body);
    const finish={...acceptance,snapshotDigest:revised.json().snapshotDigest};
    assert.equal((await call('PUT',next+'/finish',alternate,finish)).statusCode,404);
    const accepted=await Promise.all([1,2].map(()=>call('PUT',next+'/finish',manager,finish)));
    assert.ok(accepted.every(r=>r.statusCode===200),accepted.map(r=>r.body).join('\n'));
    assert.deepEqual(accepted[0].json(),accepted[1].json());
    assert.match(accepted[0].json().outcomeHash,/^[a-f0-9]{64}$/);
    assert.equal(accepted[0].json().state,'accepted');
    assert.ok(!accepted[0].body.includes(privateSummary)&&!accepted[0].body.includes(boardNote));
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_maintenance_handoffs','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
