import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {db} from '../../db.js';
import {foodBusinessDayWindow} from '@operatoros/sdk/food-register-pricing';

export const stationCloseDay=z.object({day:z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(day=>{
  const d=new Date(day+'T00:00:00.000Z');return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===day;
}) ,timezone:z.string().max(64).optional()}).strict().superRefine(({day,timezone},ctx)=>{if(!foodBusinessDayWindow(day,timezone))ctx.addIssue({code:'custom',message:'Choose a valid named business time zone with unique day boundaries.'});});
type Scope={tenant:string;actor:string;manager:boolean};
type Fact={id:string;openedAt:Date|string;closedAt:Date|string|null;drawerOpen:boolean;valid:boolean;isCarryIn:boolean;
  opening:string|null;cash:string|null;movements:string|null;refunds:string|null;expected:string|null;counted:string|null;variance:string|null};
const keys=['opening','cash','movements','refunds','expected','counted','variance'] as const;
type Amounts=Record<(typeof keys)[number],string>;
const iso=(d:Date|string)=>new Date(d).toISOString();


export async function readStationCloseDay(s:Scope,station:string,day:string,timezone?:string){
  if(!s.manager)return null;
  const range=foodBusinessDayWindow(day,timezone);if(!range)return null;
  const {start,end}=range;
  const rs=await db.execute<{observedAt:Date|string;drawers:Fact[]}>(sql`
    WITH visible AS (
      SELECT st.tenant_id,st.id FROM food_register_stations st JOIN tenant_users m
        ON m.tenant_id=st.tenant_id AND m.user_id=${s.actor}
      JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE st.tenant_id=${s.tenant} AND st.id=${station} AND (m.role IN ('owner','admin') OR
        (m.role='member' AND EXISTS(SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.user_id=m.user_id AND a.tenant_id=m.tenant_id AND a.access_level IN ('manager','module_admin')
            AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL)))
    ), picked AS (
      SELECT d.tenant_id,d.id,d.cashier_id,d.float_cents,d.opened_at,d.closed_at,
        c.drawer_id AS sealed,c.cashier_id AS seal_cashier,c.closed_at AS seal_time,c.opening_float_cents,c.applied_cash_cents,
        c.expected_cents,c.counted_cents,c.variance_cents,c.movement_net_cents,c.refunded_cash_cents
      FROM visible st JOIN food_register_drawers d ON d.tenant_id=st.tenant_id AND d.station_id=st.id
      LEFT JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
      WHERE (d.closed_at>=${start}::timestamptz AND d.closed_at<${end}::timestamptz)
        OR (c.closed_at>=${start}::timestamptz AND c.closed_at<${end}::timestamptz)
        OR (d.closed_at IS NULL AND d.opened_at<${end}::timestamptz AND statement_timestamp()>=${start}::timestamptz)
      ORDER BY coalesce(c.closed_at,d.closed_at,d.opened_at),d.id LIMIT 201
    ), facts AS (
      SELECT p.id,p.opened_at AS "openedAt",coalesce(p.seal_time,p.closed_at) AS "closedAt",
        p.closed_at IS NULL AND p.sealed IS NULL AS "drawerOpen",p.opened_at<${start}::timestamptz AS "isCarryIn",
        coalesce(p.closed_at=p.seal_time AND p.seal_time>=p.opened_at AND p.seal_time<=statement_timestamp()
          AND p.cashier_id IS NOT DISTINCT FROM p.seal_cashier AND p.float_cents=p.opening_float_cents
          AND p.applied_cash_cents=cash.amount AND p.movement_net_cents=move.amount AND p.refunded_cash_cents=refund.amount
          AND p.expected_cents=p.opening_float_cents::numeric+p.applied_cash_cents::numeric
          AND p.variance_cents=p.counted_cents::numeric-p.expected_cents
          AND p.expected_cents::numeric+p.movement_net_cents-p.refunded_cash_cents>=0
          AND NOT (cash.late OR move.late OR refund.late),false) AS valid,
        p.opening_float_cents::text AS opening,p.applied_cash_cents::text AS cash,p.movement_net_cents::text AS movements,
        p.refunded_cash_cents::text AS refunds,(p.expected_cents::numeric+p.movement_net_cents-p.refunded_cash_cents)::text AS expected,
        p.counted_cents::text AS counted,(p.variance_cents::numeric-p.movement_net_cents+p.refunded_cash_cents)::text AS variance
      FROM picked p
      LEFT JOIN LATERAL(SELECT coalesce(sum(x.applied_cents),0) AS amount,coalesce(bool_or(x.posted_at>p.seal_time OR x.posted_at<p.opened_at),false) AS late
        FROM food_register_cash_postings x WHERE x.tenant_id=p.tenant_id AND x.drawer_id=p.id AND p.sealed IS NOT NULL) cash ON true
      LEFT JOIN LATERAL(SELECT coalesce(sum(CASE WHEN x.kind='pay-in' THEN x.amount_cents ELSE -x.amount_cents END),0) AS amount,
        coalesce(bool_or(x.moved_at>p.seal_time OR x.moved_at<p.opened_at),false) AS late
        FROM food_register_movements x WHERE x.tenant_id=p.tenant_id AND x.drawer_id=p.id AND p.sealed IS NOT NULL) move ON true
      LEFT JOIN LATERAL(SELECT coalesce(sum(x.amount_cents),0) AS amount,
        coalesce(bool_or(x.recorded_at>p.seal_time OR x.recorded_at<p.opened_at),false) AS late
        FROM food_register_cash_refunds x WHERE x.tenant_id=p.tenant_id AND x.drawer_id=p.id AND p.sealed IS NOT NULL) refund ON true
    )
    SELECT statement_timestamp() AS "observedAt",
      coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY coalesce(f."closedAt",f."openedAt"),f.id) FROM facts f),'[]'::jsonb) AS drawers
    FROM visible`);
  const row=rs.rows[0];
  if(!row)return null;
  const window={stationId:station,start,end,observedAt:iso(row.observedAt),...(timezone?{localDay:day,timezone:range.timezone}:{})};
  if(row.drawers.length>200)return {...window,status:'too_many_drawers' as const,sealed:[],open:[],unverified:[],totals:null};
  const sealed:Array<Amounts&{drawerId:string;openedAt:string;closedAt:string}>=[];
  const open:Array<{drawerId:string;openedAt:string;isCarryIn:boolean}>=[];
  const unverified:Array<{drawerId:string;openedAt:string;closedAt:string|null}>=[];
  for(const d of row.drawers){
    const basic={drawerId:d.id,openedAt:iso(d.openedAt)};
    if(d.drawerOpen){open.push({...basic,isCarryIn:d.isCarryIn});continue;}
    const closedAt=d.closedAt?iso(d.closedAt):null;
    if(!d.valid||!closedAt||!keys.every(key=>typeof d[key]==='string'&&/^-?\d{1,32}$/.test(d[key]!))){
      unverified.push({...basic,closedAt});continue;
    }
    const amounts=Object.fromEntries(keys.map(k=>[k,d[k]])) as Amounts;
    sealed.push({...basic,closedAt,...amounts});
  }
  const totals=sealed.length&&!unverified.length?
    Object.fromEntries(keys.map(key=>[key,sealed.reduce((sum,value)=>sum+BigInt(value[key]),0n).toString()])) as Amounts:null;
  return {...window,status:unverified.length?'unverified_drawers' as const:sealed.length?'sealed_only' as const:'no_sealed_drawers' as const,
    sealed,open,unverified,totals};
}
