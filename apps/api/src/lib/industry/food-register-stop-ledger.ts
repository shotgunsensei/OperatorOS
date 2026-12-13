import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db.js';
import { exactStopRefundCategories } from './food-stop-refund-evidence.js';

type Scope={tenant:string;stop:string;actor:string;includeRefundCategories?:boolean};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
const reason=z.string().trim().min(1).max(240).refine(s=>![...s].some(c=>c.charCodeAt(0)<32||c.charCodeAt(0)===127));
export const stopDrawerInput=z.object({action:z.enum(['link','unlink']),revision:z.number().int().min(0).max(2147483646),reason}).strict();
export const stopReviewInput=z.object({basisDigest:z.string().regex(/^[a-f0-9]{64}$/),allCashDrawers:z.literal(true),reason}).strict();
type Link=z.infer<typeof stopDrawerInput>;
type Review=z.infer<typeof stopReviewInput>;
type Status='REGISTER_STOP_LEDGER_NOT_FOUND'|'REGISTER_STOP_DRAWER_ALREADY_LINKED'|'REGISTER_STOP_DRAWER_NOT_CLOSED'|
  'REGISTER_STOP_DRAWER_CHANGED'|'REGISTER_STOP_REVIEW_CHANGED'|'REGISTER_STOP_LEDGER_CONFLICT'|'REGISTER_STOP_DRAWER_LIMIT';
export class RegisterStopLedgerError extends Error {
  constructor(readonly code:Status){super(code);}
}
const unavailable=()=>new RegisterStopLedgerError('REGISTER_STOP_LEDGER_NOT_FOUND');
const drawerLimit=32;

export async function authorizeFoodStopManager(tx:Tx,s:Omit<Scope,'stop'>,write:boolean){
  // Existing Food service event and actuals writes use this same tenant
  // advisory lock. This report never allocates cash based on wall-clock time.
  await tx.execute(sql`SELECT ${write?sql`pg_advisory_xact_lock`:sql`pg_advisory_xact_lock_shared`}(
    hashtextextended(${'industry-v1:'+s.tenant+':food-truck-ops'},0))`);
  const member=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m
    JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member')
    FOR SHARE OF m,u`)).rows[0];
  if(!member)throw unavailable();
  if(!['owner','admin'].includes(member.role)){
    const grant=await tx.execute(sql`SELECT a.id FROM tenant_user_module_access a JOIN modules m ON m.id=a.module_id
      AND m.slug='food-truck-ops' AND m.archived_at IS NULL
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin')
      FOR SHARE OF a`);
    if(!grant.rows.length)throw unavailable();
  }
}
async function authorize(tx:Tx,s:Scope,write:boolean){
  await authorizeFoodStopManager(tx,s,write);
  const event=await tx.execute(sql`SELECT 1 FROM module_workflow_items
    WHERE id=${s.stop} AND tenant_id=${s.tenant} AND module_slug='food-truck-ops'
      AND item_type='industry_v1:service_event' AND status='closed' AND deleted_at IS NULL FOR SHARE`);
  if(!event.rows.length)throw unavailable();
}
const latest= (tenant:string)=>sql`SELECT DISTINCT ON(drawer_id) drawer_id,stop_id,operation_id,action,revision
  FROM food_register_stop_drawer_events WHERE tenant_id=${tenant} ORDER BY drawer_id,revision DESC`;

type Event=Link & {id:string;drawerId:string;stopId:string;actorId:string|null;recordedAt:Date|string};
const eventColumns=sql`operation_id AS id,drawer_id AS "drawerId",stop_id AS "stopId",action,revision,reason,
  actor_id AS "actorId",recorded_at AS "recordedAt"`;
const eventValue=(e:Event)=>({...e,recordedAt:new Date(e.recordedAt).toISOString()});
export async function recordStopDrawer(s:Scope,drawer:string,id:string,input:Link){
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    const prior=(await tx.execute<Event>(sql`SELECT ${eventColumns} FROM food_register_stop_drawer_events
      WHERE tenant_id=${s.tenant} AND drawer_id=${drawer} AND operation_id=${id}::uuid`)).rows[0];
    if(prior){
      if(prior.actorId!==s.actor||prior.stopId!==s.stop||prior.action!==input.action||
        prior.revision!==input.revision+1||prior.reason!==input.reason)throw new RegisterStopLedgerError('REGISTER_STOP_LEDGER_CONFLICT');
      return {created:false,value:eventValue(prior)};
    }
    const drawerRow=(await tx.execute<{closed:boolean}>(sql`SELECT d.closed_at IS NOT NULL
      AND c.drawer_id IS NOT NULL AS closed FROM food_register_drawers d LEFT JOIN food_register_closes c
      ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      WHERE d.tenant_id=${s.tenant} AND d.id=${drawer} AND d.station_id IS NOT NULL FOR SHARE OF d`)).rows[0];
    if(!drawerRow)throw unavailable();
    if(!drawerRow.closed)throw new RegisterStopLedgerError('REGISTER_STOP_DRAWER_NOT_CLOSED');
    const current=(await tx.execute<Event>(sql`SELECT ${eventColumns} FROM food_register_stop_drawer_events
      WHERE tenant_id=${s.tenant} AND drawer_id=${drawer} ORDER BY revision DESC LIMIT 1`)).rows[0];
    if(input.action==='link'&&current?.action==='link')throw new RegisterStopLedgerError('REGISTER_STOP_DRAWER_ALREADY_LINKED');
    if((current?.revision??0)!==input.revision||(input.action==='unlink'&&(current?.action!=='link'||current.stopId!==s.stop)))
      throw new RegisterStopLedgerError('REGISTER_STOP_DRAWER_CHANGED');
    if(input.action==='link'){
      const count=(await tx.execute<{count:number}>(sql`WITH current AS (${latest(s.tenant)})
        SELECT count(*)::int AS count FROM current WHERE stop_id=${s.stop} AND action='link'`)).rows[0]?.count??0;
      if(count>=drawerLimit)throw new RegisterStopLedgerError('REGISTER_STOP_DRAWER_LIMIT');
    }
    const result=(await tx.execute<Event>(sql`INSERT INTO food_register_stop_drawer_events
      (tenant_id,drawer_id,stop_id,operation_id,action,revision,reason,actor_id)
      VALUES (${s.tenant},${drawer},${s.stop},${id}::uuid,${input.action},${input.revision+1},${input.reason},${s.actor})
      RETURNING ${eventColumns}`)).rows[0];
    if(!result)throw new Error('Stop drawer allocation event did not commit');
    return {created:true,value:eventValue(result)};
  });
}
type Drawer={id:string;stationLabel:string;closedAt:string|Date;revision:number};
const drawerValue=(d:Drawer)=>({...d,closedAt:new Date(d.closedAt).toISOString()});
export async function listStopDrawerCandidates(s:Scope,after?:string){
  return db.transaction(async tx=>{
    await authorize(tx,s,false);
    const cursor=after??null;
    if(cursor&&!(await tx.execute(sql`SELECT 1 FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      WHERE d.tenant_id=${s.tenant} AND d.id=${cursor} AND d.station_id IS NOT NULL`)).rows.length)throw unavailable();
    const rows=(await tx.execute<Drawer>(sql`WITH current AS (${latest(s.tenant)})
      SELECT d.id,st.label AS "stationLabel",c.closed_at AS "closedAt",coalesce(chain.revision,0)::int AS revision
      FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      JOIN food_register_stations st ON st.tenant_id=d.tenant_id AND st.id=d.station_id
      LEFT JOIN current chain ON chain.drawer_id=d.id
      WHERE d.tenant_id=${s.tenant} AND d.closed_at IS NOT NULL AND (chain.action IS NULL OR chain.action='unlink')
        AND (${cursor}::varchar IS NULL OR d.id>${cursor}) ORDER BY d.id LIMIT 26`)).rows;
    const drawers=rows.slice(0,25).map(drawerValue);
    return {drawers,nextCursor:rows.length>25?drawers.at(-1)?.id??null:null};
  });
}

// Never cast malformed historic JSON, and never use original tender received
// as revenue. The receipt structure is an immutable priced snapshot.
const quoteCents=(key:'taxableCents'|'taxCents'|'tipCents'|'totalCents')=>{
  const v=sql`p.receipt_quote->>${key}::text`;
  return sql`CASE WHEN jsonb_typeof(p.receipt_quote->${key}::text)='number' AND ${v} ~ '^[0-9]{1,9}$'
    THEN (${v})::bigint ELSE NULL END`;
};
const knownCents=(x:unknown)=>typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<=999_999_999?x:null;
const safeNumber=(x:string|number)=>{const v=Number(x);return Number.isSafeInteger(v)?v:null;};
type CashRow={gross:string;receiptTotal:string;taxable:string;tax:string;tip:string;refund:string;
  receipts:number;recipeCovered:number;malformed:number;varianceDrawers:number;inconsistentDrawers:number};
type Costs={foodCents:number|null;laborCents:number|null;feesCents:number|null};
type ReviewValue={id:string;basisDigest:string;contributionCents:number;reviewedAt:string};
async function buildReport(tx:Tx,s:Scope){
  const links=(await tx.execute<Drawer & {operationId:string}>(sql`WITH current AS (${latest(s.tenant)})
    SELECT d.id,st.label AS "stationLabel",c.closed_at AS "closedAt",l.revision,l.operation_id AS "operationId"
    FROM current l JOIN food_register_drawers d ON d.tenant_id=${s.tenant} AND d.id=l.drawer_id AND d.closed_at IS NOT NULL
    JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
    JOIN food_register_stations st ON st.tenant_id=d.tenant_id AND st.id=d.station_id
    WHERE l.stop_id=${s.stop} AND l.action='link' ORDER BY d.id LIMIT ${drawerLimit+1}`)).rows;
  if(links.length>drawerLimit)throw new Error('Stop exceeds bounded cash allocation range');
  const ids=links.map(link=>link.id);
  const totals=(await tx.execute<CashRow>(sql`WITH draws AS (
    SELECT d.id,c.applied_cash_cents,c.refunded_cash_cents,c.variance_cents-c.movement_net_cents+c.refunded_cash_cents AS variance
    FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
    WHERE d.tenant_id=${s.tenant} AND d.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  ), payments AS (
    SELECT p.* FROM food_register_cash_postings p JOIN draws d ON d.id=p.drawer_id WHERE p.tenant_id=${s.tenant}
  ), refund AS (
    SELECT f.drawer_id,sum(f.amount_cents)::bigint AS cents FROM food_register_cash_refunds f JOIN draws d ON d.id=f.drawer_id
    WHERE f.tenant_id=${s.tenant} GROUP BY f.drawer_id
  ), paid AS (
    SELECT ${quoteCents('taxableCents')} AS taxable,${quoteCents('taxCents')} AS tax,
      ${quoteCents('tipCents')} AS tip,${quoteCents('totalCents')} AS total,u.status
    FROM payments p LEFT JOIN food_register_sale_stock_usage u ON u.tenant_id=p.tenant_id
      AND u.drawer_id=p.drawer_id AND u.receipt_id=p.receipt_id AND u.order_id=p.order_id
    WHERE p.receipt_id IS NOT NULL
  ), valid AS (
    SELECT *,taxable+tax+tip=total AS balanced FROM paid
  ), receipt_statistics AS (
    SELECT count(*)::int AS receipts,count(*) FILTER(WHERE status='deducted')::int AS covered,
      count(*) FILTER(WHERE balanced IS DISTINCT FROM true)::int AS malformed,
      coalesce(sum(total),0)::bigint AS total,coalesce(sum(taxable),0)::bigint AS taxable,
      coalesce(sum(tax),0)::bigint AS tax,coalesce(sum(tip),0)::bigint AS tip
    FROM valid
  )
  SELECT (SELECT coalesce(sum(applied_cents),0)::bigint FROM payments) AS gross,
    (SELECT coalesce(sum(cents),0)::bigint FROM refund) AS refund,
    receipts,covered AS "recipeCovered",malformed,total AS "receiptTotal",taxable,tax,tip,
    (SELECT count(*)::int FROM draws WHERE variance<>0) AS "varianceDrawers",
    (SELECT count(*)::int FROM draws d LEFT JOIN refund f ON f.drawer_id=d.id
      WHERE d.applied_cash_cents<>(SELECT coalesce(sum(p.applied_cents),0)::bigint FROM payments p WHERE p.drawer_id=d.id)
        OR d.refunded_cash_cents<>coalesce(f.cents,0)) AS "inconsistentDrawers"
  FROM receipt_statistics`)).rows[0];
  if(!totals)throw new Error('Stop cash evidence query did not return its totals');
  const recordedRows=(await tx.execute<{id:string;version:number;data:Record<string,unknown>}>(sql`SELECT id,version,data
    FROM module_workflow_items WHERE tenant_id=${s.tenant} AND module_slug='food-truck-ops'
      AND item_type='industry_v1:event_actuals' AND status='recorded' AND deleted_at IS NULL
      AND data->>'eventId'=${s.stop} ORDER BY id LIMIT 2`)).rows;
  const recorded=recordedRows.length===1?recordedRows[0]:undefined;
  const costs:Costs={
    foodCents:knownCents(recorded?.data.foodCents),
    laborCents:knownCents(recorded?.data.laborCents),
    feesCents:knownCents(recorded?.data.feesCents),
  };
  const gross=safeNumber(totals.gross),refund=safeNumber(totals.refund),taxable=safeNumber(totals.taxable);
  const auditOk=gross!==null&&refund!==null&&gross>=refund&&taxable!==null&&totals.malformed===0&&
    totals.receipts>0&&BigInt(totals.gross)===BigInt(totals.receiptTotal)&&totals.inconsistentDrawers===0;
  const tax=safeNumber(totals.tax),tip=safeNumber(totals.tip);
  const proof=s.includeRefundCategories&&auditOk&&refund!==null&&refund>0?await exactStopRefundCategories(tx,s.tenant,ids,refund):null;
  const refundEvidence=proof&&taxable!==null&&tax!==null&&tip!==null&&proof.itemsCents<=taxable&&proof.taxCents<=tax&&proof.tipCents<=tip?proof:null;
  const canSplit=auditOk&&(refund===0||refundEvidence!==null);
  const netItems=canSplit&&taxable!==null?taxable-(refundEvidence?.itemsCents??0):null;
  let state:'no_drawers'|'no_sales'|'refund_allocation_unknown'|'cash_unreconciled'|'drawer_variance'|
    'direct_costs_missing'|'needs_review'='needs_review';
  if(!links.length)state='no_drawers';
  else if(refund!==null&&refund>0&&!refundEvidence)state='refund_allocation_unknown';
  else if(!totals.receipts&&gross===0)state='no_sales';
  else if(!auditOk)state='cash_unreconciled';
  else if(totals.varianceDrawers>0)state='drawer_variance';
  else if(costs.foodCents===null||costs.laborCents===null||costs.feesCents===null)state='direct_costs_missing';

  const cash={grossCents:gross,refundCents:refund,netAfterRefundsCents:gross!==null&&refund!==null&&gross>=refund?gross-refund:null,
    beforeTaxAndTipsCents:netItems,taxCents:canSplit&&tax!==null?tax-(refundEvidence?.taxCents??0):null,
    tipCents:canSplit&&tip!==null?tip-(refundEvidence?.tipCents??0):null,
    receipts:totals.receipts,recipeCoveredReceipts:totals.recipeCovered,varianceDrawers:totals.varianceDrawers};
  const candidateCents=state==='needs_review'?safeNumber((netItems??0)-(costs.foodCents??0)-(costs.laborCents??0)-(costs.feesCents??0)):null;
  if(state==='needs_review'&&candidateCents===null)state='cash_unreconciled';
  const basisDigest=createHash('sha256').update(JSON.stringify([
    'food-stop-ledger-v1',s.tenant,s.stop,links.map(link=>[link.id,link.operationId,link.revision]),
    recorded?.id??null,recorded?.version??null,cash,costs,state,...(refundEvidence?[refundEvidence.digest]:[]),
  ])).digest('hex');
  const split=refundEvidence?{itemsCents:refundEvidence.itemsCents,taxCents:refundEvidence.taxCents,
    tipCents:refundEvidence.tipCents,refundCount:refundEvidence.refundCount}:null;
  return {links:links.map(({operationId:_,...row})=>drawerValue(row)),cash,costs,state,candidateCents,basisDigest,
    ...(split?{refundCategories:split}:{})};
}

export type FoodStopTraceScope=Scope;
export type FoodStopTraceTransaction=Tx;
export async function readStopLedgerInTransaction(tx:Tx,s:Scope){
    await authorize(tx,s,false);
    const {candidateCents,...report}=await buildReport(tx,s);
    const last=report.state==='needs_review'&&(await tx.execute<{id:string;reviewedAt:Date|string}>(sql`SELECT id,reviewed_at AS "reviewedAt"
      FROM food_register_stop_reviews WHERE tenant_id=${s.tenant} AND stop_id=${s.stop} AND basis_digest=${report.basisDigest}
      ORDER BY reviewed_at DESC,id DESC LIMIT 1`)).rows[0];
    return {...report,state:last?'reviewed':report.state,
      contributionCents:last?candidateCents:null,
      review:last?{id:last.id,reviewedAt:new Date(last.reviewedAt).toISOString()}:null};
}
export async function readStopLedger(s:Scope){
  return db.transaction(tx=>readStopLedgerInTransaction(tx,s));
}

type Reviewed={id:string;basisDigest:string;actorId:string|null;reason:string;reviewedAt:Date|string;snapshot:{contributionCents:number}};
const reviewColumns=sql`id,basis_digest AS "basisDigest",reviewed_by AS "actorId",reason,reviewed_at AS "reviewedAt",snapshot`;
const reviewValue=(r:Reviewed):ReviewValue=>({id:r.id,basisDigest:r.basisDigest,contributionCents:r.snapshot.contributionCents,
  reviewedAt:new Date(r.reviewedAt).toISOString()});
export async function reviewStopLedger(s:Scope,id:string,input:Review){
  return db.transaction(async tx=>{
    await authorize(tx,s,true);
    const old=(await tx.execute<Reviewed>(sql`SELECT ${reviewColumns} FROM food_register_stop_reviews
      WHERE tenant_id=${s.tenant} AND stop_id=${s.stop} AND id=${id}::uuid`)).rows[0];
    if(old){
      if(old.actorId!==s.actor||old.reason!==input.reason||old.basisDigest!==input.basisDigest)
        throw new RegisterStopLedgerError('REGISTER_STOP_LEDGER_CONFLICT');
      return {created:false,value:reviewValue(old)};
    }
    const {candidateCents,...basis}=await buildReport(tx,s);
    if(basis.state!=='needs_review'||basis.basisDigest!==input.basisDigest||candidateCents===null)
      throw new RegisterStopLedgerError('REGISTER_STOP_REVIEW_CHANGED');
    const created=(await tx.execute<Reviewed>(sql`INSERT INTO food_register_stop_reviews
      (tenant_id,stop_id,id,basis_digest,reason,snapshot,reviewed_by)
      VALUES (${s.tenant},${s.stop},${id}::uuid,${basis.basisDigest},${input.reason},
        ${JSON.stringify({...basis,contributionCents:candidateCents,allCashDrawers:true})}::jsonb,${s.actor})
      RETURNING ${reviewColumns}`)).rows[0];
    if(!created)throw new Error('Stop review did not commit');
    return {created:true,value:reviewValue(created)};
  });
}
