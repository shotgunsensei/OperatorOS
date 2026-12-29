import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyPolicyRecordsSchema,verifyPropertyPolicyRecordsSchema} from '../../src/lib/industry/property-policy-records.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/policy-records';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('HOA private policy index supersedes versions and distinct people control request status and withdrawal', async ()=>{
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
  await applyPropertyPolicyRecordsSchema(databasePool);
  await applyPropertyPolicyRecordsSchema(databasePool);
  await verifyPropertyPolicyRecordsSchema(databasePool);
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
      tenantId:tenant,userId:user.id,role:user===vendor?'member' as const:'admin' as const,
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
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,
      headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    const documentId=randomUUID(),v1=randomUUID(),docPath='/documents/'+documentId;
    const body={title:'Synthetic common area policy',sourceRef:'PRIVATE-RECORD-100',note:'Indexed the fictional verified source.',expectedRevision:null};
    assert.equal((await call('PUT',docPath+'/versions/'+v1,vendor,body)).statusCode,403);
    assert.equal((await call('PUT',docPath+'/versions/'+v1,manager,{...body,sourceRef:'https://example.test/private'})).statusCode,400);
    const first=await call('PUT',docPath+'/versions/'+v1,manager,body);
    assert.equal(first.statusCode,201,first.body);
    assert.equal(first.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT',docPath+'/versions/'+v1,manager,body)).json(),first.json());
    assert.equal((await call('PUT',docPath+'/versions/'+randomUUID(),reviewer,{...body,expectedRevision:1,sourceRef:'OTHER-REFERENCE'})).statusCode,404);
    const firstRequest=randomUUID(),secondRequest=randomUUID();
    const req=(id:string)=>'/requests/'+id;
    const open={documentId,revision:1,digest:first.json().digest,officerId:reviewer.id,purpose:'Confirm the historical synthetic reference.'};
    assert.equal((await call('PUT',req(firstRequest),manager,{...open,officerId:manager.id})).statusCode,409);
    assert.equal((await call('PUT',req(firstRequest),manager,{...open,digest:'0'.repeat(64)})).statusCode,409);
    const requested=await call('PUT',req(firstRequest),manager,open);
    assert.equal(requested.statusCode,201,requested.body);
    assert.equal((await call('GET',req(firstRequest),resident)).statusCode,404);
    assert.equal((await call('GET',req(firstRequest),outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.deepEqual((await call('GET','',resident)).json().requests,[]);
    const v2=await call('PUT',docPath+'/versions/'+randomUUID(),manager,{...body,expectedRevision:1,sourceRef:'PRIVATE-RECORD-200'});
    assert.equal(v2.statusCode,201,v2.body);
    assert.equal((await call('GET',docPath,reviewer)).json().versions[1].sourceRef,'PRIVATE-RECORD-100');
    const stillOld=await call('GET',req(firstRequest),reviewer);
    assert.equal(stillOld.statusCode,200,stillOld.body);
    assert.equal(stillOld.json().document.revision,1);
    assert.equal(stillOld.json().document.sourceRef,'PRIVATE-RECORD-100');
    assert.equal(stillOld.json().requestedVersionSuperseded,true);
    const queue=await call('GET','',reviewer);
    assert.equal(queue.statusCode,200,queue.body);
    assert.deepEqual(queue.json().preparationQueue,[{id:firstRequest,documentId,title:body.title,requestedRevision:1,
      requestedDigest:first.json().digest,state:'open',version:1,superseded:true}]);
    assert.doesNotMatch(JSON.stringify(queue.json().preparationQueue),/purpose|responseRef|sourceRef|officerId|requesterId/);
    assert.deepEqual((await call('GET','',resident)).json().preparationQueue,[]);
    assert.deepEqual((await call('GET','',manager)).json().preparationQueue,[]);
    assert.deepEqual((await call('GET','',outsider,undefined,outsider.currentTenantId)).json().preparationQueue,[]);
    const state=(id:string,key:string,actor:FixtureUser,detail:Record<string,unknown>)=>call('PUT',req(id)+'/events/'+key,actor,detail);
    const targetPath=req(firstRequest)+'/preparation-targets/'+randomUUID(),targetDate=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const targetInput={expectedVersion:1,documentDigest:open.digest,expectedSequence:0,dueOn:targetDate,reason:'Internal preparation needed for the next work session.',internalTargetConfirmed:true};
    assert.equal((await call('PUT',targetPath,reviewer,targetInput)).statusCode,404);
    assert.equal((await call('PUT',targetPath,manager,{...targetInput,documentDigest:'0'.repeat(64)})).statusCode,409);
    const targetProof=await call('PUT',targetPath,manager,targetInput);assert.equal(targetProof.statusCode,201,targetProof.body);
    assert.equal(targetProof.json().sequence,1);assert.deepEqual((await call('PUT',targetPath,manager,targetInput)).json(),targetProof.json());
    assert.equal((await call('GET',req(firstRequest),reviewer)).json().preparationTarget.dueOn,targetDate);
    assert.equal((await call('GET','',reviewer)).json().preparationQueue[0].preparationTarget.dueOn,targetDate);
    assert.equal((await call('PUT',req(firstRequest)+'/preparation-targets/'+randomUUID(),manager,{...targetInput,dueOn:new Date(Date.now()+172800000).toISOString().slice(0,10)})).statusCode,409);
    const start={expectedVersion:1,state:'working',note:'Began internal preparation.',responseRef:null};
    const startKey=randomUUID();
    assert.equal((await state(firstRequest,startKey,manager,start)).statusCode,409);
    const started=await state(firstRequest,startKey,reviewer,start);
    assert.equal(started.statusCode,201,started.body);
    assert.deepEqual((await state(firstRequest,startKey,reviewer,start)).json(),started.json());
    assert.deepEqual((await call('GET','',reviewer)).json().preparationQueue.map((row:{state:string;version:number})=>[row.state,row.version]),[['working',2]]);
    const revisedTargetPath=req(firstRequest)+'/preparation-targets/'+randomUUID(),revisedTarget={...targetInput,expectedVersion:2,expectedSequence:1,dueOn:new Date(Date.now()+172800000).toISOString().slice(0,10),reason:'Revised internal work session after preparation started.'};
    const revisedTargetProof=await call('PUT',revisedTargetPath,manager,revisedTarget);assert.equal(revisedTargetProof.statusCode,201,revisedTargetProof.body);
    assert.equal(revisedTargetProof.json().sequence,2);assert.equal((await call('GET',req(firstRequest),reviewer)).json().preparationTarget.dueOn,revisedTarget.dueOn);
    const withdraw={expectedVersion:2,state:'withdrawn',note:'Internal follow-up is no longer needed.',responseRef:null};
    assert.equal((await state(firstRequest,randomUUID(),reviewer,withdraw)).statusCode,409);
    assert.equal((await state(firstRequest,randomUUID(),manager,{...withdraw,expectedVersion:1})).statusCode,409);
    const withdrawKey=randomUUID();
    const withdrawn=await state(firstRequest,withdrawKey,manager,withdraw);
    assert.equal(withdrawn.statusCode,201,withdrawn.body);
    const replay=await state(firstRequest,withdrawKey,manager,withdraw);
    assert.equal(replay.statusCode,200,replay.body);
    assert.deepEqual(replay.json(),withdrawn.json());
    const ownerHistory=await call('GET',req(firstRequest),manager);
    assert.equal(ownerHistory.statusCode,200,ownerHistory.body);
    assert.deepEqual(ownerHistory.json().events.map((event:{state:string})=>event.state),['working','withdrawn']);
    assert.equal(ownerHistory.json().canWithdraw,false);assert.equal(ownerHistory.json().preparationTarget,undefined);
    assert.deepEqual((await call('PUT',targetPath,manager,targetInput)).json(),targetProof.json());
    const revoked=await call('GET',req(firstRequest),reviewer);
    assert.equal(revoked.statusCode,404,revoked.body);
    assert.doesNotMatch(revoked.body,/historical synthetic reference|Began internal preparation|Internal follow-up/);
    assert.equal((await state(firstRequest,startKey,reviewer,start)).statusCode,404);
    assert.deepEqual((await call('GET','',reviewer)).json().requests,[]);
    assert.equal((await call('GET','',manager)).json().requests[0].canWithdraw,false);
    assert.equal((await call('PUT',req(secondRequest),manager,{...open,revision:2,digest:v2.json().digest})).statusCode,201);
    assert.equal((await state(secondRequest,randomUUID(),reviewer,start)).statusCode,201);
    const close={expectedVersion:2,state:'closed',note:'Prepared an internal reference for this exact version.',responseRef:'PREPARED-RECORD-2'};
    const closes=await Promise.all([1,2].map(()=>state(secondRequest,randomUUID(),reviewer,close)));
    assert.deepEqual(closes.map(r=>r.statusCode).sort(),[201,409],closes.map(r=>r.body).join('\n'));
    const closed=(await call('GET',req(secondRequest),manager)).json();
    assert.equal(closed.request.state,'closed');
    assert.equal(closed.document.revision,2);
    assert.equal(closed.events[1].responseRef,'PREPARED-RECORD-2');
    const receiptPath=(id:string,version=3)=>req(id)+'/preparation-receipt?expectedVersion='+version;
    const receipt=await call('GET',receiptPath(secondRequest),manager);
    assert.equal(receipt.statusCode,200,receipt.body);
    assert.equal(receipt.headers['cache-control'],'no-store');
    assert.deepEqual(receipt.json(),{
      schemaVersion:1,state:'internal-preparation-closed',requestId:secondRequest,requestVersion:3,
      documentId,documentRevision:2,documentDigest:v2.json().digest,
      closedEventId:closed.events[1].id,closedAt:closed.events[1].occurredAt,
    });
    assert.equal((await call('GET',receiptPath(secondRequest),reviewer)).body,receipt.body);
    assert.equal((await call('GET',receiptPath(firstRequest),manager)).statusCode,409);
    assert.equal((await call('GET',receiptPath(secondRequest,2),manager)).statusCode,409);
    assert.equal((await call('GET',receiptPath(secondRequest)+'&other=1',manager)).statusCode,400);
    assert.equal((await call('GET',receiptPath(secondRequest),resident)).statusCode,404);
    assert.equal((await call('GET',receiptPath(secondRequest),vendor)).statusCode,403);
    assert.equal((await call('GET',receiptPath(secondRequest),outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const v3=await call('PUT',docPath+'/versions/'+randomUUID(),manager,{...body,expectedRevision:2,sourceRef:'PRIVATE-RECORD-300'});
    assert.equal(v3.statusCode,201,v3.body);
    assert.equal((await call('GET',receiptPath(secondRequest),manager)).body,receipt.body);
    const originals=await databasePool.query<{count:number}>('SELECT count(*)::int FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2',[tenant,secondRequest]);
    assert.equal(originals.rows[0].count,2);
    await databasePool.query('UPDATE hoa_internal_record_events SET actor_id=$3 WHERE tenant_id=$1 AND request_id=$2 AND to_state=$4',
      [tenant,secondRequest,manager.id,'closed']);
    assert.equal((await call('GET',receiptPath(secondRequest),manager)).statusCode,409);
    await databasePool.query('UPDATE hoa_internal_record_events SET actor_id=$3 WHERE tenant_id=$1 AND request_id=$2 AND to_state=$4',
      [tenant,secondRequest,reviewer.id,'closed']);
    assert.equal(closed.canRecallPrepared,true);
    const recallPath=req(secondRequest)+'/recalls/'+randomUUID();
    const recall={expectedVersion:3,documentDigest:v2.json().digest,closedEventId:closed.events[1].id,
      reason:'Withdraw access to the prepared internal request.',recallConfirmed:true};
    assert.equal((await call('PUT',recallPath,reviewer,recall)).statusCode,404);
    assert.equal((await call('PUT',recallPath,resident,recall)).statusCode,404);
    assert.equal((await call('PUT',recallPath,vendor,recall)).statusCode,403);
    assert.equal((await call('PUT',recallPath,outsider,recall,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',recallPath,manager,{...recall,closedEventId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',recallPath,manager,{...recall,documentDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',recallPath,manager,{...recall,recallConfirmed:false})).statusCode,400);
    const recalled=await call('PUT',recallPath,manager,recall);
    assert.equal(recalled.statusCode,201,recalled.body);
    const redacted=recalled.json();
    assert.equal(redacted.requestVersion,4);assert.equal(redacted.closedEventId,closed.events[1].id);
    assert.doesNotMatch(recalled.body,/PREPARED-RECORD-2|private source|Withdraw access|officerId|requesterId/);
    assert.deepEqual((await call('PUT',recallPath,manager,recall)).json(),redacted);
    assert.equal((await call('PUT',recallPath,manager,{...recall,reason:'Changed withdrawal reason.'})).statusCode,409);
    assert.equal((await call('GET',req(secondRequest),reviewer)).statusCode,404);
    assert.equal((await call('GET',receiptPath(secondRequest),reviewer)).statusCode,404);
    assert.equal((await call('GET',receiptPath(secondRequest),manager)).statusCode,409);
    assert.equal((await state(secondRequest,randomUUID(),reviewer,close)).statusCode,404);
    assert.ok(!(await call('GET','',reviewer)).json().requests.some((row:{id:string})=>row.id===secondRequest));
    const retained=(await call('GET',req(secondRequest),manager)).json();
    assert.equal(retained.canDownloadRecallReceipt,true);assert.equal(retained.canRecallPrepared,undefined);
    assert.deepEqual(retained.events.map((row:{state:string})=>row.state),['working','closed','withdrawn']);
    assert.equal(retained.events[1].responseRef,'PREPARED-RECORD-2');
    const recallReceiptPath=req(secondRequest)+'/recall-receipt?expectedVersion=4';
    assert.deepEqual((await call('GET',recallReceiptPath,manager)).json(),redacted);
    assert.equal((await call('GET',recallReceiptPath,reviewer)).statusCode,404);
    assert.equal((await call('GET',recallReceiptPath.replace('=4','=3'),manager)).statusCode,409);


    assert.deepEqual((await call('GET','',reviewer)).json().preparationQueue,[]);
    const corrupt=randomUUID();
    assert.equal((await call('PUT',req(corrupt),manager,open)).statusCode,201);
    await databasePool.query('UPDATE hoa_internal_record_requests SET requested_digest=$3 WHERE tenant_id=$1 AND request_id=$2',
      [tenant,corrupt,'f'.repeat(64)]);
    const unable=await call('GET','',reviewer);
    assert.equal(unable.json().queueWithheld,true);
    assert.deepEqual(unable.json().preparationQueue,[]);
    assert.equal((await call('GET',req(corrupt),reviewer)).statusCode,409);
    const noActions=await Promise.all([state(corrupt,randomUUID(),reviewer,start),state(corrupt,randomUUID(),reviewer,start)]);
    assert.deepEqual(noActions.map(reply=>reply.statusCode),[409,409]);
    const count=await databasePool.query<{count:number}>('SELECT count(*)::int FROM hoa_internal_record_events WHERE tenant_id=$1 AND request_id=$2',[tenant,corrupt]);
    assert.equal(count.rows[0].count,0);
    const requesterQueue=(await call('GET','',manager)).json().requests;
    assert.equal(requesterQueue.find((row:{id:string})=>row.id===corrupt).canWithdraw,true);
    assert.equal((await call('GET',req(corrupt),manager)).statusCode,409);
    const revokedBadSource=await state(corrupt,randomUUID(),manager,{...withdraw,expectedVersion:1});
    assert.equal(revokedBadSource.statusCode,201,revokedBadSource.body);
    assert.equal(revokedBadSource.json().request.state,'withdrawn');
    assert.equal(revokedBadSource.json().request.requestedDigest,'f'.repeat(64));
    assert.equal((await call('GET',req(corrupt),reviewer)).statusCode,404);
    assert.ok(!(await call('GET','',reviewer)).json().requests.some((row:{id:string})=>row.id===corrupt));
    const oldRequest=randomUUID(),transferKey=randomUUID(),transferPath=req(oldRequest)+'/transfers/'+transferKey;
    assert.equal((await call('PUT',req(oldRequest),manager,open)).statusCode,201);
    assert.equal((await state(oldRequest,randomUUID(),reviewer,start)).statusCode,201);
    const source=(await call('GET',req(oldRequest),manager)).json();
    assert.equal(source.transferCurrentOfficerId,reviewer.id);
    assert.equal((await call('GET',req(oldRequest),reviewer)).json().transferCurrentOfficerId,undefined);
    const transfer={expectedVersion:2,documentDigest:open.digest,officerId:resident.id,reason:'Original preparation officer unavailable.',transferConfirmed:true};
    assert.equal((await call('PUT',transferPath,reviewer,transfer)).statusCode,404);
    assert.equal((await call('PUT',transferPath,outsider,transfer,outsider.currentTenantId)).statusCode,404);
    assert.equal((await call('PUT',transferPath,manager,{...transfer,officerId:reviewer.id})).statusCode,409);
    assert.equal((await call('PUT',transferPath,manager,{...transfer,officerId:vendor.id})).statusCode,409);
    assert.equal((await call('PUT',transferPath,manager,{...transfer,documentDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('PUT',transferPath,manager,{...transfer,expectedVersion:1})).statusCode,409);
    assert.equal((await call('POST',transferPath+'/recover',manager,transfer)).statusCode,409);
    assert.equal((await call('GET',req(oldRequest),reviewer)).json().request.state,'working');
    const both=await Promise.all([call('PUT',transferPath,manager,transfer),call('PUT',transferPath,manager,transfer)]);
    assert.deepEqual(both.map(r=>r.statusCode).sort(),[200,201],both.map(r=>r.body).join('\n'));
    assert.deepEqual(both[0].json(),both[1].json());
    const transferReceipt=both[0].json(),replacement=transferReceipt.newRequestId;
    assert.equal(transferReceipt.oldRequestId,oldRequest);assert.equal(transferReceipt.oldVersion,3);assert.equal(transferReceipt.eventId,transferKey);
    assert.equal((await call('GET',req(oldRequest),reviewer)).statusCode,404);
    assert.equal((await state(oldRequest,randomUUID(),reviewer,close)).statusCode,404);
    const replacementDetail=(await call('GET',req(replacement),resident)).json();
    assert.equal(replacementDetail.request.state,'open');assert.equal(replacementDetail.request.requestedRevision,1);
    assert.equal(replacementDetail.request.requestedDigest,open.digest);assert.equal(replacementDetail.request.purpose,open.purpose);
    assert.equal(replacementDetail.requestedVersionSuperseded,true);
    assert.deepEqual((await call('GET',req(oldRequest),manager)).json().events.map((event:{state:string})=>event.state),['working','withdrawn']);
    assert.deepEqual((await call('POST',transferPath+'/recover',manager,transfer)).json(),transferReceipt);
    assert.equal((await call('POST',transferPath+'/recover',resident,transfer)).statusCode,404);
    assert.equal((await call('POST',transferPath+'/recover',manager,{...transfer,reason:'Changed transfer reason.'})).statusCode,409);
    assert.equal((await state(replacement,randomUUID(),resident,start)).statusCode,201);
    assert.deepEqual((await call('POST',transferPath+'/recover',manager,transfer)).json(),transferReceipt);
    const prepared=randomUUID(),prepareAgainPath=req(prepared)+'/transfers/'+randomUUID(),preparePurpose='Prepare a fresh isolated reference after quality review.';
    assert.equal((await call('PUT',req(prepared),manager,{...open,purpose:preparePurpose})).statusCode,201);
    assert.equal((await state(prepared,randomUUID(),reviewer,start)).statusCode,201);
    const closedKey=randomUUID();assert.equal((await state(prepared,closedKey,reviewer,close)).statusCode,201);
    const preparation={expectedVersion:3,documentDigest:open.digest,officerId:resident.id,closedEventId:closedKey,reason:'Prior preparation requires independent fresh work.',transferConfirmed:true};
    assert.equal((await call('PUT',prepareAgainPath,reviewer,preparation)).statusCode,404);
    assert.equal((await call('PUT',prepareAgainPath,manager,{...preparation,closedEventId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',prepareAgainPath,manager,{...preparation,officerId:reviewer.id})).statusCode,409);
    assert.equal((await call('GET',req(prepared),manager)).json().request.state,'closed');
    const freshPrep=await call('PUT',prepareAgainPath,manager,preparation);assert.equal(freshPrep.statusCode,201,freshPrep.body);
    const freshReceipt=freshPrep.json(),freshId=freshReceipt.newRequestId;assert.equal(freshReceipt.closedEventId,closedKey);assert.equal(freshReceipt.oldVersion,4);assert.equal(freshReceipt.purpose,preparePurpose);
    assert.equal((await call('GET',req(prepared),reviewer)).statusCode,404);assert.equal((await call('GET',req(freshId),reviewer)).statusCode,404);
    const freshRead=(await call('GET',req(freshId),resident)).json();assert.equal(freshRead.request.state,'open');assert.deepEqual(freshRead.events,[]);
    assert.deepEqual((await call('GET',req(prepared),manager)).json().events.map((e:{state:string})=>e.state),['working','closed','withdrawn']);
    assert.equal((await call('GET',receiptPath(prepared),reviewer)).statusCode,404);
    assert.deepEqual((await call('POST',prepareAgainPath+'/recover',manager,preparation)).json(),freshReceipt);
    const {closedEventId:_omitted,...falseNormalTransfer}=preparation;
    assert.equal((await call('POST',prepareAgainPath+'/recover',manager,falseNormalTransfer)).statusCode,409);
    assert.equal((await state(freshId,randomUUID(),resident,start)).statusCode,201);
    const outdated=randomUUID(),replacementPath=req(outdated)+'/replace-source/'+randomUUID();
    assert.equal((await call('PUT',req(outdated),manager,open)).statusCode,201);
    assert.equal((await state(outdated,randomUUID(),reviewer,start)).statusCode,201);
    const prior=(await call('GET',req(outdated),manager)).json();assert.equal(prior.replacementSource.revision,3);assert.equal(prior.replacementSource.digest,v3.json().digest);
    assert.equal((await call('GET',req(outdated),reviewer)).json().replacementSource,undefined);
    const replace={expectedVersion:2,documentDigest:open.digest,latestRevision:3,latestDigest:v3.json().digest,reason:'Please prepare the revised policy version instead.',replacementConfirmed:true};
    assert.equal((await call('PUT',replacementPath,reviewer,replace)).statusCode,404);
    assert.equal((await call('PUT',replacementPath,manager,{...replace,latestDigest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('POST',replacementPath+'/recover',manager,replace)).statusCode,409);
    const replaced=await call('PUT',replacementPath,manager,replace);assert.equal(replaced.statusCode,201,replaced.body);
    assert.deepEqual((await call('POST',replacementPath+'/recover',manager,replace)).json(),replaced.json());
    assert.equal((await call('GET',req(outdated),reviewer)).statusCode,404);
    const next=(await call('GET',req(replaced.json().newRequestId),reviewer)).json();assert.equal(next.request.state,'open');assert.equal(next.request.requestedRevision,3);assert.equal(next.request.requestedDigest,v3.json().digest);assert.equal(next.request.purpose,open.purpose);
    assert.deepEqual((await call('GET',req(outdated),manager)).json().events.map((e:{state:string})=>e.state),['working','withdrawn']);
    assert.equal((await call('POST',replacementPath+'/recover',manager,{...replace,reason:'A different reason cannot alter the receipt.'})).statusCode,409);
    const closedOutdated=randomUUID(),closedReplacementPath=req(closedOutdated)+'/replace-source/'+randomUUID(),closedPurpose='Review the outdated historically prepared maintenance policy.';
    assert.equal((await call('PUT',req(closedOutdated),manager,{...open,purpose:closedPurpose})).statusCode,201);
    assert.equal((await state(closedOutdated,randomUUID(),reviewer,start)).statusCode,201);
    const oldClosureId=randomUUID();assert.equal((await state(closedOutdated,oldClosureId,reviewer,{expectedVersion:2,state:'closed',note:'Prepared original version after review.',responseRef:'OLD-PREP-EXACT'})).statusCode,201);
    const closedPrior=(await call('GET',req(closedOutdated),manager)).json();assert.equal(closedPrior.replacementSource.revision,3);
    const closedReplace={...replace,expectedVersion:3,closedEventId:oldClosureId};
    assert.equal((await call('PUT',closedReplacementPath,reviewer,closedReplace)).statusCode,404);
    assert.equal((await call('PUT',closedReplacementPath,manager,{...closedReplace,closedEventId:randomUUID()})).statusCode,409);
    assert.equal((await call('PUT',closedReplacementPath,manager,{...replace,expectedVersion:3})).statusCode,409);
    const closedReplaced=await Promise.all([1,2].map(()=>call('PUT',closedReplacementPath,manager,closedReplace)));assert.deepEqual(closedReplaced.map(r=>r.statusCode).sort(),[200,201],closedReplaced.map(r=>r.body).join('\n'));
    const closedSuccessor=closedReplaced[0].json();assert.equal(closedSuccessor.closedEventId,oldClosureId);assert.deepEqual((await call('POST',closedReplacementPath+'/recover',manager,closedReplace)).json(),closedSuccessor);
    assert.equal((await call('GET',req(closedOutdated),reviewer)).statusCode,404);assert.deepEqual((await call('GET',req(closedOutdated),manager)).json().events.map((e:{state:string})=>e.state),['working','closed','withdrawn']);
    const freshVersion=(await call('GET',req(closedSuccessor.newRequestId),reviewer)).json();assert.equal(freshVersion.request.state,'open');assert.equal(freshVersion.request.requestedRevision,3);assert.deepEqual(freshVersion.events,[]);
    const intakeRows=[{documentId:randomUUID(),versionId:randomUUID(),title:'Synthetic collection reference one',sourceRef:'INTAKE-REF-1',note:'Verified synthetic internal source description.'},
      {documentId:randomUUID(),versionId:randomUUID(),title:'Synthetic collection reference two',sourceRef:'INTAKE-REF-2',note:'Verified separate fictional source description.'}];
    const intakePreviewPath='/index-import/preview';
    assert.equal((await call('POST',intakePreviewPath,vendor,{rows:intakeRows})).statusCode,403);
    assert.equal((await call('POST',intakePreviewPath,manager,{rows:[intakeRows[0],{...intakeRows[1],title:body.title}]})).statusCode,409);
    assert.equal((await call('POST',intakePreviewPath,manager,{rows:[intakeRows[0],{...intakeRows[1],sourceRef:'https://example.test/private'}]})).statusCode,400);
    const initialImportPreview=await call('POST',intakePreviewPath,manager,{rows:intakeRows});
    assert.equal(initialImportPreview.statusCode,200,initialImportPreview.body);
    assert.equal((await call('GET','/documents/'+intakeRows[0].documentId,manager)).statusCode,404);
    const competingIndex=await call('PUT','/documents/'+randomUUID()+'/versions/'+randomUUID(),manager,{title:intakeRows[1].title,sourceRef:'COMPETING-REF',note:'Verified competing fictional source.',expectedRevision:null});
    assert.equal(competingIndex.statusCode,201,competingIndex.body);
    const indexImportPath='/index-import/'+randomUUID(),staleIndexCommand={...initialImportPreview.json(),sourceConfirmed:true};
    assert.equal((await call('PUT',indexImportPath,manager,staleIndexCommand)).statusCode,409);
    assert.equal((await call('GET','/documents/'+intakeRows[0].documentId,manager)).statusCode,404);
    const correctedIntake=[intakeRows[0],{...intakeRows[1],title:'Synthetic replacement collection reference'}];
    const approvedIntake=await call('POST',intakePreviewPath,manager,{rows:correctedIntake});
    assert.equal(approvedIntake.statusCode,200,approvedIntake.body);
    const exactIndexCommand={...approvedIntake.json(),sourceConfirmed:true};
    assert.equal((await call('POST',indexImportPath+'/recover',manager,exactIndexCommand)).statusCode,409);
    const exactIntakePair=await Promise.all([1,2].map(()=>call('PUT',indexImportPath,manager,exactIndexCommand)));
    assert.deepEqual(exactIntakePair.map(r=>r.statusCode).sort(),[200,201],exactIntakePair.map(r=>r.body).join(' '));
    assert.deepEqual(exactIntakePair[0].json(),exactIntakePair[1].json());
    assert.equal(exactIntakePair[0].json().documents.length,2);
    const importedDoc=await call('PUT','/documents/'+correctedIntake[0].documentId+'/versions/'+randomUUID(),manager,{title:correctedIntake[0].title,expectedRevision:1,sourceRef:'INTAKE-REF-NEW',note:'Verified later fictional version.'});
    assert.equal(importedDoc.statusCode,201,importedDoc.body);
    assert.deepEqual((await call('POST',indexImportPath+'/recover',manager,{...exactIndexCommand,rows:[...exactIndexCommand.rows].reverse()})).json(),exactIntakePair[0].json());
    assert.equal((await call('POST',indexImportPath+'/recover',reviewer,exactIndexCommand)).statusCode,409);
    assert.equal((await call('POST',indexImportPath+'/recover',manager,{...exactIndexCommand,rows:[exactIndexCommand.rows[0],{...exactIndexCommand.rows[1],note:'Different proposed note.'}]})).statusCode,409);
    const editionA=importedDoc.json(),editionB=exactIntakePair[0].json().documents.find((d:{id:string})=>d.id===correctedIntake[1].documentId);
    const preparationBeforeBatch=randomUUID(),preparationBody={documentId:editionA.id,revision:editionA.revision,digest:editionA.digest,officerId:reviewer.id,purpose:'Prepare this original verified internal source for separate review.'};
    assert.equal((await call('PUT',req(preparationBeforeBatch),manager,preparationBody)).statusCode,201);
    const editionRows=[editionA,editionB].map((d:{id:string;revision:number;digest:string},i:number)=>({documentId:d.id,versionId:randomUUID(),expectedRevision:d.revision,expectedDigest:d.digest,sourceRef:'EDITION-BATCH-'+(i+1),note:'Verified successor reference in the fictional policy collection.'}));
    const editionPreviewPath='/edition-batches/preview',editionBatchPath='/edition-batches/'+randomUUID();
    assert.equal((await call('POST',editionPreviewPath,vendor,{rows:editionRows})).statusCode,403);
    assert.equal((await call('POST',editionPreviewPath,reviewer,{rows:editionRows})).statusCode,404);
    assert.equal((await call('POST',editionPreviewPath,manager,{rows:[editionRows[0],{...editionRows[1],expectedDigest:'0'.repeat(64)}]})).statusCode,409);
    const editionPreview=await call('POST',editionPreviewPath,manager,{rows:editionRows});assert.equal(editionPreview.statusCode,200,editionPreview.body);
    assert.equal((await call('GET','/documents/'+editionA.id,manager)).json().versions[0].revision,editionA.revision);
    const competingEdition=await call('PUT','/documents/'+editionB.id+'/versions/'+randomUUID(),manager,{title:editionB.title,expectedRevision:editionB.revision,sourceRef:'EDITION-INDIVIDUAL',note:'Verified separately advanced fictional index edition.'});assert.equal(competingEdition.statusCode,201,competingEdition.body);
    const staleEditionCommand={rows:editionPreview.json().rows,previewDigest:editionPreview.json().previewDigest,eachEditionReviewed:true};
    assert.equal((await call('PUT',editionBatchPath,manager,staleEditionCommand)).statusCode,409);
    assert.equal((await call('GET','/documents/'+editionA.id,manager)).json().versions[0].revision,editionA.revision);
    const freshRows=[editionRows[0],{...editionRows[1],expectedRevision:competingEdition.json().revision,expectedDigest:competingEdition.json().digest}];
    const refreshedEditions=await call('POST',editionPreviewPath,manager,{rows:freshRows});assert.equal(refreshedEditions.statusCode,200,refreshedEditions.body);
    const editionCommand={rows:refreshedEditions.json().rows,previewDigest:refreshedEditions.json().previewDigest,eachEditionReviewed:true};
    assert.equal((await call('POST',editionBatchPath+'/recover',manager,editionCommand)).statusCode,409);
    const editionRace=await Promise.all([call('PUT',editionBatchPath,manager,editionCommand),call('PUT',editionBatchPath,manager,editionCommand)]);
    assert.deepEqual(editionRace.map(r=>r.statusCode).sort(),[200,201],editionRace.map(r=>r.body).join('\n'));assert.deepEqual(editionRace[0].json(),editionRace[1].json());
    const editionProof=editionRace[0].json();assert.equal(editionProof.documents.length,2);
    assert.ok(freshRows.every(r=>editionProof.documents.some((d:{id:string;revision:number;versionId:string;sourceRef:string})=>d.id===r.documentId&&d.revision===r.expectedRevision+1&&d.versionId===r.versionId&&d.sourceRef===r.sourceRef)));
    const heldPreparation=(await call('GET',req(preparationBeforeBatch),reviewer)).json();assert.equal(heldPreparation.request.requestedRevision,editionA.revision);assert.equal(heldPreparation.request.requestedDigest,editionA.digest);assert.equal(heldPreparation.request.state,'open');
    const latestEdition=editionProof.documents.find((d:{id:string})=>d.id===editionA.id);
    assert.equal((await call('PUT','/documents/'+latestEdition.id+'/versions/'+randomUUID(),manager,{title:latestEdition.title,expectedRevision:latestEdition.revision,sourceRef:'EDITION-LATER-REF',note:'Verified later independent fictional edition.'})).statusCode,201);
    assert.deepEqual((await call('POST',editionBatchPath+'/recover',manager,{...editionCommand,rows:[...editionCommand.rows].reverse()})).json(),editionProof);
    assert.equal((await call('POST',editionBatchPath+'/recover',reviewer,editionCommand)).statusCode,409);
    assert.equal((await call('PUT',editionBatchPath,manager,{...editionCommand,rows:[editionCommand.rows[0],{...editionCommand.rows[1],note:'Altered request cannot change retained batch.'}]})).statusCode,409);
    const targetBatchRequests=[randomUUID(),randomUUID()];
    for(const [i,id] of targetBatchRequests.entries()){const openedTarget=await call('PUT',req(id),manager,{...open,documentId,revision:3,digest:v3.json().digest,purpose:'Separate fictional preparation target request '+i});assert.equal(openedTarget.statusCode,201,openedTarget.body);}
    const targetBatchPath='/preparation-target-batches/'+randomUUID(),targetBatchInput={entries:targetBatchRequests.map(requestId=>({requestId,eventId:randomUUID(),expectedVersion:1,documentDigest:v3.json().digest,expectedSequence:0})),dueOn:new Date(Date.now()+259200000).toISOString().slice(0,10),reason:'Prepare separate records for the internal working session.',eachInternalTargetConfirmed:true};
    assert.equal((await call('PUT',targetBatchPath,reviewer,targetBatchInput)).statusCode,404);
    assert.equal((await call('PUT',targetBatchPath,manager,{...targetBatchInput,entries:[targetBatchInput.entries[0],{...targetBatchInput.entries[1],expectedVersion:99}]})).statusCode,409);
    assert.equal((await call('GET',req(targetBatchRequests[0]),manager)).json().preparationTarget,undefined);
    const targetBatchProof=await call('PUT',targetBatchPath,manager,targetBatchInput);assert.equal(targetBatchProof.statusCode,201,targetBatchProof.body);
    assert.equal(targetBatchProof.json().receipts.length,2);
    for(const id of targetBatchRequests)assert.equal((await call('GET',req(id),reviewer)).json().preparationTarget.dueOn,targetBatchInput.dueOn);
    assert.deepEqual((await call('POST',targetBatchPath+'/recover',manager,targetBatchInput)).json(),targetBatchProof.json());




  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_policy_index','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
