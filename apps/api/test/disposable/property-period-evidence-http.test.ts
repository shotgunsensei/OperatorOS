import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { databasePool, db } from '../../src/db.js';
import { moduleWorkflowItems, tenantModules, tenantUsers, tenantUserModuleAccess } from '../../src/schema.js';
import { applyPropertyCasesSchema } from '../../src/lib/industry/property-cases-db.js';
import {applyPropertyHistoricalVendorRefSchema,verifyPropertyHistoricalVendorRefSchema} from '../../src/lib/industry/property-vendor-historical-ref.js';
import {applyPropertyVendorWorkSchema} from '../../src/lib/industry/property-vendor-work.js';
import {applyPropertyVendorCloseoutSchema} from '../../src/lib/industry/property-vendor-closeout.js';
import { cleanupModule, cleanupUser, createTestModule, createTestUser, ensureSchemaReady } from '../_setup.js';

import {applyPropertyOwnershipSchema} from '../../src/lib/industry/property-ownership.js';
import {applyPropertyAssessmentReviewSchema} from '../../src/lib/industry/property-assessment-review.js';
import {applyPropertyReceivableReviewSchema} from '../../src/lib/industry/property-receivable-review.js';
import {applyPropertyPeriodEvidenceSchema} from '../../src/lib/industry/property-period-evidence.js';
import {mountPropertyPeriodEvidenceIfEnabled} from '../../src/routes/property-period-evidence-routes.js';
const slug='hoa-property-management';
const base='/v1/modules/'+slug+'/vendor-historical-refs';
type FixtureUser=Awaited<ReturnType<typeof createTestUser>>;

test('signed exact same-unit period packet freezes separate evidence and independent review', async ()=>{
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
  await applyPropertyVendorWorkSchema(databasePool);
  await applyPropertyVendorCloseoutSchema(databasePool);
  await applyPropertyHistoricalVendorRefSchema(databasePool);
  await applyPropertyHistoricalVendorRefSchema(databasePool);
  await verifyPropertyHistoricalVendorRefSchema(databasePool);
  await applyPropertyOwnershipSchema(databasePool);
  await applyPropertyAssessmentReviewSchema(databasePool);
  await applyPropertyReceivableReviewSchema(databasePool);
  await applyPropertyPeriodEvidenceSchema(databasePool);
  await applyPropertyPeriodEvidenceSchema(databasePool);
  process.env.SESSION_SECRET ||= 'hoa-private-case-disposable-test-only';
  const users:FixtureUser[]=[];
  const tenants:string[]=[];
  const modules:string[]=[];
  let app:FastifyInstance | undefined;
  try {
    for(let index=0;index<6;index++) users.push(await createTestUser());
    const [manager,resident,reviewer,vendor,outsider,secondary]=users;
    const tenant=manager.currentTenantId;
    tenants.push(tenant, outsider.currentTenantId);
    const module = await createTestModule(slug);
    modules.push(module.id);
    await db.insert(tenantUsers).values([resident,reviewer,vendor,secondary].map(user=>({
      tenantId:tenant,userId:user.id,role:user===reviewer||user===secondary?'admin' as const:'member' as const,
    })));
    await db.insert(tenantModules).values(tenants.map(tenantId=>({
      tenantId,moduleId:module.id,status:'enabled' as const,source:'admin' as const,allowAllMembers:true,
    })));
    await db.insert(tenantUserModuleAccess).values([resident,reviewer,vendor,secondary].map(user=>({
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
    await registerModuleShellRoutes(app,{OPERATOROS_HOA_VENDOR_REFERENCE_ENABLED:'1',OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED:'1'});
    assert.equal(await mountPropertyPeriodEvidenceIfEnabled(app,{}),'disabled');
    assert.equal(await mountPropertyPeriodEvidenceIfEnabled(app,{OPERATOROS_HOA_PERIOD_EVIDENCE_ENABLED:'1',
      OPERATOROS_HOA_RECEIVABLE_SOURCE_REVIEW_ENABLED:'1',OPERATOROS_HOA_VENDOR_REFERENCE_ENABLED:'1'}),'registered');
    const {mountPropertyJournalRehearsal}=await import('../../src/routes/property-journal-rehearsal-routes.js');
    assert.equal(await mountPropertyJournalRehearsal(app,tenant,{}),false);
    assert.equal(await mountPropertyJournalRehearsal(app,tenant,process.env),true);
    await app.ready();
    const api=app;
    const signed=(user:FixtureUser,tenantId=tenant)=>({
      authorization:'Bearer '+signToken({userId:user.id,email:user.email,role:user.role,tokenVersion:user.tokenVersion,sessionType:'platform'}),
      'x-tenant-id':tenantId,
    });
    const call=(method:'GET'|'PUT',path:string,user:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:base+path,payload,headers:signed(user,tenantId)});
    const work='/v1/modules/'+slug+'/vendor-work/';
    const closeout='/v1/modules/'+slug+'/vendor-closeout-reviews/';
    const operate=(base:string,path:string,user:FixtureUser,payload:Record<string,unknown>)=>
      api.inject({method:'PUT',url:base+path,payload,headers:signed(user)});
    const restricted=await api.inject({method:'PUT',url:'/v1/modules/'+slug+'/private-cases/portal-only/'+vendor.id,headers:signed(manager),payload:{}});
    assert.equal(restricted.statusCode,200,restricted.body);
    const enabled=await call('GET','/access',manager);
    assert.deepEqual(enabled.json(),{enabled:true});
    assert.equal(enabled.headers['cache-control'],'no-store');
    assert.equal((await call('GET','/access',vendor)).statusCode,403);
    const {mountPropertyHistoricalVendorRefIfEnabled}=await import('../../src/lib/industry/property-vendor-historical-ref-integration.js');
    const disabled=Fastify();
    try{
      assert.equal(await mountPropertyHistoricalVendorRefIfEnabled(disabled,{}),'disabled');
      assert.equal((await disabled.inject({method:'GET',url:base+'/access'})).statusCode,404);
    }finally{await disabled.close();}

    const jobId=randomUUID(),reviewId=randomUUID(),refId=randomUUID();
    const dispatched=await operate(work,jobId,manager,{unitId:unit.id,vendorId:vendor.id,instructions:'Inspect the synthetic exterior guard.'});
    assert.equal(dispatched.statusCode,201,dispatched.body);
    const quote=await operate(closeout,reviewId,manager,{jobId,quoteReference:'FIXTURE-QUOTE-A',quoteCents:10001});
    assert.equal(quote.statusCode,201,quote.body);
    assert.deepEqual((await call('GET','',manager)).json().reviewedInvoices,[]);
    const pending={reviewId,sourceDigest:'0'.repeat(64),referenceCode:'FICTIONAL-REF-A',amountCents:10789,occurredOn:'2025-08-03',evidenceOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+refId,manager,pending)).statusCode,409);
    assert.equal((await operate(work,jobId+'/proof',vendor,{proof:'Synthetic accepted work proof.'})).statusCode,200);
    assert.equal((await operate(work,jobId+'/accept',manager,{})).statusCode,200);
    const invoice=await operate(closeout,reviewId+'/invoice',manager,{invoiceReference:'FIXTURE-INVOICE-A',invoiceCents:10789,varianceReason:'Synthetic variance.'});
    assert.equal(invoice.statusCode,200,invoice.body);
    assert.deepEqual((await call('GET','',manager)).json().reviewedInvoices,[]);
    const reviewed=await operate(closeout,reviewId+'/confirm',reviewer,{digest:invoice.json().digest,internalOnlyConfirmed:true});
    assert.equal(reviewed.statusCode,200,reviewed.body);
    const [eligible]=(await call('GET','',manager)).json().reviewedInvoices;
    assert.equal(eligible.id,reviewId);
    assert.equal(eligible.invoiceCents,10789);
    const body={...pending,sourceDigest:eligible.sourceDigest};
    assert.equal((await call('PUT','/'+refId,vendor,body)).statusCode,403);
    assert.equal((await call('PUT','/'+refId,manager,{...body,amountCents:10001})).statusCode,409);
    assert.equal((await call('PUT','/'+refId,manager,{...body,occurredOn:'2099-01-01'})).statusCode,409);
    assert.equal((await call('PUT','/'+refId,manager,{...body,referenceCode:'https://example.test/private'})).statusCode,400);
    const proposed=await call('PUT','/'+refId,manager,body);
    assert.equal(proposed.statusCode,201,proposed.body);
    assert.equal(proposed.headers['cache-control'],'no-store');
    assert.deepEqual((await call('PUT','/'+refId,manager,body)).json(),proposed.json());
    assert.equal((await call('PUT','/'+randomUUID(),manager,{...body,referenceCode:'DIFFERENT-REFERENCE'})).statusCode,409);
    assert.equal((await call('GET','/'+refId,vendor)).statusCode,403);
    assert.equal((await call('GET','/'+refId,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    const verification={digest:proposed.json().digest,note:'Matched to historical synthetic reference only.',evidenceOnlyConfirmed:true};
    assert.equal((await call('PUT','/'+refId+'/verify',manager,verification)).statusCode,409);
    assert.equal((await call('PUT','/'+refId+'/verify',reviewer,{...verification,digest:'0'.repeat(64)})).statusCode,409);
    assert.equal((await call('GET','/'+refId,reviewer)).json().canVerify,true);
    const result=await Promise.all([1,2].map(()=>call('PUT','/'+refId+'/verify',reviewer,verification)));
    assert.ok(result.every(r=>r.statusCode===200),result.map(r=>r.body).join('\n'));
    assert.deepEqual(result[0].json(),result[1].json());
    assert.match(result[0].json().verificationHash,/^[a-f0-9]{64}$/);
    assert.equal(result[0].json().amountCents,10789);
    assert.equal(result[0].json().providerStatus,undefined);
    assert.equal((await call('PUT','/'+refId+'/verify',reviewer,{...verification,note:'Attempt to change the immutable verification.'})).statusCode,409);
    const assessmentId=randomUUID();
    const ownership='/v1/modules/'+slug+'/primary-owner-ledger/';
    const assessment='/v1/modules/'+slug+'/assessment-reviews/';
    const receivable='/v1/modules/'+slug+'/receivable-source-review/'+assessmentId+'/units/'+unit.id;
    const previousOwner=randomUUID();
    const owned=await operate(ownership,unit.id+'/transfers/'+previousOwner,manager,
      {ownerAccountId:resident.id,effectiveOn:'2025-01-01',expectedPriorId:null,sourceConfirmed:true});
    assert.equal(owned.statusCode,201,owned.body);
    const frozen=await operate(assessment,assessmentId,manager,{effectiveOn:'2025-08-02',label:'Synthetic assessed-source evidence',
      centsPerUnit:4267,unitIds:[unit.id]});
    assert.equal(frozen.statusCode,201,frozen.body);
    const confirmed=await operate(assessment,assessmentId+'/confirm',reviewer,
      {reviewDigest:frozen.json().reviewDigest,internalOnlyConfirmed:true});
    assert.equal(confirmed.statusCode,200,confirmed.body);
    const attested=await operate(receivable,'/entries/'+randomUUID(),manager,
      {reviewDigest:frozen.json().reviewDigest,referenceToken:'REF-FIXTURE11',enteredCents:4267,historicalSourceAttested:true});
    assert.equal(attested.statusCode,201,attested.body);
    const witness=await operate(receivable,'/review',reviewer,{receiptHash:attested.json().receiptHash,independentEvidenceReviewed:true});
    assert.equal(witness.statusCode,200,witness.body);
    const packetBase='/v1/modules/'+slug+'/period-evidence-packets/';
    const make=(method:'GET'|'PUT',target:string,by:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url:packetBase+target,payload,headers:signed(by,tenantId)});
    const exactChoices='source-choices/'+unit.id+'/'+assessmentId+'?month=2025-08';
    const options=await make('GET',exactChoices,manager);
    assert.equal(options.statusCode,200,options.body);
    assert.deepEqual(options.json().sources,[{id:refId,date:'2025-08-03',cents:10789,receipt:result[0].json().verificationHash}]);
    assert.equal(options.json().assessment.receipt,witness.json().reviewHash);
    assert.equal(options.json().coverage,'ready-to-record');
    assert.deepEqual(options.json().packets,[]);
    assert.equal((await make('GET',exactChoices,vendor)).statusCode,403);
    assert.equal((await make('GET',exactChoices,outsider,undefined,outsider.currentTenantId)).statusCode,404);
    assert.equal((await make('GET',exactChoices.replace(unit.id,randomUUID()),manager)).statusCode,404);
    const capability=await api.inject({method:'GET',url:receivable,headers:signed(manager)});
    assert.equal(capability.json().periodEvidenceAvailable,true);
    const packetId=randomUUID(),packetPath=unit.id+'/'+packetId;
    const request={month:'2025-08',assessmentId,vendorEvidenceId:refId,assessmentSeal:witness.json().reviewHash,vendorSeal:result[0].json().verificationHash,
      limitedEvidenceConfirmed:true};
    assert.equal((await make('PUT',packetPath,vendor,request)).statusCode,403);
    assert.equal((await make('PUT',packetPath,outsider,request,outsider.currentTenantId)).statusCode,404);
    assert.equal((await make('PUT',packetPath,manager,{...request,month:'2025-09'})).statusCode,409);
    assert.equal((await make('PUT',packetPath,manager,{...request,vendorSeal:'0'.repeat(64)})).statusCode,409);
    const parallel=await Promise.all([make('PUT',packetPath,manager,request),make('PUT',packetPath,manager,request)]);
    const created=parallel.find(r=>r.statusCode===201);
    assert.ok(created,parallel.map(r=>r.body).join('\n'));
    assert.ok(parallel.every(r=>[200,201,409].includes(r.statusCode)));
    const expected=created.json(), retry=await make('PUT',packetPath,manager,request);
    assert.equal(retry.statusCode,200,retry.body);
    assert.deepEqual(retry.json(),expected);
    assert.equal(expected.evidence.assessment.cents,4267);
    assert.equal(expected.evidence.vendor.cents,10789);
    assert.equal(expected.noPostingOrBalances,true);
    assert.ok(!created.body.includes(resident.id)&&!created.body.includes(vendor.id));
    assert.equal((await make('PUT',unit.id+'/'+randomUUID(),manager,request)).statusCode,409);
    const others=await make('GET',exactChoices,reviewer);
    assert.equal(others.statusCode,200,others.body);
    assert.equal(others.json().packets[0].id,packetId);
    assert.equal(others.json().coverage,'already-in-packets');
    assert.equal(others.json().packets[0].reviewState,'ready-for-review');
    assert.equal((await make('GET',exactChoices,manager)).json().packets[0].reviewState,'independent-manager-needed');
    assert.equal((await make('GET',packetPath,reviewer)).json().canReview,true);
    assert.equal((await make('GET',packetPath,manager)).json().canReview,false);
    const approval={proposalHash:expected.proposalHash,independentScopeConfirmed:true};
    assert.equal((await make('PUT',packetPath+'/review',manager,approval)).statusCode,403);
    const verified=await make('PUT',packetPath+'/review',reviewer,approval);
    assert.equal(verified.statusCode,200,verified.body);
    assert.match(verified.json().reviewHash,/^[a-f0-9]{64}$/);
    assert.deepEqual((await make('PUT',packetPath+'/review',reviewer,approval)).json(),verified.json());
    const ready=await make('GET',packetPath,manager);
    assert.equal(ready.json().sourceCurrent,true);
    assert.equal(ready.json().vendorSourceId,refId);
    const exactOriginal=await call('GET','/'+refId,manager);
    assert.equal(exactOriginal.statusCode,200,exactOriginal.body);
    assert.equal(exactOriginal.json().reference.verificationHash,ready.json().evidence.vendor.receipt);
    assert.equal((await make('GET',exactChoices,manager)).json().packets[0].reviewState,'reviewed');

    const journal='/v1/modules/'+slug+'/journal-draft-rehearsal/'+packetPath+'/operating';
    const entry=(method:'GET'|'PUT',url:string,by:FixtureUser,payload?:Record<string,unknown>,tenantId=tenant)=>
      api.inject({method,url,payload,headers:signed(by,tenantId)});
    const journalInput={packetReviewHash:verified.json().reviewHash,draftOnly:true,lines:[
      {side:'credit',account:'OP-CASH',cents:12550},
      {side:'debit',account:'OP-REPAIRS',cents:10000},
      {side:'debit',account:'OP-UTILITIES',cents:2550},
    ]};
    const journalRead=journal+'?packetReviewHash='+journalInput.packetReviewHash;
    assert.equal((await entry('GET',journalRead,manager)).statusCode,404);
    assert.equal((await entry('PUT',journal,vendor,journalInput)).statusCode,403);
    assert.equal((await entry('PUT',journal,resident,journalInput)).statusCode,403);
    assert.equal((await entry('PUT',journal,outsider,journalInput,outsider.currentTenantId)).statusCode,404);
    assert.equal((await entry('PUT',journal,manager,{...journalInput,packetReviewHash:'0'.repeat(64)})).statusCode,409);
    assert.equal((await entry('PUT',journal,manager,{...journalInput,draftOnly:false})).statusCode,400);
    assert.equal((await entry('PUT',journal,manager,{...journalInput,lines:[...journalInput.lines.slice(0,2),{side:'debit',account:'RS-CASH',cents:2550}]})).statusCode,400);
    assert.equal((await entry('PUT',journal,manager,{...journalInput,lines:[...journalInput.lines.slice(0,2),{side:'debit',account:'OP-UTILITIES',cents:2549}]})).statusCode,400);
    const draftRace=await Promise.all([entry('PUT',journal,manager,journalInput),entry('PUT',journal,manager,journalInput)]);
    assert.ok(draftRace.some(r=>r.statusCode===201),draftRace.map(r=>r.body).join(' '));
    assert.ok(draftRace.every(r=>[200,201,409].includes(r.statusCode)),draftRace.map(r=>r.body).join(' '));
    const draft=draftRace.find(r=>r.statusCode===201)!.json();
    assert.equal(draft.status,'draft');
    assert.equal(draft.debitCents,12550);
    assert.equal(draft.creditCents,12550);
    assert.equal(draft.noPostingOrBalances,true);
    assert.deepEqual((await entry('PUT',journal,manager,{...journalInput,lines:[...journalInput.lines].reverse()})).json(),draft);
    assert.equal((await entry('PUT',journal,manager,{...journalInput,lines:[
      {side:'credit',account:'OP-CASH',cents:100},{side:'debit',account:'OP-UTILITIES',cents:100},
    ]})).statusCode,409);
    const draftRows=()=>databasePool.query(`SELECT id, status, data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug='hoa-private-journal-rehearsal' AND item_type='synthetic_journal_draft_v1'
      ORDER BY id`,[tenant]).then(r=>r.rows);
    const prepared=await draftRows();
    assert.equal(prepared.length,1);
    const decision={packetReviewHash:journalInput.packetReviewHash,draftDigest:draft.digest,decision:'accepted',reviewedOnly:true};
    assert.equal((await entry('PUT',journal+'/review',manager,decision)).statusCode,403);
    assert.equal((await entry('PUT',journal+'/review',reviewer,{...decision,draftDigest:'a'.repeat(64)})).statusCode,409);
    const proposals=[{by:reviewer,input:decision},{by:secondary,input:{...decision,decision:'returned'}}];
    const compared=await Promise.all(proposals.map(v=>entry('PUT',journal+'/review',v.by,v.input)));
    assert.deepEqual(compared.map(r=>r.statusCode).sort(),[201,409],compared.map(r=>r.body).join(' '));
    const winnerIndex=compared.findIndex(r=>r.statusCode===201);
    const winner=proposals[winnerIndex]!,loser=proposals[1-winnerIndex]!;
    const reviewedDraft=compared[winnerIndex]!.json();
    assert.equal(reviewedDraft.status,winner.input.decision);
    assert.equal(reviewedDraft.noPostingOrBalances,true);
    assert.deepEqual((await entry('PUT',journal+'/review',winner.by,winner.input)).json(),reviewedDraft);
    assert.equal((await entry('PUT',journal+'/review',loser.by,winner.input)).statusCode,409);
    assert.equal((await entry('PUT',journal+'/review',loser.by,loser.input)).statusCode,409);
    const savedReviews=await databasePool.query(`SELECT created_by_user_id,data FROM module_workflow_items
      WHERE tenant_id=$1 AND module_slug='hoa-private-journal-rehearsal' AND item_type='synthetic_journal_review_v1'`,[tenant]);
    assert.equal(savedReviews.rows.length,1);
    assert.equal(savedReviews.rows[0].created_by_user_id,winner.by.id);
    assert.equal(savedReviews.rows[0].data.decision,winner.input.decision);
    assert.deepEqual(await draftRows(),prepared);
    const internal=await entry('GET',journalRead,manager);
    assert.equal(internal.headers['cache-control'],'private, no-store');
    assert.deepEqual(internal.json(),reviewedDraft);
    assert.ok(!internal.body.includes(vendor.id)&&!internal.body.includes(resident.id)&&!internal.body.includes(manager.id));
    assert.deepEqual((await make('GET',packetPath,manager)).json(),ready.json());

    assert.equal((await operate(work,jobId+'/revoke',manager,{})).statusCode,200);
    assert.equal((await entry('GET',journalRead,manager)).statusCode,409);
    assert.equal((await entry('PUT',journal+'/review',reviewer,decision)).statusCode,409);
    assert.deepEqual(await draftRows(),prepared);
    const held=await make('GET',exactChoices,manager);
    assert.equal(held.json().coverage,'no-current-verified-vendor');
    assert.equal(held.json().packets[0].reviewState,'source-changed');
    assert.equal((await make('GET',packetPath,manager)).json().vendorSourceId,null);
    await databasePool.query("UPDATE tenant_users SET role='admin' WHERE tenant_id=$1 AND user_id=$2",[tenant,resident.id]);
    assert.equal((await make('GET',packetPath,resident)).statusCode,403);
    const transferred=await operate(ownership,unit.id+'/transfers/'+randomUUID(),manager,
      {ownerAccountId:reviewer.id,effectiveOn:'2025-07-01',expectedPriorId:previousOwner,sourceConfirmed:true});
    assert.equal(transferred.statusCode,201,transferred.body);
    const archived=await make('GET',packetPath,manager);
    assert.equal(archived.statusCode,200,archived.body);
    assert.equal(archived.json().sourceCurrent,false);
    assert.equal(archived.json().reviewHash,verified.json().reviewHash);
    assert.equal(archived.json().vendorSourceId,null);
    assert.equal((await make('GET',packetPath,resident)).statusCode,403);
    assert.equal((await make('GET',packetPath,outsider,undefined,outsider.currentTenantId)).statusCode,404);
  } finally {
    await app?.close();
    if(tenants.length){
      for(const table of ['hoa_period_evidence_packets','hoa_assessment_reviews','hoa_unit_ownership_events','hoa_vendor_historical_refs','hoa_vendor_closeout_reviews','hoa_vendor_work','hoa_case_audit','hoa_private_cases','hoa_case_residents','hoa_case_portal_principals']){
        await databasePool.query('DELETE FROM '+table+' WHERE tenant_id=ANY($1)',[tenants]);
      }
      await db.delete(moduleWorkflowItems).where(inArray(moduleWorkflowItems.tenantId,tenants));
    }
    for(const user of users.reverse())await cleanupUser(user.id);
    for(const id of modules.reverse())await cleanupModule(id);
  }
});
