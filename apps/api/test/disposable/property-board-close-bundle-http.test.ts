import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyBoardFollowthroughSchema,verifyPropertyBoardFollowthroughSchema} from '../../src/lib/industry/property-board-followthrough.js';
import {applyPropertyBoardMinutesSchema} from '../../src/lib/industry/property-board-minutes.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {mountPropertyBoardCloseBundleIfEnabled} from '../../src/routes/property-board-close-bundle-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/board-followthrough';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA follow-through comes only from current signed minutes and preserves superseded assignments', async ()=>{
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
  await applyPropertyBoardMinutesSchema(databasePool);
  await applyPropertyBoardFollowthroughSchema(databasePool);
  await applyPropertyBoardFollowthroughSchema(databasePool);
  await verifyPropertyBoardFollowthroughSchema(databasePool);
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
    assert.equal(await mountPropertyBoardCloseBundleIfEnabled(app,{}),'disabled');
    assert.equal(await mountPropertyBoardCloseBundleIfEnabled(app,{OPERATOROS_HOA_BOARD_CLOSE_BUNDLE_ENABLED:'1'}),'registered');
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const meetingId=randomUUID(),itemId=randomUUID(),baseMinutes='/v1/modules/'+slug+'/board-minutes/'+meetingId;
    const minutes={meetingOn:'2026-11-16',title:'Synthetic maintenance meeting',expectedRevision:null,correctionReason:null,
      items:[{id:itemId,topic:'Schedule shared gate maintenance',minutes:'The fictional discussion recorded related maintenance.',
        decision:'recorded',action:{ownerId:manager.id,description:'Plan a shared gate inspection.',dueOn:'2026-12-03'}}]};
    const board=(event:string,user:FixtureUser,data:Record<string,unknown>)=>
      api.inject({method:'PUT',url:baseMinutes+event,headers:signed(user),payload:data});
    const packet=(revision:number,digest:string,by=manager,target=tenant)=>api.inject({method:'GET',
      url:'/v1/modules/'+slug+'/board-close-bundle/'+meetingId+'/revisions/'+revision+'?digest='+digest,headers:signed(by,target)});
    const draft=await board('/drafts/'+randomUUID(),manager,minutes);
    assert.equal(draft.statusCode,201,draft.body);
    assert.deepEqual((await call('GET','',manager)).json().current,[]);
    assert.equal((await packet(1,draft.json().digest)).statusCode,404);
    const signedMinutes=await board('/revisions/1/sign',reviewer,{digest:draft.json().digest,historicalRecordConfirmed:true});
    assert.equal(signedMinutes.statusCode,200,signedMinutes.body);
    const seal=signedMinutes.json().digest;
    const unsignedFollow=await packet(1,seal);
    assert.equal(unsignedFollow.statusCode,200,unsignedFollow.body);
    assert.equal(unsignedFollow.json().items[0].followthrough,'not-routed');
    assert.equal(unsignedFollow.headers['cache-control'],'no-store');
    assert.equal((await packet(1,'a'.repeat(64))).statusCode,409);
    const capability=await api.inject({method:'GET',url:baseMinutes,headers:signed(manager)});
    assert.equal(capability.json().current.boardCloseBundleAvailable,true);
    assert.equal((await packet(1,seal,resident)).statusCode,403);
    assert.equal((await packet(1,seal,outsider,outsider.currentTenantId)).statusCode,404);
    const available=await call('GET','',manager);
    assert.equal(available.statusCode,200,available.body);
    assert.equal(available.headers['cache-control'],'no-store');
    assert.equal(available.json().current.length,1);
    const [source]=available.json().current;
    assert.equal(source.sourceDueOn,'2026-12-03');
    assert.equal(source.sourceOwnerId,manager.id);
    assert.equal(source.revision,1);
    const id=randomUUID();
    const details={meetingId,itemId,revision:1,sourceDigest:source.sourceDigest,officerId:reviewer.id,dueOn:'2026-12-20',
      directive:'Write the maintenance follow-through in the operations notebook.'};
    assert.equal((await call('PUT','/'+id,vendor,details)).statusCode,403);
    assert.equal((await call('PUT','/'+id,manager,{...details,officerId:resident.id})).statusCode,409);
    assert.equal((await call('PUT','/'+id,manager,{...details,sourceDigest:'0'.repeat(64)})).statusCode,409);
    const handoff=await call('PUT','/'+id,manager,details);
    assert.equal(handoff.statusCode,201,handoff.body);
    assert.deepEqual((await call('PUT','/'+id,manager,details)).json(),handoff.json());
    const routed=(await packet(1,seal)).json();
    assert.equal(routed.items[0].followthrough,'routed-unacknowledged');
    assert.equal(routed.items[0].receiptId,id);
    assert.equal((await call('PUT','/'+randomUUID(),manager,details)).statusCode,409);
    const acknowledgment={sourceDigest:source.sourceDigest,notes:'The fictional gate inspection was entered in the work log.'};
    assert.equal((await call('PUT','/'+id+'/acknowledge',manager,acknowledgment)).statusCode,404);
    assert.equal((await call('PUT','/'+id+'/acknowledge',outsider,acknowledgment,outsider.currentTenantId)).statusCode,404);
    const fixes=await board('/drafts/'+randomUUID(),manager,{...minutes,expectedRevision:1,correctionReason:'The originally recorded due date needed correction.',
      items:[{...minutes.items[0],action:{...minutes.items[0].action,dueOn:'2026-12-05'}}]});
    assert.equal(fixes.statusCode,201,fixes.body);
    assert.equal((await call('GET','',reviewer)).json().current[0].revision,1);
    const approved=await board('/revisions/2/sign',reviewer,{digest:fixes.json().digest,historicalRecordConfirmed:true});
    assert.equal(approved.statusCode,200,approved.body);
    assert.equal((await call('PUT','/'+id+'/acknowledge',reviewer,acknowledgment)).statusCode,409);
    const archived=await packet(1,seal);
    assert.equal(archived.json().signedStatus,'historical-signed-version');
    assert.equal(archived.json().items[0].receiptId,id);
    assert.equal(archived.json().items[0].followthrough,'routed-unacknowledged');
    const updated=(await call('GET','',manager)).json();
    assert.equal(updated.current[0].sourceDueOn,'2026-12-05');
    assert.equal(updated.current[0].revision,2);
    assert.equal(updated.superseded[0].id,id);
    const newId=randomUUID();
    const next=await call('PUT','/'+newId,manager,{...details,revision:2,sourceDigest:updated.current[0].sourceDigest});
    assert.equal(next.statusCode,201,next.body);
    const newAck={sourceDigest:updated.current[0].sourceDigest,notes:acknowledgment.notes};
    const finished=await Promise.all([1,2].map(()=>call('PUT','/'+newId+'/acknowledge',reviewer,newAck)));
    assert.ok(finished.every(r=>r.statusCode===200),finished.map(r=>r.body).join('\n'));
    assert.deepEqual(finished[0].json(),finished[1].json());
    assert.ok(finished[0].json().acknowledgedAt);
    const snapshot=await packet(2,approved.json().digest);
    assert.equal(snapshot.statusCode,200,snapshot.body);
    assert.equal(snapshot.json().signedStatus,'current-signed-version');
    assert.equal(snapshot.json().items[0].followthrough,'acknowledged-not-verified-complete');
    assert.equal(snapshot.json().noCompletionOrLegalCertification,true);
    assert.ok(!snapshot.body.includes(manager.id)&&!snapshot.body.includes(reviewer.id));
    assert.doesNotMatch(snapshot.body,/Plan a shared gate inspection|operations notebook|fixture discussion/);
    assert.equal((await call('GET','',reviewer)).json().current[0].timing,'acknowledged');
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_board_followthrough','hoa_board_meetings','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
