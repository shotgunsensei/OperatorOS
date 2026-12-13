import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {assertDisposableDatabaseEnvironment} from '../../../../scripts/parity/lib/database.mjs';
import {databasePool as pool} from '../../src/db.js';
import {requireTenantMember,requireTenantModuleAccess,requireTenantModuleWriteAccess} from '../../src/lib/tenant-auth.js';
import {creditApprovalMatches,creditDelta} from './consignment-synthetic-credit-accounting-policy.js';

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
type Event={approval_id:string|null;id:string;actor_id:string;customer:string;action:Action;cents:number;reference:string;reversal_of:string|null;balance_after:number};
type ApprovalRow={id:string;reviewer_id:string;executor_id:string;customer:string;action:Action;cents:number;
  reference:string;reversal_of:string|null};
type RequestScope={tenantContext:{tenantId:string;role?:string};tenantModuleAccessLevel?:string;user:{id:string}};
const manager=(req:RequestScope)=>req.tenantModuleAccessLevel==='manager'||req.tenantModuleAccessLevel==='user'&&
  (req.tenantContext.role==='owner'||req.tenantContext.role==='admin');
function approvedIssue(c:Capability,tenantId:string,input:Input){
  if(input.action!=='issue')return true;
  const proof=c.issueProof({tenantId,reference:input.reference});
  return !!proof&&proof.verified===true&&proof.classification==='synthetic_only'&&proof.tenantId===tenantId&&
    proof.reference===input.reference&&proof.customer===input.customer&&proof.cents===input.cents;
}
function reviewFields(raw:unknown,key:'approvalId'|'executorId'){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||!Object.hasOwn(raw,key))return null;
  const { [key]:target,...data}=raw as Record<string,unknown>;
  const input=parse(data);
  return input&&(target===null||uuid(target))?{input,target}:null;
}
function mapped(row:ApprovalRow){
  return {reviewer:row.reviewer_id,executor:row.executor_id,customer:row.customer,action:row.action,cents:row.cents,
    reference:row.reference,reversalOf:row.reversal_of};
}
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
  const approvalTable='public."'+name+'_a"';
  await pool.query(`create table ${approvalTable} (
    id uuid primary key, tenant_id uuid not null, reviewer_id uuid not null, executor_id uuid not null,
    customer text not null, action text not null check(action in ('issue','reverse')),
    cents integer not null check(cents between 1 and 99999999), reference text not null,
    reversal_of uuid, reviewed_at timestamptz not null default clock_timestamp(),
    unique(tenant_id,reference), check(reviewer_id<>executor_id), check((action='reverse')=(reversal_of is not null))
  );
  create table ${table} (
    id uuid primary key, tenant_id uuid not null, actor_id uuid not null,
    customer text not null, action text not null check (action in ('issue','redeem','reverse')),
    cents integer not null check (cents between 1 and 99999999),
    reference text not null, reversal_of uuid references ${table}(id), approval_id uuid references ${approvalTable}(id),
    delta integer not null, balance_after integer not null check (balance_after between 0 and 99999999),
    recorded_at timestamptz not null default clock_timestamp(),
    unique (tenant_id,reference), unique (reversal_of), unique (approval_id),
    check ((action='redeem')=(approval_id is null)),
    check ((action='reverse') = (reversal_of is not null)),
    check (delta=case when action='redeem' then -cents else cents end)
  )`);
  const guards=[requireTenantMember,requireTenantModuleAccess('consignment'),requireTenantModuleWriteAccess];
  app.post(syntheticCreditAccountingPath+'/approve',{preHandler:guards,bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const req=request as unknown as RequestScope;
    const {tenantId}=req.tenantContext;
    if(tenantId!==c.tenantId)return reply.code(404).send({error:'Synthetic ledger unavailable.'});
    if(!manager(req))return reply.code(403).send({error:'Independent synthetic manager review required.'});
    const review=reviewFields(request.body,'executorId');
    if(!review||!review.target||review.target===req.user.id||review.input.action==='redeem')
      return reply.code(400).send({error:'Choose a distinct executing manager and exact issue or reversal evidence.'});
    const {input,target}=review;
    if(!c.authorizedCustomer({tenantId,customer:input.customer}))return reply.code(404).send({error:'Synthetic ledger unavailable.'});
    if(!approvedIssue(c,tenantId,input))return reply.code(409).send({error:'Independent synthetic issue evidence did not match.'});
    const client=await pool.connect();
    try{
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[name+':'+tenantId]);
      const existing=(await client.query<ApprovalRow>(`select * from ${approvalTable} where tenant_id=$1 and reference=$2`,[tenantId,input.reference])).rows[0];
      if(existing){
        if(existing.reviewer_id===req.user.id&&creditApprovalMatches(input,mapped(existing),target))return {id:existing.id};
        return reply.code(409).send({error:'That approval reference belongs to different evidence.'});
      }
      const [original]=input.reversalOf?(await client.query<Event>(`select * from ${table} where tenant_id=$1 and id=$2
        and customer=$3 and action='redeem'`,[tenantId,input.reversalOf,input.customer])).rows:[];
      if(input.action==='reverse'&&(!original||original.cents!==input.cents))
        return reply.code(409).send({error:'Review requires the exact original synthetic debit.'});
      if(original&&(await client.query(`select id from ${table} where tenant_id=$1 and reversal_of=$2`,[tenantId,original.id])).rowCount)
        return reply.code(409).send({error:'Original synthetic redemption was already reversed.'});
      const requested=(await client.query(`select id from ${table} where tenant_id=$1 and reference=$2`,[tenantId,input.reference])).rowCount;
      if(requested)return reply.code(409).send({error:'That operation reference already has a result.'});
      const id=randomUUID();
      await client.query(`insert into ${approvalTable} (id,tenant_id,reviewer_id,executor_id,customer,action,cents,reference,reversal_of)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,tenantId,req.user.id,target,input.customer,input.action,input.cents,input.reference,input.reversalOf]);
      await client.query('commit');
      return reply.code(201).send({id});
    }finally{try{await client.query('rollback');}finally{client.release();}}
  });
  app.post(syntheticCreditAccountingPath,{preHandler:guards,
    bodyLimit:2048},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    const req=request as unknown as RequestScope;
    const {tenantId}=req.tenantContext;
    if(tenantId!==c.tenantId)return reply.code(404).send({error:'Synthetic ledger unavailable.'});
    const submitted=reviewFields(request.body,'approvalId');
    if(!submitted)return reply.code(400).send({error:'Use reviewed synthetic, exact-cent evidence.'});
    const {input,target:approvalId}=submitted;
    if(!manager(req)&&(input.action!=='redeem'||req.tenantModuleAccessLevel!=='user'))
      return reply.code(403).send({error:'This synthetic operation requires manager access.'});
    if((input.action==='redeem')!==(approvalId===null))
      return reply.code(409).send({error:'Issue and reversal require exact independent approval; redemption uses none.'});
    if(!c.authorizedCustomer({tenantId,customer:input.customer}))return reply.code(404).send({error:'Synthetic ledger unavailable.'});
    if(!approvedIssue(c,tenantId,input))return reply.code(409).send({error:'Independent synthetic issue evidence did not match.'});
    const client=await pool.connect();
    try{
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[name+':'+tenantId]);
      if(approvalId){
        const [approval]=(await client.query<ApprovalRow>(`select * from ${approvalTable} where tenant_id=$1 and id=$2`,
          [tenantId,approvalId])).rows;
        if(!approval||!creditApprovalMatches(input,mapped(approval),req.user.id))
          return reply.code(409).send({error:'Exact independent manager approval did not match.'});
      }
      const prior=(await client.query<Event>(`select * from ${table} where tenant_id=$1 and reference=$2`,[tenantId,input.reference])).rows[0];
      if(prior){
        if(prior.actor_id!==req.user.id||prior.customer!==input.customer||prior.action!==input.action||
          prior.cents!==input.cents||prior.reversal_of!==input.reversalOf||prior.approval_id!==approvalId)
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
        (id,tenant_id,actor_id,customer,action,cents,reference,reversal_of,delta,balance_after,approval_id)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
        [randomUUID(),tenantId,req.user.id,input.customer,input.action,input.cents,input.reference,input.reversalOf,delta,balance+delta,approvalId])).rows[0]!;
      await client.query('commit');
      return reply.code(201).send(projection(created));
    }finally{
      try{await client.query('rollback');}finally{client.release();}
    }
  });
  return {dispose:async()=>{await pool.query(`drop table if exists ${table}, ${approvalTable}`);}};
}
