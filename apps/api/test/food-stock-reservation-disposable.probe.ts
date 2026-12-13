import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {Pool,type PoolClient} from 'pg';

// Deliberately not mounted or imported by the runtime. Use a dedicated empty loopback PostgreSQL
// database named food_cap_disposable_<id>; this contains no customer/order/payment source data.
test('disposable Postgres: one exact counted station item holds and releases only untouched quantities', async()=>{
  const target=new URL(process.env.FOOD_CAP_PG_URL??'postgresql://invalid.invalid/none');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(target.hostname)
    && !target.search && !target.hash && /^\/food_cap_disposable_[a-z0-9_]+$/.test(target.pathname),'Explicit dedicated loopback database required');
  const pool=new Pool({connectionString:target.toString(),max:4,connectionTimeoutMillis:3000});
  const ns='cap_'+randomUUID().replaceAll('-','');
  const t=ns+'.station', o=ns+'.orders', h=ns+'.holds';
  const tx=async<T>(work:(c:PoolClient)=>Promise<T>)=>{
    const c=await pool.connect();
    try{await c.query('BEGIN');const v=await work(c);await c.query('COMMIT');return v;}
    catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  };
  async function lock(c:PoolClient,station:string) {
    return (await c.query<{cap:number|null;offline:boolean}>(`SELECT cap,offline FROM ${t}
      WHERE tenant='sandbox' AND station=$1 FOR NO KEY UPDATE`,[station])).rows[0];
  }
  async function claim(station:string,order:string,quantity:number) {
    return tx(async c=>{
      const s=await lock(c,station);
      if(!s||s.cap===null||s.offline)return 'not-eligible';
      const previous=(await c.query<{qty:number;state:string;expired:boolean}>(`SELECT qty,state,expires_at<=statement_timestamp() AS expired
        FROM ${h} WHERE station=$1 AND orders_id=$2`,[station,order])).rows[0];
      if(previous)return previous.expired||previous.state!=='held'?'closed':previous.qty===quantity?'replay':'conflict';
      const open=(await c.query<{version:number}>(`SELECT version FROM ${o} WHERE station=$1 AND id=$2
        AND NOT touched AND NOT paid FOR UPDATE`,[station,order])).rows[0];
      if(!open||!Number.isInteger(quantity)||quantity<1||quantity>s.cap)return 'not-eligible';
      const usage=(await c.query<{n:string}>(`SELECT coalesce(sum(qty),0)::text AS n FROM ${h} WHERE station=$1 AND state IN ('held','paid')`,[station])).rows[0];
      if(BigInt(usage.n)+BigInt(quantity)>BigInt(s.cap))return 'capacity';
      await c.query(`INSERT INTO ${h} VALUES($1,$2,$3,$4,'held',statement_timestamp()+interval '15 minutes')`,
        [station,order,open.version,quantity]);
      return 'held';
    });
  }
  async function transition(station:string,order:string,action:'expire'|'cancel'|'pay') {
    return tx(async c=>{
      const s=await lock(c,station);
      if(!s||s.offline)return 'not-eligible';
      const row=(await c.query<{state:string;clean:boolean;expired:boolean}>(`SELECT h.state,
        (o.version=h.frozen_version AND NOT o.touched AND NOT o.paid) AS clean,
        h.expires_at<=statement_timestamp() AS expired
        FROM ${h} h JOIN ${o} o ON o.station=h.station AND o.id=h.orders_id
        WHERE h.station=$1 AND h.orders_id=$2 FOR UPDATE OF h,o`,[station,order])).rows[0];
      if(!row||row.state!=='held'||!row.clean||((action==='expire')!==row.expired))return 'unchanged';
      await c.query(`UPDATE ${h} SET state=$3 WHERE station=$1 AND orders_id=$2`,[station,order,action==='pay'?'paid':'released']);
      if(action==='pay')await c.query(`UPDATE ${o} SET paid=true,version=version+1 WHERE station=$1 AND id=$2`,[station,order]);
      return action==='pay'?'paid':'released';
    });
  }
  try{
    await pool.query(`CREATE SCHEMA ${ns};
      CREATE TABLE ${t}(tenant text NOT NULL,station text PRIMARY KEY,cap integer CHECK(cap BETWEEN 1 AND 10000),offline boolean NOT NULL);
      CREATE TABLE ${o}(station text REFERENCES ${t},id text,version integer NOT NULL DEFAULT 1,touched boolean NOT NULL DEFAULT false,
        paid boolean NOT NULL DEFAULT false,PRIMARY KEY(station,id));
      CREATE TABLE ${h}(station text,orders_id text,frozen_version integer,qty integer CHECK(qty>0),
        state text CHECK(state IN ('held','paid','released')),expires_at timestamptz NOT NULL,
        PRIMARY KEY(station,orders_id),FOREIGN KEY(station,orders_id) REFERENCES ${o}(station,id));
      INSERT INTO ${t} VALUES('sandbox','exact-stop-menu-taco',2,false),('sandbox','offline',2,true),('sandbox','unknown',NULL,false);
      INSERT INTO ${o}(station,id) VALUES('exact-stop-menu-taco','a'),('exact-stop-menu-taco','b'),('exact-stop-menu-taco','c'),
        ('exact-stop-menu-taco','d'),('exact-stop-menu-taco','e'),('offline','z'),('unknown','z')`);
    const s='exact-stop-menu-taco';
    const race=await Promise.all([claim(s,'a',2),claim(s,'b',2)]);
    assert.deepEqual([...race].sort(),['capacity','held']);
    const yes=race[0]==='held'?'a':'b', no=yes==='a'?'b':'a';
    assert.equal(await claim(s,yes,2),'replay');
    assert.equal(await claim(s,yes,1),'conflict');
    assert.equal(await transition(s,yes,'expire'),'unchanged');
    const age=(id:string)=>pool.query(`UPDATE ${h} SET expires_at=statement_timestamp()-interval '1 second' WHERE station=$1 AND orders_id=$2`,[s,id]);
    await age(yes); // Only the fixture advances the clock; the claim API cannot set the deadline.
    assert.equal(await transition(s,yes,'pay'),'unchanged');
    assert.equal(await claim(s,yes,2),'closed');
    assert.equal(await transition(s,yes,'expire'),'released');
    assert.equal(await transition(s,yes,'expire'),'unchanged');
    assert.equal(await claim(s,no,1),'held');
    assert.equal(await transition(s,no,'pay'),'paid');
    await age(no);
    assert.equal(await transition(s,no,'expire'),'unchanged');
    assert.equal(await transition(s,no,'cancel'),'unchanged');
    assert.equal(await claim(s,'c',2),'capacity');
    assert.equal(await claim(s,'c',1),'held');
    assert.equal(await transition(s,'c','cancel'),'released');
    assert.equal(await claim(s,'d',1),'held');
    await pool.query(`UPDATE ${o} SET version=version+1,touched=true WHERE station=$1 AND id='d'`,[s]);
    await age('d');
    assert.equal(await transition(s,'d','expire'),'unchanged');
    assert.equal(await claim(s,'e',1),'capacity');
    assert.equal(await claim('offline','z',1),'not-eligible');
    assert.equal(await claim('unknown','z',1),'not-eligible');
    assert.deepEqual((await pool.query(`SELECT count(*)::int AS n,sum(qty)::int AS units FROM ${h}
      WHERE state IN ('held','paid')`)).rows,[{n:2,units:2}]);
  }finally{try{await pool.query(`DROP SCHEMA IF EXISTS ${ns} CASCADE`);}finally{await pool.end();}}
});
