import {sql} from 'drizzle-orm';
import {db} from '../../db.js';

type Scope={tenant:string;drawer:string;actor:string;manager:boolean};
type Source={stationId:string;drawerId:string;receiptId:string;refundId:string;amountCents:number;
  originalTotalCents:number;frozenTotal:string|null;paid:string|null;cashOut:string|null;finalCount:string;reconciledTiming:boolean;
  issuedAt:string|Date;recordedAt:string|Date};
export async function readCashRefundAcknowledgment(s:Scope,station:string,receipt:string,refund:string){
  const query=await db.execute<Source>(sql`SELECT d.station_id AS "stationId",d.id AS "drawerId",p.receipt_id AS "receiptId",
    r.operation_id AS "refundId",r.amount_cents AS "amountCents",r.recorded_at AS "recordedAt",p.posted_at AS "issuedAt",
    o.total_cents AS "originalTotalCents",(CASE WHEN jsonb_typeof(p.receipt_quote->'totalCents')='number'
      THEN p.receipt_quote->>'totalCents' END) AS "frozenTotal",cash.paid,cash.final_count AS "finalCount",returned.amount AS "cashOut",
    r.recorded_at>=p.posted_at AS "reconciledTiming"
    FROM food_register_drawers d JOIN food_register_cash_refunds r ON r.tenant_id=d.tenant_id AND r.drawer_id=d.id
    JOIN food_register_cash_postings p ON p.tenant_id=r.tenant_id AND p.drawer_id=r.drawer_id AND p.receipt_id=r.receipt_id
    JOIN food_register_orders o ON o.tenant_id=p.tenant_id AND o.drawer_id=p.drawer_id AND o.id=p.order_id
    JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    CROSS JOIN LATERAL(SELECT sum(c.applied_cents)::text AS paid,count(*) FILTER(WHERE c.receipt_id IS NOT NULL)::text AS final_count
      FROM food_register_cash_postings c WHERE c.tenant_id=o.tenant_id AND c.drawer_id=o.drawer_id AND c.order_id=o.id) cash
    CROSS JOIN LATERAL(SELECT sum(other.amount_cents)::text AS amount FROM food_register_cash_refunds other
      WHERE other.tenant_id=r.tenant_id AND other.drawer_id=r.drawer_id AND other.receipt_id=r.receipt_id) returned
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id=${station} AND o.station_id=d.station_id
      AND r.receipt_id=${receipt} AND r.operation_id=${refund}::uuid AND o.menu_id IS NOT NULL AND o.remaining_cents=0 AND o.voided_at IS NULL
      AND m.role IN ('owner','admin','member') AND (d.cashier_id=${s.actor} OR
        (${s.manager} AND (m.role IN ('owner','admin') OR EXISTS(SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=d.tenant_id AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
            AND a.access_level IN ('manager','module_admin')))))
    LIMIT 2`);
  if(query.rows.length!==1)return null;
  const x=query.rows[0],original=x.originalTotalCents,amount=x.amountCents;
  if(!x.reconciledTiming||x.finalCount!=='1'||!Number.isSafeInteger(original)||original<=0||
    !Number.isSafeInteger(amount)||amount<=0||amount>original||
    x.frozenTotal!==String(original)||x.paid!==String(original)||!x.cashOut||!/^\d{1,10}$/.test(x.cashOut)||
    Number(x.cashOut)<amount||Number(x.cashOut)>original)return null;
  return {stationId:x.stationId,drawerId:x.drawerId,receiptId:x.receiptId,refundId:x.refundId,amountCents:amount,originalTotalCents:original,
    currency:'USD' as const,recordedAt:new Date(x.recordedAt).toISOString(),issuedAt:new Date(x.issuedAt).toISOString()};
}
