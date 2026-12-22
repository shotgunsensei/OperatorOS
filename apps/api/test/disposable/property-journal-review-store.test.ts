import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {Pool} from 'pg';
import {savePropertyJournalProposal,recordPropertyJournalReview,readPropertyJournalReview} from '../../src/lib/industry/property-journal-review-pilot.js';

const url=process.env.HOA_JOURNAL_FIXTURE_DATABASE_URL;
test('one split journal is independently reviewed without posting and reopens as historical if its exact source changes',{skip:!url},async()=>{
  const target=new URL(url!);
  assert.equal(process.env.PARITY_DATABASE_IS_DISPOSABLE,'1');
  assert.equal(target.hostname,'127.0.0.1');
  assert.equal(target.username,'church_fixture');
  assert.equal(target.pathname,'/operatoros_hoa_journal_test');
  const db=new Pool({connectionString:url});
  try{
    await db.query(await readFile(new URL('../fixtures/property-journal-review-pilot.sql',import.meta.url),'utf8'));
    await db.query(`INSERT INTO property_journal_pilot.members(tenant_id,user_id,role) VALUES
      ('a','prep','preparer'),('a','review','reviewer'),('a','other','reviewer'),('b','review','reviewer')`);
    const packetId=randomUUID(),staleId=randomUUID();
    const chart=[{id:'repair',normalSide:'debit'},{id:'roof',normalSide:'debit'},{id:'payable',normalSide:'credit'}];
    await db.query(`INSERT INTO property_journal_pilot.evidence(tenant_id,packet_id,revision,fund_id,period_id,chart_version,chart,current)
      VALUES ('a',$1,2,'reserve','2026-12',4,$3,true),('a',$2,1,'operating','2026-12',4,$3,false)`,[packetId,staleId,JSON.stringify(chart)]);
    const prep={tenantId:'a',actorId:'prep'},reviewer={tenantId:'a',actorId:'review'};
    const lines=[{accountId:'repair',side:'debit',cents:1201},{accountId:'roof',side:'debit',cents:6301},
      {accountId:'payable',side:'credit',cents:7502}];
    const input={packetId,revision:2,fundId:'reserve',periodId:'2026-12',chartVersion:4,requestId:randomUUID(),lines};
    for(const edit of [{revision:1},{fundId:'operating'},{periodId:'2026-11'},{chartVersion:3},{packetId:staleId,revision:1},
      {lines:[lines[0],{...lines[2],cents:1200}]},{lines:[lines[0],{...lines[2],accountId:'other',cents:1201}]},
      {lines:[{...lines[0],memo:'not accepted'},{...lines[2],cents:1201}]}]){
      assert.equal(await savePropertyJournalProposal(db,prep,{...input,...edit}),null);
    }
    assert.equal(await savePropertyJournalProposal(db,reviewer,input),null);
    const proposal=await savePropertyJournalProposal(db,prep,input);
    assert.ok(proposal);
    assert.equal(proposal.balancedCents,7502);
    assert.deepEqual(await savePropertyJournalProposal(db,prep,{...input,lines:[...lines].reverse()}),proposal);
    assert.equal(await savePropertyJournalProposal(db,prep,{...input,requestId:randomUUID()}),null);
    const command={proposalId:proposal.proposalId,packetId,revision:2,requestId:randomUUID()};
    assert.equal(await recordPropertyJournalReview(db,prep,command),null);
    assert.equal(await recordPropertyJournalReview(db,{...reviewer,tenantId:'b'},command),null);
    assert.equal(await recordPropertyJournalReview(db,reviewer,{...command,revision:1}),null);
    const [first,replay]=await Promise.all(Array.from({length:2},()=>recordPropertyJournalReview(db,reviewer,command)));
    assert.ok(first);
    assert.deepEqual(first,replay);
    assert.equal(first.state,'reviewed-not-posted');
    assert.deepEqual(await readPropertyJournalReview(db,prep,proposal.proposalId),first);
    assert.equal(await readPropertyJournalReview(db,{...reviewer,actorId:'other'},proposal.proposalId),null);
    await assert.rejects(db.query("UPDATE property_journal_pilot.evidence SET chart_version=5 WHERE packet_id=$1",[packetId]),{code:'55000'});
    await assert.rejects(db.query("UPDATE property_journal_pilot.proposals SET balanced_cents=1"),{code:'55000'});
    await assert.rejects(db.query("DELETE FROM property_journal_pilot.reviews"),{code:'55000'});
    await db.query('UPDATE property_journal_pilot.evidence SET current=false WHERE packet_id=$1',[packetId]);
    assert.equal(await recordPropertyJournalReview(db,reviewer,command),null);
    assert.deepEqual(await readPropertyJournalReview(db,prep,proposal.proposalId),{...first,state:'historical-not-posted'});
    assert.equal((await db.query('SELECT count(*)::int AS n FROM property_journal_pilot.reviews')).rows[0].n,1);
  }finally{await db.end();}
});
