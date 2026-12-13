import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import {openFixturePeriodStore,signFixtureCommand} from '../fixtures/hoa-journal-period-close.mjs';

test('Signed finite synthetic period closes once; operating and reserve trial evidence stays immutable',async()=>{
  const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
  const scope='FIX-HOA-'+randomBytes(5).toString('hex').toUpperCase();
  const other=scope+'-OTHER',period='2026-06';
  const [a,b,c,d]=['FIX-STAFF-A','FIX-STAFF-B','FIX-STAFF-C','FIX-STAFF-D'];
  const staff=[a,b,c,d];
  const keys=new Map([scope,other].map(s=>[s,new Map(staff.map(actor=>[actor,randomBytes(32).toString('hex')]))]));
  const makeSign=(s,actor,operation,...rest)=>signFixtureCommand(keys.get(s).get(actor),[s,actor,operation,...rest]);
  let opened=false;
  try{
    const store=await openFixturePeriodStore(pool,keys);
    opened=true;
    await store.seed(scope,period,staff,['FIX-SRC-A','FIX-SRC-B','FIX-SRC-REVERSE']);
    const append=event=>store.append(scope,period,event.actor,event,makeSign(scope,event.actor,'append',period,event));
    const preview=(actor=c)=>store.preview(scope,period,actor,makeSign(scope,actor,'preview',period));
    const close=(actor,ref,expected)=>store.close(scope,period,actor,ref,expected,makeSign(scope,actor,'close',period,ref,expected));
    assert.deepEqual(await preview(),{available:false,missing:3,pending:0});
    await assert.rejects(close(c,'FIX-CLOSE','no snapshot'),/Complete exact/);
    await assert.rejects(store.preview(other,period,c,makeSign(scope,c,'preview',period)),/not authorized/);
    await assert.rejects(store.preview(other,period,c,makeSign(other,c,'preview',period)),/not authorized/);
    const cash={type:'propose',ref:'FIX-ENTRY-A',actor:a,source:'FIX-SRC-A',fund:'operating',lines:[
      {account:'operating-cash',side:'debit',cents:505},{account:'operating-income',side:'credit',cents:505}]};
    const reserve={type:'propose',ref:'FIX-ENTRY-B',actor:a,source:'FIX-SRC-B',fund:'reserve',lines:[
      {account:'reserve-cash',side:'debit',cents:109},{account:'reserve-contribution',side:'credit',cents:109}]};
    const reversal={type:'reverse',ref:'FIX-ENTRY-REV',actor:a,source:'FIX-SRC-REVERSE',original:cash.ref};
    const injectApproval=(entry,payload)=>append({type:'approve',entry:entry.ref,reviewRef:entry.ref+'-CHECK',actor:b,
      expected:payload.entries.find(e=>e.ref===entry.ref).entryHash});
    await assert.rejects(append({...cash,source:'FIX-UNEXPECTED'}),/Unexpected source/);
    const initial=await append(cash);
    assert.deepEqual(await preview(),{available:false,missing:2,pending:1});
    await injectApproval(cash,initial);
    const result=await append(reserve);
    await injectApproval(reserve,result);
    const correction=await append(reversal);
    assert.deepEqual(await preview(),{available:false,missing:0,pending:1});
    await injectApproval(reversal,correction);
    await injectApproval(reversal,correction);
    const pending=await preview();
    assert.equal(pending.available,true);
    assert.deepEqual(pending.trials.map(t=>[t.fund,t.debitCents,t.creditCents]),[['operating',0,0],['reserve',109,109]]);
    assert.equal(pending.closePolicy,'unverified');
    assert.equal(pending.bookkeeperApproval,'not provided');
    assert.equal(pending.externalSourceVerification,'unverified');
    await assert.rejects(close(a,'FIX-ATTEMPT',pending.snapshotHash),/independent/);
    await assert.rejects(close(c,'FIX-ATTEMPT','0'.repeat(64)),/Complete exact/);
    const candidates=[[c,'FIX-CLOSE-A'],[d,'FIX-CLOSE-B']];
    const race=await Promise.allSettled(candidates.map(([actor,key])=>close(actor,key,pending.snapshotHash)));
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
    const winner=race.find(r=>r.status==='fulfilled').value;
    assert.match(winner.receiptHash,/^[a-f0-9]{64}$/);
    assert.deepEqual(await close(winner.actor,winner.closeRef,pending.snapshotHash),winner);
    const restarted=await openFixturePeriodStore(pool,keys);
    assert.deepEqual(await restarted.preview(scope,period,c,makeSign(scope,c,'preview',period)),winner);
    await assert.rejects(append({...cash,ref:'FIX-REOPEN-TRY'}),/immutable/);
    await assert.rejects(store.seed(scope,period,staff,['FIX-DIFFERENT-SOURCE']),/already exists/);
    assert.deepEqual(await preview(),winner);
  }finally{
    if(opened)await pool.query('DELETE FROM fixture_hoa_journal_periods WHERE scope=$1 AND period=$2',[scope,period]);
    await pool.end();
  }
});
