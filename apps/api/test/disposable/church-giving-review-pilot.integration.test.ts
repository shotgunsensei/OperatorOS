import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Pool } from 'pg';
import { prepareGivingPilotBatch, recordGivingPilotReview, readGivingPilotReview } from '../../src/lib/industry/church-giving-review-pilot.js';

const url = process.env.CHURCH_GIVING_FIXTURE_DATABASE_URL;
const request = (n:number) => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
test('anonymous CH-17 exact cents persist once, reopen and enforce independent reviewed membership', async () => {
  assert.ok(url,'Provision a fresh disposable giving fixture.');
  const target = new URL(url);
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(target.protocol,'postgresql:');
  assert.equal(target.username,'church_fixture');
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.equal(target.hostname,'127.0.0.1');
  assert.equal(target.pathname,'/operatoros_church_giving_test');
  const db = new Pool({connectionString:url});
  try {
    await db.query(await readFile(new URL('../fixtures/church-giving-review-schema.sql',import.meta.url),'utf8'));
    await db.query(`INSERT INTO church_giving_pilot.members(tenant_id,user_id,role) VALUES
      ('a','prep','preparer'),('a','review','reviewer'),('a','second','reviewer'),('b','review','reviewer')`);
    const prep={tenantId:'a',actorId:'prep'}, reviewer={tenantId:'a',actorId:'review'};
    const evidence=[{slot:1,cashCents:1234,checkCents:0},{slot:2,cashCents:1,checkCents:750}];
    assert.equal(await prepareGivingPilotBatch(db,prep,request(1),[{...evidence[0],donor:'DO NOT STORE'}]),null);
    assert.equal(await prepareGivingPilotBatch(db,prep,request(1),[{...evidence[0],cashCents:1.5}]),null);
    const prepared=await prepareGivingPilotBatch(db,prep,request(1),evidence);
    assert.ok(prepared);
    assert.deepEqual(await prepareGivingPilotBatch(db,prep,request(1),[...evidence].reverse()),prepared);
    assert.equal(await prepareGivingPilotBatch(db,prep,request(1),evidence.slice(0,1)),null);
    const {batchId,version}=prepared;
    const command={batchId,version,requestId:request(2),cashCents:1234,checkCents:751};
    assert.equal(await recordGivingPilotReview(db,prep,command),null);
    assert.equal(await recordGivingPilotReview(db,{...reviewer,tenantId:'b'},command),null);
    assert.equal(await recordGivingPilotReview(db,reviewer,{...command,version:2}),null);
    const [first,replay]=await Promise.all([recordGivingPilotReview(db,reviewer,command),recordGivingPilotReview(db,reviewer,command)]);
    assert.ok(first);
    assert.deepEqual(first,replay);
    assert.equal(first.result.state,'tender-mismatch');
    assert.equal(first.result.cashVarianceCents,-1);
    assert.equal(first.result.checkVarianceCents,1);
    assert.equal(await recordGivingPilotReview(db,reviewer,{...command,checkCents:750}),null);
    assert.equal(await recordGivingPilotReview(db,{...reviewer,actorId:'second'},{...command,requestId:request(3)}),null);
    assert.deepEqual(await readGivingPilotReview(db,prep,batchId),first);
    assert.equal(await readGivingPilotReview(db,{...reviewer,tenantId:'b'},batchId),null);
    assert.equal(await readGivingPilotReview(db,{...reviewer,actorId:'second'},batchId),null);
    await db.query("UPDATE church_giving_pilot.members SET active=false WHERE tenant_id='a' AND user_id='review'");
    assert.equal(await recordGivingPilotReview(db,reviewer,command),null);
    assert.equal(await readGivingPilotReview(db,reviewer,batchId),null);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM church_giving_pilot.reviews')).rows[0].n,1);
  } finally { await db.end(); }
});
