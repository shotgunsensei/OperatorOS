import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyPreventiveSchema,verifyPropertyPreventiveSchema} from '../../src/lib/industry/property-preventive.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/preventive-maintenance';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('manager preventive schedule preserves completed observations and fixed due cadence', async ()=>{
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
  await applyPropertyPreventiveSchema(databasePool);
  await applyPropertyPreventiveSchema(databasePool);
  await verifyPropertyPreventiveSchema(databasePool);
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
      tenantId:tenant,userId:user.id,role:'member' as const,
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
    const {rows:[clock]}=await databasePool.query<{today:string}>("SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today");
    const epoch=Date.parse(clock.today+'T00:00:00Z');
    const days=(ago:number)=>new Date(epoch+ago*86_400_000).toISOString().slice(0,10);
    const id=randomUUID();
    const seed={unitId:unit.id,assetLabel:'Courtyard gate',checkScope:'Inspect the latch and record observed condition.',firstDue:days(-2),intervalDays:14};
    assert.equal((await call('PUT','/'+id,vendor,seed)).statusCode,403);
    assert.equal((await call('GET','',vendor)).statusCode,403);
    assert.equal((await call('PUT','/'+id,manager,{...seed,firstDue:'2026-02-30'})).statusCode,400);
    const created=await call('PUT','/'+id,manager,seed);
    assert.equal(created.statusCode,201,created.body);
    assert.equal(created.headers['cache-control'],'no-store');
    assert.equal((await call('PUT','/'+id,manager,seed)).statusCode,200);
    assert.equal((await call('PUT','/'+id,manager,{...seed,intervalDays:21})).statusCode,409);
    const queue=await call('GET','',manager);
    assert.equal(queue.json().plans[0].timing,'overdue');
    assert.deepEqual(queue.json().units,[{id:unit.id,name:'Synthetic property · TEST-1'}]);
    const completion={observation:'Observed clean operation and no loose latch hardware.'};
    const path='/'+id+'/completions/'+days(-2);
    assert.equal((await call('PUT',path,outsider,completion,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',path,vendor,completion)).statusCode,403);
    const [one,two]=await Promise.all([call('PUT',path,manager,completion),call('PUT',path,manager,completion)]);
    assert.deepEqual([one.statusCode,two.statusCode].sort(),[200,201],one.body+'\n'+two.body);
    assert.deepEqual(one.json(),two.json());
    assert.equal(one.json().plan.nextDue,days(12));
    assert.equal((await call('PUT',path,manager,{observation:'An attempt to overwrite observation.'})).statusCode,409);
    assert.equal((await call('PUT','/'+id+'/completions/'+days(12),manager,completion)).statusCode,409);
    const history=await call('GET','/'+id+'/completions',manager);
    assert.equal(history.statusCode,200,history.body);
    assert.deepEqual(history.json().checks,[one.json().check]);
    assert.equal((await call('GET','',manager)).json().plans[0].timing,'upcoming');
    const cohort={unitId:unit.id,plans:[{id:randomUUID(),assetLabel:'Pump A',checkScope:'Record pump current observed condition.',intervalDays:7,firstDue:days(2)},
      {id:randomUUID(),assetLabel:'Vent B',checkScope:'Record vent obstruction and operation.',intervalDays:30,firstDue:days(5)}],separateSchedulesConfirmed:true};
    assert.equal((await call('PUT','/schedule-cohort',vendor,cohort)).statusCode,403);
    assert.equal((await call('PUT','/schedule-cohort',outsider,cohort,outsider.currentTenantId)).statusCode,404);
    const [programA,programB]=await Promise.all([call('PUT','/schedule-cohort',manager,cohort),call('PUT','/schedule-cohort',manager,cohort)]);
    assert.deepEqual([programA.statusCode,programB.statusCode].sort(),[200,201],programA.body+programB.body);
    assert.deepEqual(programA.json().plans,programB.json().plans);
    assert.deepEqual(programA.json().plans.map((plan:any)=>[plan.id,plan.nextDue,plan.intervalDays]),cohort.plans.map(plan=>[plan.id,plan.firstDue,plan.intervalDays]));
    const changed={...cohort,plans:[cohort.plans[0],{...cohort.plans[1],id:randomUUID()}]};
    assert.equal((await call('PUT','/schedule-cohort',manager,changed)).statusCode,409);
    assert.equal((await call('PUT','/schedule-cohort',manager,{...cohort,plans:[cohort.plans[0],{...cohort.plans[1],intervalDays:31}]})).statusCode,409);
    assert.equal((await databasePool.query('SELECT 1 FROM hoa_preventive_plans WHERE tenant_id=$1 AND plan_id=$2',[tenant,changed.plans[1].id])).rows.length,0);
    assert.equal((await call('GET','/'+cohort.plans[0].id+'/completions',manager)).json().checks.length,0);
    const fieldPlans=[0,1,2,3].map(index=>({id:randomUUID(),unitId:unit.id,assetLabel:'Round asset '+index,checkScope:'Record separate observed physical condition.',intervalDays:10+index,firstDue:days(-2-index),dueOn:days(-2-index),observation:'Performed distinct field inspection '+index}));
    for(const {id:planId,dueOn:_due,observation:_obs,...body} of fieldPlans)assert.equal((await call('PUT','/'+planId,manager,body)).statusCode,201);
    const round={inspectionsPerformedConfirmed:true,items:fieldPlans.slice(0,2)};
    assert.equal((await call('PUT','/field-inspection-cohort',vendor,round)).statusCode,403);
    assert.equal((await call('PUT','/field-inspection-cohort',outsider,round,outsider.currentTenantId)).statusCode,404);
    await databasePool.query(`INSERT INTO hoa_preventive_work_order_receipts(tenant_id,plan_id,due_on,unit_key,work_key,source_digest,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7)`,[tenant,fieldPlans[2].id,fieldPlans[2].dueOn,unit.id,randomUUID(),'a'.repeat(64),manager.id]);
    assert.equal((await call('PUT','/field-inspection-cohort',manager,{...round,items:fieldPlans.slice(2)})).statusCode,409);
    assert.equal((await call('GET','/'+fieldPlans[3].id+'/completions',manager)).json().checks.length,0);
    await databasePool.query('DELETE FROM hoa_preventive_work_order_receipts WHERE tenant_id=$1 AND plan_id=$2',[tenant,fieldPlans[2].id]);
    await databasePool.query(`INSERT INTO hoa_preventive_exceptions(tenant_id,plan_id,original_due,review_due,recorded_by,reason) VALUES($1,$2,$3,$4,$5,$6)`,[tenant,fieldPlans[2].id,fieldPlans[2].dueOn,days(2),manager.id,'Review already assigned separately.']);
    assert.equal((await call('PUT','/field-inspection-cohort',manager,{...round,items:fieldPlans.slice(2)})).statusCode,409);
    assert.equal((await call('GET','/'+fieldPlans[3].id+'/completions',manager)).json().checks.length,0);
    const [fieldA,fieldB]=await Promise.all([call('PUT','/field-inspection-cohort',manager,round),call('PUT','/field-inspection-cohort',manager,round)]);
    assert.deepEqual([fieldA.statusCode,fieldB.statusCode].sort(),[200,201],fieldA.body+fieldB.body);
    assert.deepEqual(fieldA.json().records,fieldB.json().records);
    assert.deepEqual(fieldA.json().records.map((entry:any)=>entry.plan.nextDue),[days(8),days(8)]);
    assert.equal((await call('PUT','/field-inspection-cohort',manager,{...round,items:[round.items[0],{...round.items[1],observation:'Changed observation beyond original receipt.'}]})).statusCode,409);
    assert.equal((await call('PUT','/field-inspection-cohort',manager,{...round,items:[round.items[0],fieldPlans[3]]})).statusCode,409);
    assert.equal((await call('GET','/'+fieldPlans[3].id+'/completions',manager)).json().checks.length,0);


  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_preventive_plans','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
