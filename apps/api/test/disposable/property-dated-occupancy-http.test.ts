import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyDatedOccupancySchema} from '../../src/lib/industry/property-dated-occupancy.js';
import {registerPropertyDatedOccupancyRoutes} from '../../src/routes/property-dated-occupancy-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/synthetic-dated-occupancy';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed synthetic occupancy holds exact same-unit dates, independent review and immutable corrections', async ()=>{
  const dbTarget=new URL(databasePool.options.connectionString ?? '');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(dbTarget.hostname));
  assert.ok(!dbTarget.search && !dbTarget.hash && /(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(dbTarget.pathname.slice(1)));
  const safety=await databasePool.query<{safe:boolean}>(`
    SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8' OR inet_server_addr()='::1') AS safe
  `,[dbTarget.pathname.slice(1)]);
  assert.equal(safety.rows[0]?.safe,true);
  await ensureSchemaReady();
  await applyPropertyCasesSchema(databasePool);
  await applyPropertyDatedOccupancySchema(databasePool);
  await applyPropertyDatedOccupancySchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,poster]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,poster].map(user=>({
      tenantId:tenant,userId:user.id,role:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,poster].map(user=>({
      tenantId:tenant,userId:user.id,moduleId:module.id,accessLevel:user===vendor?'user' as const:'manager' as const,
    })));
    const Fastify=(await import('fastify')).default;
    const cookie=(await import('@fastify/cookie')).default;
    const {signToken}=await import('../../src/lib/auth.js');
    const {registerPropertyCaseRoutes}=await import('../../src/routes/property-case-routes.js');
    app=Fastify();
    await app.register(cookie);
    registerPropertyCaseRoutes(app);
    assert.equal(await registerPropertyDatedOccupancyRoutes(app),'disabled');
    assert.equal(await registerPropertyDatedOccupancyRoutes(app,{syntheticTraining:true}),'registered');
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


    const [unit,other]=await db.insert(moduleWorkflowItems).values(['OCC-UNIT-1','OCC-UNIT-2'].map(unitCode=>({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Fixture managed unit',
      status:'active',data:{propertyName:'Fixture property',unitCode},
    }))).returning();
    const portal=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/residency/'+unit.id+'/'+resident.id,
      headers:signed(manager),payload:{active:true}});
    assert.equal(portal.statusCode,200,portal.body);
    const unitPath='/'+unit.id;
    const readAsOf=(date:string,user=manager)=>call('GET',unitPath+'?asOf='+date,user);
    assert.deepEqual((await readAsOf('2025-05-01')).json().records,[]);
    assert.equal((await readAsOf('2025-05-01',resident)).statusCode,403);
    assert.equal((await readAsOf('2025-05-01',vendor)).statusCode,403);
    assert.equal((await call('GET',unitPath+'?asOf=2025-05-01',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const details={occupantToken:'FIX-PERSON-ALPHA1',sourceToken:'FIX-SOURCE-ALPHA1',startOn:'2025-04-01',endBefore:'2025-06-01',
      expectedPriorHash:null,changeKind:'initial',syntheticSourceAttested:true};
    const track=randomUUID(),otherTrack=randomUUID();
    const event=(trackId:string,id=randomUUID())=>unitPath+'/tracks/'+trackId+'/events/'+id;
    const write=(path:string,body:Record<string,unknown>,user=manager)=>call('PUT',path,user,body);
    const approve=(path:string,proposalHash:string,user=reviewer)=>write(path+'/review',{proposalHash,independentlyCheckedSyntheticSource:true},user);
    assert.equal((await write(event(track),{...details,occupantToken:resident.id})).statusCode,400);
    assert.equal((await write(event(track),{...details,endBefore:details.startOn})).statusCode,409);
    const exact=event(track);
    const concurrent=await Promise.all([write(exact,details),write(exact,details)]);
    assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,201],concurrent.map(r=>r.body).join('\n'));
    assert.deepEqual(concurrent[0].json(),concurrent[1].json());
    assert.deepEqual((await readAsOf('2025-05-01')).json().records,[]);
    const source=concurrent[0].json();
    assert.equal((await approve(exact,source.proposalHash,manager)).statusCode,403);
    assert.equal((await approve(exact,'0'.repeat(64))).statusCode,409);
    const signedFirst=await approve(exact,source.proposalHash);
    assert.equal(signedFirst.statusCode,200,signedFirst.body);
    assert.deepEqual((await approve(exact,source.proposalHash)).json(),signedFirst.json());
    assert.equal((await readAsOf('2025-04-01')).json().records.length,1);
    assert.equal((await readAsOf('2025-06-01')).json().records.length,0);
    const coOcc=event(otherTrack);
    const proposedCo=await write(coOcc,{...details,occupantToken:'FIX-PERSON-BRAVO1',sourceToken:'FIX-SOURCE-BRAVO1'});
    assert.equal(proposedCo.statusCode,201,proposedCo.body);
    assert.equal((await approve(coOcc,proposedCo.json().proposalHash)).statusCode,200);
    assert.equal((await readAsOf('2025-05-01')).json().records.length,2);
    const overlap=event(randomUUID());
    const competing=await write(overlap,{...details,sourceToken:'FIX-SOURCE-OVERLAP'});
    assert.equal(competing.statusCode,201,competing.body);
    assert.equal((await approve(overlap,competing.json().proposalHash)).statusCode,409);
    const adjacent=event(randomUUID());
    const touches=await write(adjacent,{...details,startOn:'2025-06-01',endBefore:'2025-07-01',sourceToken:'FIX-SOURCE-ADJACENT'});
    assert.equal(touches.statusCode,201,touches.body);
    assert.equal((await approve(adjacent,touches.json().proposalHash)).statusCode,200);
    const correction=event(track),edit={...details,endBefore:'2025-05-01',sourceToken:'FIX-SOURCE-CORRECTION',
      expectedPriorHash:signedFirst.json().approvalHash,changeKind:'date-correction'};
    assert.equal((await write(correction,{...edit,expectedPriorHash:'f'.repeat(64)})).statusCode,409);
    const proposed=await write(correction,edit);
    assert.equal(proposed.statusCode,201,proposed.body);
    assert.equal((await readAsOf('2025-05-01')).json().records.length,2);
    assert.equal((await approve(correction,proposed.json().proposalHash)).statusCode,200);
    const corrected=await readAsOf('2025-05-01');
    assert.equal(corrected.json().records.length,1);
    assert.equal(corrected.json().records[0].occupantToken,'FIX-PERSON-BRAVO1');
    const history=(await call('GET',unitPath+'/tracks/'+track,manager)).json();
    assert.deepEqual(history.records.map((item:{version:number})=>item.version),[2,1]);
    assert.equal(history.records[1].approvalHash,signedFirst.json().approvalHash);
    assert.equal((await call('GET','/'+other.id+'/tracks/'+track,manager)).statusCode,404);
    const racePaths=[event(randomUUID()),event(randomUUID())];
    const raceSources=await Promise.all(racePaths.map((path,index)=>write(path,{...details,occupantToken:'FIX-PERSON-CHARLIE1',
      sourceToken:'FIX-SOURCE-RACE'+index,startOn:'2025-08-01',endBefore:'2025-09-01'})));
    assert.ok(raceSources.every(item=>item.statusCode===201),raceSources.map(item=>item.body).join('\n'));
    const witnesses=await Promise.all(racePaths.map((path,index)=>approve(path,raceSources[index].json().proposalHash,index===0?reviewer:poster)));
    assert.deepEqual(witnesses.map(item=>item.statusCode).sort(),[200,409],witnesses.map(item=>item.body).join('\n'));
    assert.ok(!corrected.body.includes(resident.id));
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1',[tenant])).rowCount,1);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_synthetic_occupancy_records','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
