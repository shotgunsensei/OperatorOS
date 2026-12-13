/** Test-only, disposable PostgreSQL backing for the HOA journal rehearsal. */
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {reviewFixtureJournal} from './hoa-journal-review.mjs';
const ref=/^FIX-[A-Z0-9-]{1,32}$/;
const supportedPeriod=/^20\d{2}-(?:0[1-9]|1[0-2])$/;
const isRef=value=>typeof value==='string'&&ref.test(value);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=message=>{throw new Error(message);};
const queryFields='staff,expected,events,report';

export function signFixtureCommand(key,payload){
  return createHmac('sha256',key).update(JSON.stringify(payload)).digest('hex');
}
export async function openFixturePeriodStore(pool,fixtureKeys){
  const url=new URL(pool.options.connectionString??'');
  const database=decodeURIComponent(url.pathname.slice(1));
  if(process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1'||url.protocol!=='postgresql:'&&url.protocol!=='postgres:'||
     !['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.search||url.hash||
     !/(?:^|[-_])(?:test|disposable)(?:[-_]|$)/i.test(database))fail('Disposable fixture database required');
  const check=await pool.query(`SELECT current_database()=$1 AND (inet_server_addr()<<='127.0.0.0/8'
    OR inet_server_addr()='::1') AS safe`,[database]);
  if(check.rows[0]?.safe!==true)fail('Disposable fixture connection required');
  await pool.query(`CREATE TABLE IF NOT EXISTS fixture_hoa_journal_periods(
    scope text NOT NULL CHECK(scope ~ '^FIX-[A-Z0-9-]{1,32}$'),
    period text NOT NULL CHECK(period ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
    staff jsonb NOT NULL CHECK(jsonb_typeof(staff)='array'),
    expected jsonb NOT NULL CHECK(jsonb_typeof(expected)='array'),
    events jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(events)='array'),
    report jsonb CHECK(jsonb_typeof(report)='object'),
    PRIMARY KEY(scope,period)
  )`);
  const sql=async (scope,period,action)=>{
    if(!isRef(scope)||typeof period!=='string'||!supportedPeriod.test(period))fail('Invalid fixture scope or period');
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[scope,period]);
      const found=await db.query('SELECT '+queryFields+' FROM fixture_hoa_journal_periods WHERE scope=$1 AND period=$2 FOR UPDATE',[scope,period]);
      const output=await action(db,found.rows[0]);
      await db.query('COMMIT');
      return output;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  };
  function verify(scope,actor,operation,args,signature){
    const key=fixtureKeys.get(scope)?.get(actor);
    if(typeof key!=='string'||key.length<32||typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature)||
       !timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(signFixtureCommand(key,[scope,actor,operation,...args]),'hex')))
      fail('Fixture signer not authorized for this scope');
  }
  const review=(period,row)=>reviewFixtureJournal({fixtureOnly:true,period,approvers:row.staff},row.events);
  function closePreview(scope,period,row){
    const journal=review(period,row);
    const actual=new Set(journal.entries.map(e=>e.source));
    const missing=row.expected.filter(source=>!actual.has(source)).length;
    const pending=journal.entries.filter(e=>!e.review).length;
    if(missing||pending)return {available:false,missing,pending};
    if(actual.size!==row.expected.length)fail('Unexpected journal evidence');
    if(journal.trials.some(fund=>fund.debitCents!==fund.creditCents))fail('Trial review does not balance');
    const sources=journal.entries.map(e=>[e.ref,e.entryHash,e.review.receiptHash]);
    return {available:true,fixtureOnly:true,scope,period,closePolicy:'unverified',externalSourceVerification:'unverified',
      bookkeeperApproval:'not provided',openingBalances:'not provided',sources,trials:journal.trials,
      snapshotHash:digest(['hoa-fixture-period-v1',scope,period,row.expected,journal.trailHash,sources,journal.trials])};
  }
  return {
    seed(scope,period,staff,expected){
      return sql(scope,period,async(db,row)=>{
        if(!Array.isArray(staff)||staff.length<3||staff.length>8||!staff.every(isRef)||new Set(staff).size!==staff.length||
          staff.some(actor=>!fixtureKeys.get(scope)?.has(actor))||!Array.isArray(expected)||expected.length<1||expected.length>50||
          !expected.every(isRef)||new Set(expected).size!==expected.length)fail('Fixed synthetic staff and sources required');
        if(row)fail('Fixture period already exists');
        await db.query('INSERT INTO fixture_hoa_journal_periods(scope,period,staff,expected) VALUES($1,$2,$3,$4)',
          [scope,period,JSON.stringify([...staff].sort()),JSON.stringify([...expected].sort())]);
      });
    },
    async append(scope,period,actor,event,signature){
      event=JSON.parse(JSON.stringify(event??null));
      verify(scope,actor,'append',[period,event],signature);
      return sql(scope,period,async(db,row)=>{
        if(!row||!row.staff.includes(actor)||event?.actor!==actor)fail('Fixture signer not authorized for this period');
        if(row.report)fail('Closed fixture period is immutable');
        if((event.type==='propose'||event.type==='reverse')&&!row.expected.includes(event.source))fail('Unexpected source for finite fixture period');
        const events=[...row.events,event];
        const projection=review(period,{...row,events});
        // Canonical replay of a same-key journal approval is a read, not a second event.
        if(projection.trailHash!==review(period,row).trailHash)
          await db.query('UPDATE fixture_hoa_journal_periods SET events=$3 WHERE scope=$1 AND period=$2 AND report IS NULL',
            [scope,period,JSON.stringify(events)]);
        return projection;
      });
    },
    async preview(scope,period,actor,signature){
      verify(scope,actor,'preview',[period],signature);
      return sql(scope,period,(_db,row)=>{
        if(!row||!row.staff.includes(actor))fail('Fixture signer not authorized for this period');
        return row.report??closePreview(scope,period,row);
      });
    },
    async close(scope,period,actor,closeRef,expected,signature){
      verify(scope,actor,'close',[period,closeRef,expected],signature);
      return sql(scope,period,async(db,row)=>{
        if(!row||!row.staff.includes(actor)||!isRef(closeRef))fail('Fixture signer not authorized for this period');
        if(row.report){
          if(row.report.actor===actor&&row.report.closeRef===closeRef&&row.report.snapshotHash===expected) return row.report;
          fail('Closed fixture period is immutable');
        }
        if(row.events.some(event=>event.actor===actor))fail('Close reviewer must be independent from all journal contributors');
        const preview=closePreview(scope,period,row);
        if(!preview.available||preview.snapshotHash!==expected)fail('Complete exact reviewed snapshot required');
        const report={...preview,actor,closeRef,receiptHash:digest(['hoa-fixture-period-close-v1',expected,actor,closeRef])};
        const written=await db.query('UPDATE fixture_hoa_journal_periods SET report=$3 WHERE scope=$1 AND period=$2 AND report IS NULL RETURNING report',
          [scope,period,JSON.stringify(report)]);
        if(written.rowCount!==1)fail('Close receipt unavailable');
        return written.rows[0].report;
      });
    },
  };
}
