import type {Pool} from 'pg';
import {createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';

type Scope={tenant:string;station:string;drawer:string;actor:string;manager:boolean};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const voidReviewInput=z.object({basis:z.string().regex(/^[a-f0-9]{64}$/),
  outcome:z.enum(['confirmed_unpaid','followup_required']),sourceRef:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/),
  internalOnly:z.literal(true)}).strict();
type Input=z.infer<typeof voidReviewInput>;
export class VoidReviewError extends Error{constructor(readonly code:'VOID_REVIEW_NOT_FOUND'|'VOID_REVIEW_CHANGED'|'VOID_REVIEW_INDEPENDENT'|'VOID_REVIEW_CONFLICT'){super(code);}}
const fail=(code:VoidReviewError['code'])=>new VoidReviewError(code);

export async function ensureFoodVoidReview(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_register_void_reviews (
    tenant_id varchar(36) NOT NULL,drawer_id varchar(36) NOT NULL,order_id varchar(36) NOT NULL,
    command_id uuid NOT NULL,digest char(64) NOT NULL,outcome varchar(20) NOT NULL,source_ref varchar(40) NOT NULL,
    reviewed_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,reviewed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(tenant_id,drawer_id,order_id), UNIQUE(tenant_id,command_id),
    CONSTRAINT food_void_review_order_fk FOREIGN KEY(tenant_id,drawer_id,order_id)
      REFERENCES food_register_orders(tenant_id,drawer_id,id) ON DELETE CASCADE,
    CONSTRAINT food_void_review_fields_ck CHECK(digest ~ '^[a-f0-9]{64}$' AND outcome IN ('confirmed_unpaid','followup_required')
      AND source_ref ~ '^[A-Z0-9][A-Z0-9-]{5,39}$')
  )`);
}
export async function verifyFoodVoidReview(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{ok:boolean}>(`SELECT count(*)=5 AS ok FROM pg_constraint
    WHERE conrelid=to_regclass('food_register_void_reviews') AND convalidated AND contype IN ('p','u','c','f')
      AND conname IN ('food_register_void_reviews_pkey','food_register_void_reviews_tenant_id_command_id_key',
        'food_register_void_reviews_reviewed_by_fkey','food_void_review_order_fk','food_void_review_fields_ck')`);
  if(!result.rows[0]?.ok)throw new Error('Register void review schema incomplete');
}
async function authorize(tx:Tx,s:Scope){
  const row=(await tx.execute<{role:string}>(sql`SELECT m.role FROM food_register_drawers d
    JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id AND c.closed_at=d.closed_at
    JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id=${s.station}
      AND m.role IN('owner','admin','member') AND (${s.manager} OR c.cashier_id=${s.actor}) FOR SHARE OF d,c,m,u`)).rows[0];
  if(!row)throw fail('VOID_REVIEW_NOT_FOUND');
  if(s.manager&&row.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
    WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
      AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`)).rows.length)throw fail('VOID_REVIEW_NOT_FOUND');
}
type Original={id:string;version:number;reason:string;voidActor:string|null;voidedAt:Date|string;sealedAt:Date|string;
  exactVoid:string;exactClose:string;total:number;frozen:string};
type Review={commandId:string;basis:string;outcome:Input['outcome'];sourceRef:string;reviewedBy:string|null;reviewedAt:Date|string};
type Stored=Original & {review:Review|null};
const wire=(r:Review)=>({basis:r.basis,outcome:r.outcome,sourceRef:r.sourceRef,reviewedAt:new Date(r.reviewedAt).toISOString()});
const exact=(s:Scope,o:Original)=>createHash('sha256').update(JSON.stringify([
  s.tenant,s.station,s.drawer,o.id,o.version,o.reason,o.voidActor,o.exactVoid,o.exactClose,o.total,o.frozen,
])).digest('hex');

async function source(tx:Tx,s:Scope,order:string|null,after:string|null){
  return (await tx.execute<Stored>(sql`SELECT o.id,o.version,o.void_reason AS reason,o.void_actor_id AS "voidActor",
    o.voided_at AS "voidedAt",c.closed_at AS "sealedAt",to_char(o.voided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS "exactVoid",
    to_char(c.closed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US') AS "exactClose",
    o.total_cents AS total,o.quote::text AS frozen,CASE WHEN v.order_id IS NOT NULL THEN jsonb_build_object(
      'commandId',v.command_id,'basis',v.digest,'outcome',v.outcome,'sourceRef',v.source_ref,'reviewedBy',v.reviewed_by,'reviewedAt',v.reviewed_at) END AS review
    FROM food_register_orders o JOIN food_register_closes c ON c.tenant_id=o.tenant_id AND c.drawer_id=o.drawer_id
    LEFT JOIN food_register_void_reviews v ON v.tenant_id=o.tenant_id AND v.drawer_id=o.drawer_id AND v.order_id=o.id
    WHERE o.tenant_id=${s.tenant} AND o.drawer_id=${s.drawer} AND o.station_id=${s.station} AND o.menu_id IS NOT NULL
      AND o.voided_at<=c.closed_at AND o.void_reason IS NOT NULL AND o.remaining_cents=o.total_cents AND o.total_cents>0
      AND (${order}::varchar IS NULL OR o.id=${order}) AND (${after}::varchar IS NULL OR o.id>${after})
      AND NOT EXISTS(SELECT 1 FROM food_register_cash_postings p
        WHERE p.tenant_id=o.tenant_id AND p.drawer_id=o.drawer_id AND p.order_id=o.id)
    ORDER BY o.id LIMIT 26`)).rows;
}
export async function listFoodVoidReviews(s:Scope,after?:string){
  return db.transaction(async tx=>{
    await authorize(tx,s);
    const rows=await source(tx,s,null,after??null);
    const entries=rows.slice(0,25).map(o=>{
      const basis=exact(s,o);
      return {id:o.id,reason:s.manager||s.actor===o.voidActor?o.reason:null,voidedAt:new Date(o.voidedAt).toISOString(),basis:s.manager?basis:null,
        status:o.review?(o.review.basis===basis?'reviewed':'mismatched'):'awaiting_review',
        review:o.review&&o.review.basis===basis?(s.manager?wire(o.review):{...wire(o.review),basis:null,sourceRef:null}):null,
        canReview:s.manager&&!!o.voidActor&&s.actor!==o.voidActor&&!o.review};
    });
    return {entries,nextCursor:rows.length>25?entries.at(-1)?.id??null:null};
  });
}
export async function recordFoodVoidReview(s:Scope,order:string,commandId:string,input:Input){
  return db.transaction(async tx=>{
    if(!s.manager)throw fail('VOID_REVIEW_NOT_FOUND');
    await authorize(tx,s);
    // Closed drawer + private advisory order lock; never updates the old ticket, receipt or close.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'food-void-review:'+s.tenant+':'+s.drawer+':'+order},0))`);
    const o=(await source(tx,s,order,null))[0];
    if(!o)throw fail('VOID_REVIEW_NOT_FOUND');
    if(!o.voidActor||s.actor===o.voidActor)throw fail('VOID_REVIEW_INDEPENDENT');
    const digest=exact(s,o);
    if(digest!==input.basis)throw fail('VOID_REVIEW_CHANGED');
    if(o.review){
      const r=o.review;
      if(r.reviewedBy!==s.actor||r.commandId!==commandId||r.basis!==input.basis||r.outcome!==input.outcome||r.sourceRef!==input.sourceRef)
        throw fail('VOID_REVIEW_CONFLICT');
      return {created:false,value:wire(r)};
    }
    const saved=(await tx.execute<Review>(sql`INSERT INTO food_register_void_reviews
      (tenant_id,drawer_id,order_id,command_id,digest,outcome,source_ref,reviewed_by)
      VALUES(${s.tenant},${s.drawer},${order},${commandId}::uuid,${digest},${input.outcome},${input.sourceRef},${s.actor})
      ON CONFLICT DO NOTHING RETURNING command_id AS "commandId",digest AS basis,outcome,source_ref AS "sourceRef",
        reviewed_by AS "reviewedBy",reviewed_at AS "reviewedAt"`)).rows[0];
    if(!saved)throw fail('VOID_REVIEW_CONFLICT');
    return {created:true,value:wire(saved)};
  });
}
