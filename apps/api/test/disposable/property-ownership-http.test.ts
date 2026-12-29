import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyOwnershipSchema,verifyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/primary-owner-ledger';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('manager-only effective ownership history remains non-overlapping under concurrent transfers', async ()=>{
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
  await applyPropertyOwnershipSchema(databasePool);
  await applyPropertyOwnershipSchema(databasePool);
  await verifyPropertyOwnershipSchema(databasePool);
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
    const call=(method:'GET'|'PUT'|'POST',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const restriction=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restriction.statusCode,200,restriction.body);
    const first=randomUUID(), second=randomUUID(), path='/'+unit.id;
    const move=(id:string)=>path+'/transfers/'+id;
    const firstMove={ownerAccountId:resident.id,effectiveOn:'2026-01-01',expectedPriorId:null,sourceConfirmed:true};
    const secondMove={ownerAccountId:vendor.id,effectiveOn:'2026-07-01',expectedPriorId:first,sourceConfirmed:true};
    assert.equal((await call('PUT',move(first),vendor,firstMove)).statusCode,403);
    assert.equal((await call('PUT',move(first),manager,{...firstMove,ownerAccountId:outsider.id})).statusCode,404);
    assert.equal((await call('PUT',move(first),manager,{...firstMove,sourceConfirmed:false})).statusCode,400);
    assert.equal((await call('GET','/routing-options',vendor)).statusCode,403);
    const options=await call('GET','/routing-options',manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().units,[{id:unit.id,name:'Synthetic property · TEST-1'}]);
    const principals=options.json().principals as Array<{id:string;name:string}>;
    assert.ok(principals.some(person=>person.id===resident.id));
    assert.ok(principals.every(person=>person.id!==outsider.id&&Object.keys(person).sort().join(',')==='id,name'));
    const created=await call('PUT',move(first),manager,firstMove);
    assert.equal(created.statusCode,201,created.body);
    assert.equal(created.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT',move(first),manager,firstMove)).json(),created.json());
    assert.equal((await call('PUT',move(first),manager,{...firstMove,expectedPriorId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',move(second),manager,{...secondMove,effectiveOn:'2026-01-01'})).statusCode,409);
    assert.equal((await call('PUT',move(second),manager,{...secondMove,expectedPriorId:null})).statusCode,409);
    const transferred=await call('PUT',move(second),manager,secondMove);
    assert.equal(transferred.statusCode,201,transferred.body);
    assert.equal((await call('PUT',move(randomUUID()),manager,{...secondMove,effectiveOn:'2026-03-01',expectedPriorId:second})).statusCode,409);
    const old=await call('GET',path+'?asOf=2026-06-30',manager);
    assert.equal(old.statusCode,200,old.body);
    assert.equal(old.json().primary.ownerAccountId,resident.id);
    assert.equal(old.json().primary.untilOnExclusive,'2026-07-01');
    const boundary=await call('GET',path+'?asOf=2026-07-01',manager);
    assert.equal(boundary.statusCode,200,boundary.body);
    assert.equal(boundary.json().primary.ownerAccountId,vendor.id);
    assert.equal(boundary.json().primary.untilOnExclusive,null);
    assert.equal((await call('GET',path+'?asOf=2025-12-31',manager)).json().primary,null);
    assert.equal((await call('GET',path+'?asOf=2026-07-01',vendor)).statusCode,403);
    assert.equal((await call('GET',path+'?asOf=2026-07-01',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const vendorPortal=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/private-cases/mine',headers:signed(vendor)});
    assert.deepEqual(vendorPortal.json(),{units:[],reports:[]});
    const occupancy=path+'/occupancy',startId=randomUUID(),secondId=randomUUID(),endId=randomUUID();
    const start={accountId:resident.id,kind:'start',effectiveOn:'2026-02-01',priorId:null,sourceConfirmed:true};
    assert.equal((await call('PUT',occupancy+'/'+startId,vendor,start)).statusCode,403);
    assert.equal((await call('PUT',occupancy+'/'+startId,manager,{...start,accountId:outsider.id})).statusCode,404);
    const originalOwner=(await call('GET',path+'?asOf=2026-07-01',manager)).json();
    const portalBefore=await databasePool.query('SELECT * FROM hoa_case_residents WHERE tenant_id=$1',[tenant]);
    const opened=await Promise.all([0,1].map(()=>call('PUT',occupancy+'/'+startId,manager,start)));
    assert.deepEqual(opened.map(r=>r.statusCode).sort(),[200,201],opened.map(r=>r.body).join('\n'));
    assert.deepEqual(opened[0].json(),opened[1].json());
    assert.deepEqual((await call('GET',occupancy+'/'+startId,manager)).json(),opened[0].json());
    assert.equal((await call('PUT',occupancy+'/'+randomUUID(),manager,{...start,effectiveOn:'2026-03-01'})).statusCode,409);
    assert.equal((await call('PUT',occupancy+'/'+secondId,manager,{...start,accountId:reviewer.id})).statusCode,201);
    const end={...start,kind:'end',effectiveOn:'2026-04-01',priorId:startId};
    assert.equal((await call('PUT',occupancy+'/'+endId,manager,{...end,priorId:secondId})).statusCode,409);
    assert.equal((await call('PUT',occupancy+'/'+endId,manager,end)).statusCode,201);
    const beforeEnd=await call('GET',occupancy+'?asOf=2026-03-31',manager);assert.equal(beforeEnd.statusCode,200,beforeEnd.body);
    assert.deepEqual(new Set(beforeEnd.json().active.map((e:any)=>e.accountId)),new Set([resident.id,reviewer.id]));
    const afterEnd=await call('GET',occupancy+'?asOf=2026-04-01',manager);assert.equal(afterEnd.statusCode,200,afterEnd.body);
    assert.deepEqual(afterEnd.json().active.map((e:any)=>e.accountId),[reviewer.id]);assert.equal(afterEnd.json().internalRelationshipNotAccess,true);
    assert.equal((await call('GET',occupancy+'?asOf=2026-04-01',vendor)).statusCode,403);
    assert.equal((await call('GET',occupancy+'?asOf=2026-04-01',outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const householdPath=occupancy+'/cohorts/'+randomUUID(),household={entries:[
      {id:randomUUID(),accountId:reviewer.id,kind:'end',effectiveOn:'2026-05-01',priorId:secondId},
      {id:randomUUID(),accountId:resident.id,kind:'start',effectiveOn:'2026-05-01',priorId:endId}],sourceConfirmed:true};
    assert.equal((await call('PUT',householdPath,vendor,household)).statusCode,403);
    assert.equal((await call('POST',householdPath+'/recover',manager,household)).statusCode,409);
    assert.equal((await call('PUT',householdPath,manager,{...household,entries:[household.entries[0],{...household.entries[1],priorId:null}]})).statusCode,409);
    assert.deepEqual((await call('GET',occupancy+'?asOf=2026-05-01',manager)).json().active.map((e:any)=>e.accountId),[reviewer.id]);
    const householdRace=await Promise.all([call('PUT',householdPath,manager,household),call('PUT',householdPath,manager,household)]);
    assert.deepEqual(householdRace.map(r=>r.statusCode).sort(),[200,201],householdRace.map(r=>r.body).join('\n'));assert.deepEqual(householdRace[0].json(),householdRace[1].json());
    assert.deepEqual((await call('POST',householdPath+'/recover',manager,{...household,entries:[...household.entries].reverse()})).json(),householdRace[0].json());
    assert.equal((await call('POST',householdPath+'/recover',manager,{...household,entries:[household.entries[0],{...household.entries[1],effectiveOn:'2026-05-02'}]})).statusCode,409);
    assert.deepEqual((await call('GET',occupancy+'?asOf=2026-04-30',manager)).json().active.map((e:any)=>e.accountId),[reviewer.id]);
    assert.deepEqual((await call('GET',occupancy+'?asOf=2026-05-01',manager)).json().active.map((e:any)=>e.accountId),[resident.id]);
    assert.deepEqual((await call('GET',path+'?asOf=2026-07-01',manager)).json(),originalOwner);
    assert.deepEqual((await databasePool.query('SELECT * FROM hoa_case_residents WHERE tenant_id=$1',[tenant])).rows,portalBefore.rows);
    const generic=await api.inject({method:'GET',url:'/v1/modules/'+slug+'/work-items',headers:signed(manager)});assert.doesNotMatch(generic.body,/private_hoa_occupancy_event_v1/);

    const results=await Promise.all([reviewer.id,resident.id].map(ownerAccountId=>call('PUT',move(randomUUID()),manager,{
      ownerAccountId,effectiveOn:'2026-09-01',expectedPriorId:second,sourceConfirmed:true,
    })));
    assert.deepEqual(results.map(item=>item.statusCode).sort(),[201,409],results.map(item=>item.body).join('\n'));
    const final=await call('GET',path+'?asOf=2026-09-01',manager);
    assert.equal(final.statusCode,200,final.body);
    assert.equal(final.json().timeline.length,3);
    assert.deepEqual(final.json().timeline.map((item:{effectiveOn:string;untilOnExclusive:string|null})=>
      [item.effectiveOn,item.untilOnExclusive]),[['2026-09-01',null],['2026-07-01','2026-09-01'],['2026-01-01','2026-07-01']]);
    // A later import from source records previews an actual pair of units and
    // never creates a partially recorded batch, even when a prior changes.
    const [otherUnit]=await db.insert(moduleWorkflowItems).values({
      tenantId:tenant,createdByUserId:manager.id,moduleSlug:slug,itemType:'industry_v1:unit',title:'Synthetic second unit',status:'active',
      data:{propertyName:'Synthetic property',unitCode:'TEST-2'},
    }).returning();
    const movePin={destinationUnitId:otherUnit.id,accountId:resident.id,effectiveOn:'2026-06-01'},movePreviewPath=occupancy+'/move-preview';
    assert.equal((await call('POST',movePreviewPath,vendor,movePin)).statusCode,403);
    assert.equal((await call('POST',movePreviewPath,manager,{...movePin,destinationUnitId:unit.id})).statusCode,409);
    const moveReview=await call('POST',movePreviewPath,manager,movePin);assert.equal(moveReview.statusCode,200,moveReview.body);assert.equal(moveReview.json().sourcePriorId,household.entries[1].id);assert.equal(moveReview.json().destinationPriorId,null);
    const moveCommand={...movePin,sourcePriorId:moveReview.json().sourcePriorId,destinationPriorId:null,sourceDigest:moveReview.json().sourceDigest,endId:randomUUID(),startId:randomUUID(),sourceConfirmed:true},occupancyMovePath=occupancy+'/moves/'+randomUUID();
    assert.equal((await call('POST',occupancyMovePath+'/recover',manager,moveCommand)).statusCode,409);
    assert.equal((await call('PUT',occupancyMovePath,manager,{...moveCommand,destinationPriorId:randomUUID()})).statusCode,409);
    assert.equal((await call('GET',occupancy+'?asOf=2026-06-01',manager)).json().active[0].accountId,resident.id);assert.deepEqual((await call('GET','/'+otherUnit.id+'/occupancy?asOf=2026-06-01',manager)).json().active,[]);
    const moveResults=await Promise.all([1,2].map(()=>call('PUT',occupancyMovePath,manager,moveCommand)));assert.deepEqual(moveResults.map(r=>r.statusCode).sort(),[200,201],moveResults.map(r=>r.body).join('\n'));assert.deepEqual(moveResults[0].json(),moveResults[1].json());
    assert.deepEqual((await call('POST',occupancyMovePath+'/recover',manager,moveCommand)).json(),moveResults[0].json());
    assert.deepEqual((await call('GET',occupancy+'?asOf=2026-06-01',manager)).json().active,[]);assert.equal((await call('GET','/'+otherUnit.id+'/occupancy?asOf=2026-06-01',manager)).json().active[0].accountId,resident.id);
    assert.deepEqual((await databasePool.query('SELECT * FROM hoa_case_residents WHERE tenant_id=$1',[tenant])).rows,portalBefore.rows);
    const householdSource='/'+otherUnit.id+'/occupancy';
    assert.equal((await call('PUT',householdSource+'/'+randomUUID(),manager,{accountId:reviewer.id,kind:'start',effectiveOn:'2026-06-01',priorId:null,sourceConfirmed:true})).statusCode,201);
    const pairedPin={destinationUnitId:unit.id,effectiveOn:'2026-07-01',accountIds:[resident.id,reviewer.id]};
    const pairedPreview=householdSource+'/household-move-preview';
    assert.equal((await call('POST',pairedPreview,vendor,pairedPin)).statusCode,403);
    assert.equal((await call('POST',pairedPreview,manager,{...pairedPin,accountIds:[resident.id,resident.id]})).statusCode,409);
    const pairedReview=await call('POST',pairedPreview,manager,pairedPin);assert.equal(pairedReview.statusCode,200,pairedReview.body);
    assert.equal(pairedReview.json().entries.length,2);
    const pairedCommand={destinationUnitId:pairedPin.destinationUnitId,effectiveOn:pairedPin.effectiveOn,sourceConfirmed:true,
      entries:pairedReview.json().entries.map((e:any)=>({accountId:e.accountId,sourcePriorId:e.sourcePriorId,destinationPriorId:e.destinationPriorId,sourceDigest:e.sourceDigest,endId:randomUUID(),startId:randomUUID()}))};
    const pairedPath=householdSource+'/household-moves/'+randomUUID();
    assert.equal((await call('POST',pairedPath+'/recover',manager,pairedCommand)).statusCode,409);
    assert.equal((await call('PUT',pairedPath,manager,{...pairedCommand,entries:[pairedCommand.entries[0],{...pairedCommand.entries[1],sourceDigest:'f'.repeat(64)}]})).statusCode,409);
    assert.deepEqual(new Set((await call('GET',householdSource+'?asOf=2026-07-01',manager)).json().active.map((e:any)=>e.accountId)),new Set([resident.id,reviewer.id]));
    assert.deepEqual((await call('GET',occupancy+'?asOf=2026-07-01',manager)).json().active,[]);
    const pairedMove=await Promise.all([1,2].map(()=>call('PUT',pairedPath,manager,pairedCommand)));
    assert.deepEqual(pairedMove.map(r=>r.statusCode).sort(),[200,201],pairedMove.map(r=>r.body).join(' '));
    assert.deepEqual(pairedMove[0].json(),pairedMove[1].json());assert.equal(pairedMove[0].json().events.length,4);
    assert.deepEqual((await call('POST',pairedPath+'/recover',manager,{...pairedCommand,entries:[...pairedCommand.entries].reverse()})).json(),pairedMove[0].json());
    assert.equal((await call('POST',pairedPath+'/recover',manager,{...pairedCommand,effectiveOn:'2026-07-02'})).statusCode,409);
    assert.deepEqual((await call('GET',householdSource+'?asOf=2026-07-01',manager)).json().active,[]);
    assert.deepEqual(new Set((await call('GET',occupancy+'?asOf=2026-07-01',manager)).json().active.map((e:any)=>e.accountId)),new Set([resident.id,reviewer.id]));
    assert.deepEqual((await databasePool.query('SELECT * FROM hoa_case_residents WHERE tenant_id=$1',[tenant])).rows,portalBefore.rows);
    const rows=[
      {transferId:randomUUID(),unitId:unit.id,ownerAccountId:vendor.id,effectiveOn:'2026-11-01'},
      {transferId:randomUUID(),unitId:otherUnit.id,ownerAccountId:reviewer.id,effectiveOn:'2026-11-01'},
    ];
    const preview=()=>call('POST','/imports/preview',manager,{rows});
    assert.equal((await call('POST','/imports/preview',vendor,{rows})).statusCode,403);
    assert.equal((await call('POST','/imports/preview',manager,{rows:[rows[0],{...rows[1],ownerAccountId:outsider.id}]})).statusCode,404);
    assert.equal((await call('POST','/imports/preview',manager,{rows:[rows[0],{...rows[1],unitId:unit.id}]})).statusCode,409);
    const initialReview=await preview();
    assert.equal(initialReview.statusCode,200,initialReview.body);
    assert.equal(initialReview.headers['cache-control'],'no-store');
    assert.equal(initialReview.json().rows[0].expectedPriorId,final.json().timeline[0].id);
    assert.equal(initialReview.json().rows[1].expectedPriorId,null);
    assert.equal((await call('GET','/'+otherUnit.id+'?asOf=2026-11-01',manager)).json().primary,null);
    const newPrior=randomUUID();
    const competing=await call('PUT','/'+otherUnit.id+'/transfers/'+newPrior,manager,{
      ownerAccountId:resident.id,effectiveOn:'2026-10-01',expectedPriorId:null,sourceConfirmed:true,
    });
    assert.equal(competing.statusCode,201,competing.body);
    const reviewed=(review:typeof initialReview)=>review.json().rows.map((row:{transferId:string;unitId:string;ownerAccountId:string;effectiveOn:string;expectedPriorId:string|null})=>
      ({transferId:row.transferId,unitId:row.unitId,ownerAccountId:row.ownerAccountId,effectiveOn:row.effectiveOn,expectedPriorId:row.expectedPriorId}));
    const save=(review:typeof initialReview,user=manager)=>call('PUT','/imports',user,{rows:reviewed(review),sourceConfirmed:true});
    assert.equal((await save(initialReview)).statusCode,409);
    assert.equal((await call('GET',path+'?asOf=2026-11-01',manager)).json().timeline.length,3);
    const refreshed=await preview();
    assert.equal(refreshed.statusCode,200,refreshed.body);
    assert.equal(refreshed.json().rows[1].expectedPriorId,newPrior);
    assert.equal((await call('PUT','/imports',manager,{rows:reviewed(refreshed),sourceConfirmed:false})).statusCode,400);
    const imported=await save(refreshed);
    assert.equal(imported.statusCode,201,imported.body);
    assert.equal(imported.json().events.length,2);
    const replay=await save(refreshed);
    assert.equal(replay.statusCode,200,replay.body);
    assert.deepEqual(replay.json(),imported.json());
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,reviewer.id]);
    assert.equal((await save(refreshed,reviewer)).statusCode,409);
    assert.equal((await call('PUT','/imports',manager,{rows:[reviewed(refreshed)[0],{...reviewed(refreshed)[1],transferId:randomUUID()}],sourceConfirmed:true})).statusCode,409);
    const afterImport=await call('GET',path+'?asOf=2026-11-01',manager);
    assert.equal(afterImport.json().timeline.length,4);
    assert.equal(afterImport.json().primary.id,rows[0].transferId);
    const afterOther=await call('GET','/'+otherUnit.id+'?asOf=2026-11-01',manager);
    assert.equal(afterOther.json().timeline.length,2);
    assert.equal(afterOther.json().primary.id,rows[1].transferId);
    const historyBefore=(await call('GET',occupancy+'?asOf=2026-12-01',manager)).json(),historyPrior=historyBefore.latest.find((e:{accountId:string})=>e.accountId===reviewer.id);
    assert.equal(historyPrior.kind,'start');
    const chronologicalInput={accountId:reviewer.id,expectedPriorId:historyPrior.id,events:[{id:randomUUID(),kind:'end',effectiveOn:'2026-08-01'},{id:randomUUID(),kind:'start',effectiveOn:'2026-09-01'},{id:randomUUID(),kind:'end',effectiveOn:'2026-10-01'}]};
    const historyPreviewPath=occupancy+'/history-import/preview',historyImportPath=occupancy+'/history-import/'+randomUUID();
    assert.equal((await call('POST',historyPreviewPath,vendor,chronologicalInput)).statusCode,403);
    assert.equal((await call('POST',historyPreviewPath,manager,{...chronologicalInput,events:[chronologicalInput.events[0],{...chronologicalInput.events[1],effectiveOn:'2026-07-15'}]})).statusCode,409);
    const chronoPreview=await call('POST',historyPreviewPath,manager,chronologicalInput);assert.equal(chronoPreview.statusCode,200,chronoPreview.body);
    assert.equal(chronoPreview.json().entries[1].priorId,chronologicalInput.events[0].id);
    assert.deepEqual((await call('GET',occupancy+'?asOf=2026-12-01',manager)).json().events,historyBefore.events);
    const competingEnd=randomUUID();assert.equal((await call('PUT',occupancy+'/'+competingEnd,manager,{accountId:reviewer.id,kind:'end',effectiveOn:'2026-08-01',priorId:historyPrior.id,sourceConfirmed:true})).statusCode,201);
    const staleChrono={...chronologicalInput,previewDigest:chronoPreview.json().previewDigest,sourceConfirmed:true};
    assert.equal((await call('PUT',historyImportPath,manager,staleChrono)).statusCode,409);
    assert.ok(!(await call('GET',occupancy+'?asOf=2026-09-15',manager)).json().active.some((e:{accountId:string})=>e.accountId===reviewer.id));
    const freshChrono={...chronologicalInput,expectedPriorId:competingEnd,events:chronologicalInput.events.slice(1)};
    const approvedChrono=await call('POST',historyPreviewPath,manager,freshChrono);assert.equal(approvedChrono.statusCode,200,approvedChrono.body);
    const chronoCommand={...freshChrono,previewDigest:approvedChrono.json().previewDigest,sourceConfirmed:true};
    assert.equal((await call('POST',historyImportPath+'/recover',manager,chronoCommand)).statusCode,409);
    const historyRace=await Promise.all([call('PUT',historyImportPath,manager,chronoCommand),call('PUT',historyImportPath,manager,chronoCommand)]);
    assert.deepEqual(historyRace.map(r=>r.statusCode).sort(),[200,201],historyRace.map(r=>r.body).join('\n'));assert.deepEqual(historyRace[0].json(),historyRace[1].json());
    assert.equal(historyRace[0].json().events.length,2);assert.equal(historyRace[0].json().events[0].priorId,competingEnd);assert.equal(historyRace[0].json().events[1].priorId,freshChrono.events[0].id);
    assert.ok((await call('GET',occupancy+'?asOf=2026-09-15',manager)).json().active.some((e:{accountId:string})=>e.accountId===reviewer.id));
    assert.ok(!(await call('GET',occupancy+'?asOf=2026-10-01',manager)).json().active.some((e:{accountId:string})=>e.accountId===reviewer.id));
    assert.equal((await call('PUT',occupancy+'/'+randomUUID(),manager,{accountId:reviewer.id,kind:'start',effectiveOn:'2026-11-01',priorId:freshChrono.events[1].id,sourceConfirmed:true})).statusCode,201);
    assert.deepEqual((await call('POST',historyImportPath+'/recover',manager,chronoCommand)).json(),historyRace[0].json());
    assert.equal((await call('POST',historyImportPath+'/recover',reviewer,chronoCommand)).statusCode,409);
    assert.deepEqual((await databasePool.query('SELECT * FROM hoa_case_residents WHERE tenant_id=$1',[tenant])).rows,portalBefore.rows);
    const unchangedTitle=(await call('GET',path+'?asOf=2026-11-01',manager)).json();assert.deepEqual(unchangedTitle.primary,afterImport.json().primary);

  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_unit_ownership_events','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
