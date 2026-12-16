import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyBudgetPlanSchema,verifyPropertyBudgetPlanSchema} from '../../src/lib/industry/property-budget-plan.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/governance-budget';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA governance budget freezes exact operating/reserve plans for separate review without actuals', async ()=>{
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
  await applyPropertyBudgetPlanSchema(databasePool);
  await applyPropertyBudgetPlanSchema(databasePool);
  await verifyPropertyBudgetPlanSchema(databasePool);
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
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_GOVERNANCE_BUDGET_ENABLED:'1'});
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restrict=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restrict.statusCode,200,restrict.body);
    const enabled=await call('GET','/access',manager);
    assert.deepEqual(enabled.json(),{enabled:true});
    assert.equal(enabled.headers['cache-control'],'no-store');
    assert.equal((await call('GET','/access',vendor)).statusCode,403);
    const {mountPropertyBudgetPlanIfEnabled}=await import('../../src/lib/industry/property-budget-plan-integration.js');
    const disabled=Fastify();
    try{
      assert.equal(await mountPropertyBudgetPlanIfEnabled(disabled,{}),'disabled');
      assert.equal((await disabled.inject({method:'GET',url:base+'/access'})).statusCode,404);
    }finally{await disabled.close();}

    const id=randomUUID(),firstId=randomUUID(),path='/'+id;
    const items=[
      {id:randomUUID(),fund:'operating',direction:'planned_inflow',category:'Annual internal plan',cents:120001,assumption:null},
      {id:randomUUID(),fund:'operating',direction:'planned_use',category:'Grounds maintenance',cents:68512,assumption:'Synthetic assumption.'},
      {id:randomUUID(),fund:'reserve',direction:'planned_use',category:'Gate refurbishment',cents:9002,assumption:null},
    ];
    const body={title:'Synthetic governance plan',startsOn:'2027-01-01',endsOn:'2027-12-31',expectedRevision:null,revisionReason:null,
      planningOnlyConfirmed:true,items};
    const submit=(draftId:string,user:FixtureUser,payload:Record<string,unknown>)=>call('PUT',path+'/drafts/'+draftId,user,payload);
    const approve=(version:number,user:FixtureUser,digest:string)=>call('PUT',path+'/revisions/'+version+'/approve',user,{digest,planningOnlyConfirmed:true});
    assert.equal((await submit(firstId,vendor,body)).statusCode,403);
    assert.equal((await submit(firstId,manager,{...body,actualCents:500})).statusCode,400);
    assert.equal((await submit(firstId,manager,{...body,items:items.slice(0,2)})).statusCode,400);
    assert.equal((await submit(firstId,manager,{...body,items:[...items.slice(0,2),{...items[2],cents:1.5}]})).statusCode,400);
    assert.equal((await submit(firstId,manager,{...body,endsOn:'2028-12-31'})).statusCode,400);
    const opened=await submit(firstId,manager,body);
    assert.equal(opened.statusCode,201,opened.body);
    assert.equal(opened.headers['cache-control'],'no-store');
    assert.deepEqual(opened.json().planned,{operating:{plannedInflowCents:120001,plannedUseCents:68512},
      reserve:{plannedInflowCents:0,plannedUseCents:9002}});
    assert.equal(opened.json().actual,undefined);
    assert.deepEqual((await submit(firstId,manager,body)).json(),opened.json());
    assert.equal((await approve(1,manager,opened.json().digest)).statusCode,409);
    assert.equal((await call('GET',path,vendor)).statusCode,403);
    assert.equal((await call('GET',path,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const edits=await Promise.all([9500,9600].map(cents=>submit(randomUUID(),manager,{
      ...body,expectedRevision:1,revisionReason:'Refined the synthetic reserve assumption.',items:[...items.slice(0,2),{...items[2],cents}],
    })));
    assert.deepEqual(edits.map(r=>r.statusCode).sort(),[201,409],edits.map(r=>r.body).join('\n'));
    const current=edits.find(r=>r.statusCode===201)!.json();
    assert.equal((await approve(1,reviewer,opened.json().digest)).statusCode,409);
    assert.equal((await approve(2,reviewer,'0'.repeat(64))).statusCode,409);
    const sealed=await Promise.all([1,2].map(()=>approve(2,reviewer,current.digest)));
    assert.ok(sealed.every(r=>r.statusCode===200),sealed.map(r=>r.body).join('\n'));
    assert.deepEqual(sealed[0].json(),sealed[1].json());
    assert.match(sealed[0].json().approvalHash,/^[a-f0-9]{64}$/);
    const third=await submit(randomUUID(),manager,{...body,expectedRevision:2,
      revisionReason:'Revise the synthetic planned allocation.',items:[...items.slice(0,2),{...items[2],cents:9750}]});
    assert.equal(third.statusCode,201,third.body);
    assert.equal(third.json().supersedesRevision,2);
    assert.equal((await approve(3,reviewer,third.json().digest)).statusCode,200);
    assert.deepEqual((await call('GET',path+'/revisions/2',manager)).json(),sealed[0].json());
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_governance_budget_plans','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
