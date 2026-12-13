import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Pool,type PoolClient} from 'pg';

type Action='offer'|'grant';
test('disposable Postgres: online counted offer and unreconciled grant exclude each other in either acquisition order',async()=>{
  const url=new URL(process.env.FOOD_CAP_PG_URL??'postgresql://invalid.invalid/none');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname)
    && /^\/food_cap_disposable_[a-z0-9_]+$/.test(url.pathname),'Explicit dedicated loopback database required');
  const pool=new Pool({connectionString:url.toString(),max:4,connectionTimeoutMillis:3000});
  const ns='exclude_'+randomUUID().replaceAll('-','');
  const stations=ns+'.stations',offers=ns+'.offers',grants=ns+'.grants',receipts=ns+'.receipts';
  const tenant='t1';
  // This owns neither BEGIN nor commit; the transaction owning the station lock owns both
  // authorization and insert. PostgreSQL READ COMMITTED gives the post-lock query a fresh snapshot.
  async function attempt(c:PoolClient,station:string,action:Action,id:string,requestedCountRevision:number=7) {
    const scope=(await c.query<{revision:number|null;counted:number|null}>(`SELECT revision,counted FROM ${stations}
      WHERE tenant=$1 AND id=$2 FOR NO KEY UPDATE`,[tenant,station])).rows[0];
    if(!scope)return 'unknown-station';
    if(action==='offer'){
      if(scope.revision!==requestedCountRevision||scope.counted===null||scope.counted<=0)return 'unknown-count';
      if((await c.query(`SELECT 1 FROM ${grants} WHERE tenant=$1 AND station=$2 AND reconciled_at IS NULL LIMIT 1`,[tenant,station])).rowCount)
        return 'offline-unreconciled';
      await c.query(`INSERT INTO ${offers}(tenant,station,id,revision,quantity) VALUES($1,$2,$3,$4,$5)`,
        [tenant,station,id,scope.revision,scope.counted]);
      return 'offer-open';
    }
    if((await c.query(`SELECT 1 FROM ${offers} WHERE tenant=$1 AND station=$2 AND ended_at IS NULL LIMIT 1`,[tenant,station])).rowCount)
      return 'online-offer-open';
    await c.query(`INSERT INTO ${grants}(tenant,station,id,expires_at) VALUES($1,$2,$3,statement_timestamp()+interval '15 minutes')`,
      [tenant,station,id]);
    return 'grant-open';
  }
  async function prove(station:string,first:Action,firstResult:string,secondResult:string) {
    const a=await pool.connect(),b=await pool.connect();
    let pending:ReturnType<typeof attempt>|undefined;
    try {
      await Promise.all([a.query('BEGIN ISOLATION LEVEL READ COMMITTED'),b.query('BEGIN ISOLATION LEVEL READ COMMITTED')]);
      await b.query("SET LOCAL lock_timeout='8s'");
      const pida=(await a.query<{pid:number}>('select pg_backend_pid() as pid')).rows[0].pid;
      const pidb=(await b.query<{pid:number}>('select pg_backend_pid() as pid')).rows[0].pid;
      assert.equal(await attempt(a,station,first,'first'),firstResult);
      pending=attempt(b,station,first==='offer'?'grant':'offer','second');
      void pending.catch(()=>undefined);
      // Verify a real blocked second transaction, rather than trusting Promise timing.
      let blocked=false;
      for(let i=0;i<100&&!blocked;i++){
        blocked=(await pool.query<{v:boolean}>('select $1::int=ANY(pg_blocking_pids($2::int)) as v',[pida,pidb])).rows[0].v;
        if(!blocked)await delay(20);
      }
      assert.equal(blocked,true,'second writer actually waited on the first transaction');
      await a.query('COMMIT');
      assert.equal(await pending,secondResult);
      await b.query('COMMIT');
    }finally{
      await a.query('ROLLBACK');if(pending)await pending.catch(()=>undefined);
      await b.query('ROLLBACK');a.release();b.release();
    }
  }
  async function once(station:string,action:Action,id:string,rev=7) {
    const c=await pool.connect();
    try{await c.query('BEGIN');const result=await attempt(c,station,action,id,rev);await c.query('COMMIT');return result;}
    catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
  try{
    await pool.query(`CREATE SCHEMA ${ns};
      CREATE TABLE ${stations}(tenant text,id text,revision int,counted int CHECK(counted>=0),PRIMARY KEY(tenant,id));
      CREATE TABLE ${offers}(tenant text,station text,id text,revision int NOT NULL,quantity int CHECK(quantity>0),
        ended_at timestamptz,PRIMARY KEY(tenant,station,id),FOREIGN KEY(tenant,station) REFERENCES ${stations});
      CREATE UNIQUE INDEX offer_open ON ${offers}(tenant,station) WHERE ended_at IS NULL;
      CREATE TABLE ${grants}(tenant text,station text,id text,expires_at timestamptz NOT NULL,reconciled_at timestamptz,
        PRIMARY KEY(tenant,station,id),FOREIGN KEY(tenant,station) REFERENCES ${stations});
      CREATE TABLE ${receipts}(tenant text,station text,id text,source text NOT NULL,paid_units int NOT NULL,
        PRIMARY KEY(tenant,station,id),FOREIGN KEY(tenant,station) REFERENCES ${stations});
      INSERT INTO ${stations} VALUES('t1','offer-first',7,3),('t1','grant-first',7,3),('t1','unknown',NULL,NULL),
        ('t1','empty',7,0),('t1','expired-unreconciled',7,3),('t2','offer-first',7,2);
      INSERT INTO ${grants} VALUES('t1','offer-first','prior-reconciled','2026-01-01T00:00Z','2026-01-01T02:00Z'),
        ('t1','expired-unreconciled','expired','2026-01-01T00:00Z',NULL),
        ('t2','offer-first','other-tenant','2099-01-01T00:00Z',NULL);
      INSERT INTO ${receipts} VALUES ('t1','offer-first','old-cash','online',2),('t1','offer-first','old-offline','offline-reconciled',1)`);
    const historical=async()=>[
      (await pool.query(`SELECT * FROM ${grants} WHERE id IN ('prior-reconciled','other-tenant') ORDER BY id`)).rows,
      (await pool.query(`SELECT * FROM ${receipts} ORDER BY id`)).rows,
    ];
    const before=await historical();
    await prove('offer-first','offer','offer-open','online-offer-open');
    await prove('grant-first','grant','grant-open','offline-unreconciled');
    assert.equal(await once('expired-unreconciled','offer','denied'),'offline-unreconciled');
    assert.equal(await once('unknown','offer','denied'),'unknown-count');
    assert.equal(await once('empty','offer','denied'),'unknown-count');
    assert.equal(await once('offer-first','offer','stale',6),'unknown-count');
    assert.deepEqual(await historical(),before);
    assert.deepEqual((await pool.query(`SELECT o.station,g.id FROM ${offers} o JOIN ${grants} g
      ON g.tenant=o.tenant AND g.station=o.station WHERE o.ended_at IS NULL AND g.reconciled_at IS NULL`)).rows,[]);
  }finally{try{await pool.query(`DROP SCHEMA IF EXISTS ${ns} CASCADE`);}finally{await pool.end();}}
});
