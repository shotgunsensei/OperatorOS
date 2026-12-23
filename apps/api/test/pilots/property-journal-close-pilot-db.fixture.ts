import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Pool} from 'pg';
import {applyPropertyJournalClosePilotSchema} from '../../src/lib/industry/property-journal-close-pilot-schema.js';
import {propertyJournalClosePilot} from '../../src/lib/industry/property-journal-close-pilot.js';
import {journalDigest,type Scope} from '../../src/lib/industry/property-journal-close-pilot-core.js';

// Explicit fixture, deliberately not part of the required API glob until the
// root integrates a provisioned disposable schema. No production database use.
test('disposable journal closes one reviewed period, retries exact original receipt and prevents post-close edits',async()=>{
 const url=process.env.HOA_CLOSE_FIXTURE_DATABASE_URL;
 assert.ok(url,'Provide the dedicated disposable HOA_CLOSE_FIXTURE_DATABASE_URL');
 assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
 const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');
 assert.equal(parsed.username,'church_fixture');assert.equal(parsed.pathname,'/operatoros_hoa_journal_close_test');
 const pool=new Pool({connectionString:url});const tenantId=randomUUID(),prep=randomUUID(),reviewer=randomUUID(),neighbor=randomUUID();
 const scope:Scope={tenantId,fund:'operating',period:'2026-12'};
 const actor={tenantId,actorId:prep},review={tenantId,actorId:reviewer};
 try{
  const db=await pool.connect();
  try{await applyPropertyJournalClosePilotSchema(db);await applyPropertyJournalClosePilotSchema(db);
   await db.query(`INSERT INTO hoa_journal_close_pilot.members(tenant_id,user_id,role) VALUES($1,$2,'preparer'),($1,$3,'reviewer'),($4,$3,'reviewer')`,[tenantId,prep,reviewer,neighbor]);
  }finally{db.release();}
  // This fixture has no platform users/tenants; the real optional route
  // separately locks current module/tenant authority inside the transaction.
  const service=propertyJournalClosePilot(pool,async(_db,a,role)=>a.tenantId===tenantId&&a.actorId===(role==='preparer'?prep:reviewer));
  const opening={type:'open',chartVersion:1,policyDigest:journalDigest('approved fixture policy'),openingSourceDigest:journalDigest('opening statement'),
   accounts:[{id:'bank',kind:'asset',bank:true,openingCents:1000},{id:'capital',kind:'equity',bank:false,openingCents:-1000},
   {id:'income',kind:'income',bank:false,openingCents:0}]};
  assert.deepEqual(await service.read(actor,scope),{role:'preparer',report:null});
  assert.equal(await service.read({tenantId:neighbor,actorId:reviewer},{...scope,tenantId:neighbor}),null);
  const requestId=randomUUID();
  const [first,duplicate]=await Promise.all([service.execute(actor,scope,requestId,opening),service.execute(actor,scope,requestId,opening)]);
  assert.ok(first);assert.ok(duplicate);assert.deepEqual(first.receipt,duplicate.receipt);
  assert.equal(await service.execute(actor,scope,requestId,{...opening,chartVersion:2}),null);
  assert.deepEqual((await service.readRequest(actor,scope,requestId))?.receipt,first.receipt);
  assert.equal(await service.readRequest(review,scope,requestId),null);
  const openReview=await service.execute(review,scope,randomUUID(),{type:'review-opening',openingDigest:first.report.openingDigest});assert.ok(openReview);
  const accepted=await service.execute(actor,scope,randomUUID(),{type:'entry',sourceDigest:journalDigest('deposit'),
   lines:[{accountId:'bank',side:'debit',cents:250},{accountId:'income',side:'credit',cents:250}]});
  assert.ok(accepted);const entry=accepted.report.entries[0];assert.equal(accepted.report.pendingEntries,1);
  assert.equal(await service.execute(actor,scope,randomUUID(),{type:'review-entry',entryId:entry.id,entryDigest:entry.digest}),null);
  assert.equal(await service.read({tenantId:neighbor,actorId:reviewer},{...scope,tenantId:neighbor}),null);
  assert.ok(await service.execute(review,scope,randomUUID(),{type:'review-entry',entryId:entry.id,entryDigest:entry.digest}));
  const reconciliation=await service.execute(actor,scope,randomUUID(),{type:'reconcile',accountId:'bank',
   statementDigest:journalDigest('statement'),statementEndingCents:1250,adjustments:[]});
  assert.ok(reconciliation?.report.snapshotDigest);
  const prepared=await service.execute(actor,scope,randomUUID(),{type:'prepare-close',snapshotDigest:reconciliation.report.snapshotDigest});
  assert.ok(prepared?.report.closeProposal);
  const close={type:'review-close',proposalId:prepared.report.closeProposal.id,snapshotDigest:prepared.report.closeProposal.snapshotDigest};
  const closeRequestId=randomUUID(),closed=await service.execute(review,scope,closeRequestId,close);
  assert.ok(closed);assert.equal(closed.report.status,'sealed-preview');assert.equal(closed.report.assets,1250);
  assert.deepEqual((await service.execute(review,scope,closeRequestId,close))?.receipt,closed.receipt);
  assert.equal(await service.execute(actor,scope,randomUUID(),{type:'entry',sourceDigest:journalDigest('late'),lines:entry.lines}),null);
  assert.deepEqual((await service.read(actor,scope))?.report,closed.report);
  assert.equal((await pool.query('SELECT count(*)::int n FROM hoa_journal_close_pilot.events WHERE tenant_id=$1',[tenantId])).rows[0].n,7);
  await assert.rejects(pool.query('UPDATE hoa_journal_close_pilot.events SET seq=1 WHERE tenant_id=$1',[tenantId]),{code:'55000'});
  await pool.query('UPDATE hoa_journal_close_pilot.members SET active=false WHERE tenant_id=$1 AND user_id=$2',[tenantId,prep]);
  assert.equal(await service.read(actor,scope),null);assert.equal(await service.readRequest(actor,scope,requestId),null);assert.equal(await service.execute(actor,scope,requestId,opening),null);
 }finally{await pool.end();}
});
