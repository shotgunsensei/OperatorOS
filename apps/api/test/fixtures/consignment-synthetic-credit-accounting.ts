import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {assertDisposableDatabaseEnvironment} from '../../../../scripts/parity/lib/database.mjs';
import {databasePool as pool} from '../../src/db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../../src/lib/tenant-auth.js';
import {creditDelta} from './consignment-synthetic-credit-accounting-policy.js';

export const syntheticCreditAccountingPath='/__fixture/consignment/synthetic-credit-accounting';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const key=(v:unknown):v is string=>typeof v==='string'&&/^SYNTH-[A-Z0-9][A-Z0-9_.-]{3,67}$/.test(v);
type Action='issue'|'redeem'|'reverse';
type Input={customer:string;action:Action;cents:number;reference:string;reversalOf:string|null};
function parse(raw:unknown):Input|null{
  const fields=['customer','action','cents','reference','reversalOf','reviewed'];
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==fields.length||fields.some(f=>!Object.hasOwn(raw,f)))return null;
  const d=raw as Record<string,unknown>;
  const {customer,action,cents,reference,reversalOf}=d;
  if(!key(customer)||!key(reference)||!['issue','redeem','reverse'].some(a=>a===action)||typeof cents!=='number'||
      !Number.isSafeInteger(cents)||cents<1||cents>99_999_999||d.reviewed!==true||
      (action==='reverse'?!uuid(reversalOf):reversalOf!==null))return null;
  return {customer,action:action as Action,cents,reference,reversalOf:reversalOf as string|null};
}
type Event={id:string;actor_id:string;customer:string;action:Action;cents:number;reference:string;reversal_of:string|null;balance_after:number};
type IssueProof={tenantId:string;customer:string;reference:string;cents:number;classification:'synthetic_only';verified:true};
type Capability={enabled:true;syntheticOnly:true;tenantId:string;
  authorizedCustomer:(target:{tenantId:string;customer:string})=>boolean;
  issueProof:(target:{tenantId:string;reference:string})=>IssueProof|null;
};
const projection=(row:Event)=>({id:row.id,action:row.action,cents:row.cents,reference:row.reference,reversalOf:row.reversal_of,
  syntheticBalanceAfterReceipt:row.balance_after,nativeTenderChanged:false,consignorLiabilityChanged:false,fundsMoved:false});

/** Fixture-only writer in dedicated short-lived table, never registered on the product. */
export async function makeSyntheticCreditAccountingFixture(app:FastifyInstance,c?:Capability){
  if(!c)return {dispose:async()=>{}};
  if(c.enabled!==true||c.syntheticOnly!==true||!uuid(c.tenantId)||typeof c.authorizedCustomer!=='function'||typeof c.issueProof!=='function')
    throw new Error('Explicit disposable synthetic credit capability required.');
  assertDisposableDatabaseEnvironment({...process.env,DATABASE_URL:pool.options.connectionString});
  // Generated here; no user, environment, app, or request controls the SQL identifier.
  const name='fixture_consignment_credit_'+randomUUID().replaceAll('-','');
  const table='public."'+name+'"';
  await pool.query(`create table ${table} (
    id uuid primary key, tenant_id uuid not null, actor_id uuid not null,
    customer text not null, action text not null check (action in ('issue','redeem','reverse')),
    cents integer not null check (cents between 1 and 99999999),
    reference text not null, reversal_of uuid references ${table}(id),
    delta integer not null, balance_after integer not null check (balance_after between 0 and 99999999),
    recorded_at timestamptz not null default clock_timestamp(),
    unique (tenant_id,reference), unique (reversal_of),
    check ((action='reverse') = (reversal_of is not null)),
    check (delta=case when action='redeem' then -cents else cents end)
  )`);
  app.post(syntheticCreditAccountingPath,{preHandler:[requireTenantMember,requireTenantModuleAccess('consignment'),requireTenantModuleWriteAccess],
    bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const req=request as unknown as {tenantContext:{tenantId:string;role?:string};tenantModuleAccessLevel?:string;user:{id:string}};
    const {tenantId}=req.tenantContext;
    if(tenantId!==c.tenantId)return reply.code(404).send({error:'Synthetic ledger unavailable.'});
    const input=parse(request.body);
    if(!input)return reply.code(400).send({error:'Use reviewed synthetic, exact-cent evidence.'});
    const manager=req.tenantModuleAccessLevel==='manager'||req.tenantModuleAccessLevel==='user'&&
      (req.tenantContext.role==='owner'||req.tenantContext.role==='admin');
    if(!manager&&(input.action!=='redeem'||req.tenantModuleAccessLevel!=='user'))
      return reply.code(403).send({error:'This synthetic operation requires manager access.'});
    if(!c.authorizedCustomer({tenantId,customer:input.customer}))return reply.code(404).send({error:'Synthetic ledger unavailable.'});
    if(input.action==='issue'){
      const proof=c.issueProof({tenantId,reference:input.reference});
      if(!proof||proof.verified!==true||proof.classification!=='synthetic_only'||proof.tenantId!==tenantId||
        proof.reference!==input.reference||proof.customer!==input.customer||proof.cents!==input.cents)
        return reply.code(409).send({error:'Independent synthetic issue evidence did not match.'});
    }
    const client=await pool.connect();
    try{
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[name+':'+tenantId]);
      const prior=(await client.query<Event>(`select * from ${table} where tenant_id=$1 and reference=$2`,[tenantId,input.reference])).rows[0];
      if(prior){
        if(prior.actor_id!==req.user.id||prior.customer!==input.customer||prior.action!==input.action||
          prior.cents!==input.cents||prior.reversal_of!==input.reversalOf)
          return reply.code(409).send({error:'Evidence reference was already used for another operation.'});
        return projection(prior);
      }
      let exactOriginal:number|null=null;
      if(input.reversalOf){
        const original=(await client.query<Event>(`select * from ${table} where tenant_id=$1 and id=$2
          and customer=$3 and action='redeem'`,[tenantId,input.reversalOf,input.customer])).rows[0];
        if(!original)return reply.code(404).send({error:'Original synthetic redemption not found.'});
        const reversed=(await client.query(`select id from ${table} where tenant_id=$1 and reversal_of=$2`,[tenantId,original.id])).rows[0];
        if(reversed)return reply.code(409).send({error:'Original synthetic redemption was already reversed.'});
        exactOriginal=original.cents;
      }
      const total=(await client.query<{balance:string}>(`select coalesce(sum(delta),0) as balance from ${table}
        where tenant_id=$1 and customer=$2`,[tenantId,input.customer])).rows[0]!;
      const balance=Number(total.balance),delta=creditDelta(balance,input.action,input.cents,exactOriginal);
      if(delta===null)return reply.code(409).send({error:'Exact amount, available balance, or original redemption did not match.'});
      const created=(await client.query<Event>(`insert into ${table}
        (id,tenant_id,actor_id,customer,action,cents,reference,reversal_of,delta,balance_after)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
        [randomUUID(),tenantId,req.user.id,input.customer,input.action,input.cents,input.reference,input.reversalOf,delta,balance+delta])).rows[0]!;
      await client.query('commit');
      return reply.code(201).send(projection(created));
    }finally{
      try{await client.query('rollback');}finally{client.release();}
    }
  });
  return {dispose:async()=>{await pool.query(`drop table if exists ${table}`);}};
}
