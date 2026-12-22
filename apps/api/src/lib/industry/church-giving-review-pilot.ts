import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { reviewChurchGivingBatch } from './church-giving-batch-review.js';

// Isolated pilot only. No runtime registration or production migration.
// A future adapter must derive both actor fields from the signed module session.
type Actor = {tenantId:string; actorId:string};
type Allocation = {slot:number; cashCents:number; checkCents:number};
type ReviewCommand = {batchId:string; version:number; requestId:string; cashCents:number; checkCents:number};
type Batch = {batch_id:string; prepared_by:string; allocations:Allocation[]};
type Review = {reviewed_by:string; review_request_id:string; cash_cents:number; check_cents:number; recorded_at:Date};
const table = 'church_giving_pilot';
const maxCents=999_999_999;
const opaqueId=(x:unknown) => typeof x==='string' && /^[\w-]{1,80}$/.test(x);
const uuid=(x:unknown) => typeof x==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const cents=(x:unknown):x is number => typeof x==='number' && Number.isSafeInteger(x) && x>=0 && x<=maxCents;
const validActor=(a:Actor) => opaqueId(a.tenantId) && opaqueId(a.actorId);

function normalizeAllocations(evidence:unknown):Allocation[] | null {
  if(!Array.isArray(evidence) || !evidence.length || evidence.length>100) return null;
  const seen=new Set<number>();
  const clean:Allocation[]=[];
  let total=0;
  for(const row of evidence){
    if(!row || typeof row!=='object' || Object.keys(row).length!==3) return null;
    const {slot,cashCents,checkCents}=row;
    if(!Number.isInteger(slot) || slot<1 || slot>100 || seen.has(slot) ||
       !cents(cashCents) || !cents(checkCents)) return null;
    seen.add(slot);
    total+=cashCents+checkCents;
    if(total>maxCents) return null;
    clean.push({slot,cashCents,checkCents});
  }
  return clean.sort((a,b)=>a.slot-b.slot);
}

async function transaction<T>(pool:Pool, work:(db:PoolClient)=>Promise<T>):Promise<T>{
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const value=await work(db);
    await db.query('COMMIT');
    return value;
  }catch(error){
    await db.query('ROLLBACK').catch(()=>undefined);
    throw error;
  }finally{db.release();}
}

async function activeRole(db:PoolClient, actor:Actor, role:'preparer'|'reviewer'){
  const {rows}=await db.query(`SELECT 1 FROM ${table}.members
    WHERE tenant_id=$1 AND user_id=$2 AND role=$3 AND active FOR SHARE`,
    [actor.tenantId,actor.actorId,role]);
  return !!rows.length;
}

export async function prepareGivingPilotBatch(pool:Pool, actor:Actor, requestId:string, input:unknown){
  const evidence=normalizeAllocations(input);
  if(!validActor(actor) || !uuid(requestId) || !evidence) return null;
  return transaction(pool,async db=>{
    if(!await activeRole(db,actor,'preparer')) return null;
    const key=[actor.tenantId,actor.actorId,requestId];
    const insert=await db.query<Batch>(`INSERT INTO ${table}.batches
      (tenant_id,prepared_by,prepare_request_id,batch_id,allocations) VALUES($1,$2,$3,$4,$5::jsonb)
      ON CONFLICT (tenant_id,prepared_by,prepare_request_id) DO NOTHING RETURNING batch_id,prepared_by,allocations`,
      [...key,randomUUID(),JSON.stringify(evidence)]);
    const batch=insert.rows[0] ?? (await db.query<Batch>(`SELECT batch_id,prepared_by,allocations FROM ${table}.batches
      WHERE tenant_id=$1 AND prepared_by=$2 AND prepare_request_id=$3 AND allocations=$4::jsonb`,
      [...key,JSON.stringify(evidence)])).rows[0];
    return batch ? {batchId:batch.batch_id,version:1 as const} : null;
  });
}

function receipt(tenantId:string,batch:Batch,review:Review){
  const stored=normalizeAllocations(batch.allocations);
  if(!stored) return null;
  const result=reviewChurchGivingBatch({
    tenantId,batchId:batch.batch_id,version:1,preparedBy:batch.prepared_by,
    allocations:stored.map(({slot,cashCents,checkCents})=>({fundId:String(slot),cashCents,checkCents})),
  },{tenantId,batchId:batch.batch_id,version:1,reviewedBy:review.reviewed_by,
    cashCents:review.cash_cents,checkCents:review.check_cents});
  if(result.state!=='count-matches' && result.state!=='tender-mismatch') return null;
  return {batchId:batch.batch_id,requestId:review.review_request_id,recordedAt:review.recorded_at.toISOString(),result};
}

export async function recordGivingPilotReview(pool:Pool,actor:Actor,input:ReviewCommand){
  if(!validActor(actor) || !uuid(input.batchId) || !uuid(input.requestId) || input.version!==1 ||
    !cents(input.cashCents) || !cents(input.checkCents) || input.cashCents+input.checkCents>maxCents) return null;
  return transaction(pool,async db=>{
    if(!await activeRole(db,actor,'reviewer')) return null;
    const key=[actor.tenantId,input.batchId];
    const batch=(await db.query<Batch>(`SELECT batch_id,prepared_by,allocations FROM ${table}.batches
      WHERE tenant_id=$1 AND batch_id=$2 AND prepared_by<>$3 FOR UPDATE`,[...key,actor.actorId])).rows[0];
    if(!batch || !normalizeAllocations(batch.allocations)) return null;
    const saved=await db.query<Review>(`INSERT INTO ${table}.reviews
      (tenant_id,batch_id,prepared_by,reviewed_by,review_request_id,cash_cents,check_cents)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING
      RETURNING reviewed_by,review_request_id,cash_cents,check_cents,recorded_at`,
      [...key,batch.prepared_by,actor.actorId,input.requestId,input.cashCents,input.checkCents]);
    const review=saved.rows[0] ?? (await db.query<Review>(`SELECT reviewed_by,review_request_id,cash_cents,
      check_cents,recorded_at FROM ${table}.reviews WHERE tenant_id=$1 AND batch_id=$2
      AND reviewed_by=$3 AND review_request_id=$4 AND cash_cents=$5 AND check_cents=$6`,
      [...key,actor.actorId,input.requestId,input.cashCents,input.checkCents])).rows[0];
    return review ? receipt(actor.tenantId,batch,review) : null;
  });
}

export async function readGivingPilotReview(db:Pool,actor:Actor,batchId:string){
  if(!validActor(actor) || !uuid(batchId)) return null;
  const {rows:[row]}=await db.query<Batch & Review>(`SELECT b.batch_id,b.prepared_by,b.allocations,
    r.reviewed_by,r.review_request_id,r.cash_cents,r.check_cents,r.recorded_at
    FROM ${table}.batches b JOIN ${table}.reviews r USING(tenant_id,batch_id)
    JOIN ${table}.members m ON m.tenant_id=b.tenant_id AND m.user_id=$3 AND m.active
    WHERE b.tenant_id=$1 AND b.batch_id=$2 AND
      ((m.role='preparer' AND b.prepared_by=m.user_id) OR (m.role='reviewer' AND r.reviewed_by=m.user_id))`,
    [actor.tenantId,batchId,actor.actorId]);
  return row ? receipt(actor.tenantId,row,row) : null;
}

// The reviewer confirms the exact immutable batch without seeing the values
// they're supposed to count independently.
export async function previewGivingPilotBatch(db:Pool,actor:Actor,batchId:string){
  if(!validActor(actor) || !uuid(batchId)) return null;
  const {rows:[row]}=await db.query<{batch_id:string; fund_count:number}>(`SELECT b.batch_id,
    jsonb_array_length(b.allocations) AS fund_count FROM ${table}.batches b
    JOIN ${table}.members m ON m.tenant_id=b.tenant_id AND m.user_id=$3
    WHERE b.tenant_id=$1 AND b.batch_id=$2 AND b.prepared_by<>$3 AND m.role='reviewer' AND m.active
      AND NOT EXISTS (SELECT 1 FROM ${table}.reviews r WHERE r.tenant_id=b.tenant_id AND r.batch_id=b.batch_id)`,
    [actor.tenantId,batchId,actor.actorId]);
  return row ? {batchId:row.batch_id,version:1 as const,fundCount:row.fund_count} : null;
}
