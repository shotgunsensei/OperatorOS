import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {exactShiftBasis,type DiscrepancyInput,type SealedClose} from './food-shift-discrepancy-basis.js';

type Scope={tenant:string;station:string;drawer:string;actor:string;manager:boolean};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Code='SHIFT_DISCREPANCY_NOT_FOUND'|'SHIFT_DISCREPANCY_BALANCED'|'SHIFT_DISCREPANCY_CHANGED'|'SHIFT_DISCREPANCY_CONFLICT';
export class ShiftDiscrepancyError extends Error{constructor(readonly code:Code){super(code);}}
const reject=(code:Code)=>new ShiftDiscrepancyError(code);
type Review={drawerId:string;stationId:string;revision:number;basisDigest:string;frozenClose:NonNullable<ReturnType<typeof exactShiftBasis>>['details'];
  outcome:DiscrepancyInput['outcome'];reason:string;sourceRef:string|null;cashierId:string|null;reviewedBy:string|null;reviewedAt:Date|string};
const fields=sql`drawer_id AS "drawerId",station_id AS "stationId",revision,basis_digest AS "basisDigest",frozen_close AS "frozenClose",
  outcome,reason,source_ref AS "sourceRef",cashier_id AS "cashierId",reviewed_by AS "reviewedBy",reviewed_at AS "reviewedAt"`;
const iso=(x:Date|string)=>new Date(x).toISOString();
const wire=(row:Review)=>({...row,reviewedAt:iso(row.reviewedAt)});
const inDrawer=(s:Scope)=>sql`tenant_id=${s.tenant} AND station_id=${s.station} AND drawer_id=${s.drawer}`;
async function sealed(tx:Tx,s:Scope,write:boolean){
  if(write&&!s.manager)throw reject('SHIFT_DISCREPANCY_NOT_FOUND');
  const row=(await tx.execute<Omit<SealedClose,'closeAt'|'drawerClosedAt'> & {closeAt:Date|string;drawerClosedAt:Date|string;cashierName:string|null;role:string}>(sql`
    SELECT c.closed_at AS "closeAt",d.closed_at AS "drawerClosedAt",c.cashier_id AS "cashierId",staff.name AS "cashierName",m.role,
      c.opening_float_cents AS "openingFloatCents",c.applied_cash_cents::text AS "appliedCashCents",
      c.movement_net_cents::text AS "movementNetCents",c.refunded_cash_cents::text AS "refundedCashCents",
      (c.expected_cents+c.movement_net_cents-c.refunded_cash_cents)::text AS "expectedCents",
      c.counted_cents AS "countedCents",(c.variance_cents-c.movement_net_cents+c.refunded_cash_cents)::text AS "varianceCents"
    FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
    JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    LEFT JOIN users staff ON staff.id=c.cashier_id AND staff.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.station_id=${s.station} AND d.id=${s.drawer} AND d.closed_at=c.closed_at
      AND m.role IN ('owner','admin','member') AND (${s.manager} OR c.cashier_id=${s.actor})
    ${write?sql`FOR UPDATE OF c FOR SHARE OF d,m,u`:sql`FOR SHARE OF c,d,m,u`}
  `)).rows[0];
  if(!row)throw reject('SHIFT_DISCREPANCY_NOT_FOUND');
  if(s.manager&&row.role==='member'){
    const grant=await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND a.access_level IN ('manager','module_admin')
        AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL FOR SHARE OF a`);
    if(!grant.rows.length)throw reject('SHIFT_DISCREPANCY_NOT_FOUND');
  }
  const basis=exactShiftBasis(s.tenant,s.station,s.drawer,{...row,closeAt:iso(row.closeAt),drawerClosedAt:iso(row.drawerClosedAt)});
  if(!basis)throw reject('SHIFT_DISCREPANCY_CHANGED');
  return {basis,operator:{id:row.cashierId,name:row.cashierName}};
}
const history=async(tx:Tx,s:Scope)=>(await tx.execute<Review>(sql`SELECT ${fields} FROM food_shift_discrepancy_reviews
  WHERE ${inDrawer(s)} ORDER BY revision DESC LIMIT 10`)).rows;
export async function readShiftDiscrepancy(s:Scope){
  return db.transaction(async tx=>{
    const {basis,operator}=await sealed(tx,s,false);
    const rows=await history(tx,s);
    return {basisDigest:basis.digest,close:basis.details,operator,nonzero:basis.nonzero,canReview:s.manager&&basis.nonzero,
      revision:rows[0]?.revision??0,reviews:rows.map(wire)};
  });
}
export async function recordShiftDiscrepancy(s:Scope,commandId:string,input:DiscrepancyInput){
  return db.transaction(async tx=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'food-shift-discrepancy:'+s.tenant+':'+commandId},0))`);
    const {basis,operator}=await sealed(tx,s,true);
    const prior=(await tx.execute<Review>(sql`SELECT ${fields} FROM food_shift_discrepancy_reviews
      WHERE tenant_id=${s.tenant} AND command_id=${commandId}::uuid`)).rows[0];
    if(prior){
      if(prior.drawerId!==s.drawer||prior.stationId!==s.station||prior.reviewedBy!==s.actor||prior.revision!==input.revision+1||
        prior.basisDigest!==input.basisDigest||prior.outcome!==input.outcome||prior.reason!==input.reason||prior.sourceRef!==input.sourceRef)
        throw reject('SHIFT_DISCREPANCY_CONFLICT');
      return {created:false,value:wire(prior)};
    }
    if(!basis.nonzero)throw reject('SHIFT_DISCREPANCY_BALANCED');
    if(basis.digest!==input.basisDigest)throw reject('SHIFT_DISCREPANCY_CHANGED');
    const existing=await history(tx,s);
    if((existing[0]?.revision??0)!==input.revision)throw reject('SHIFT_DISCREPANCY_CHANGED');
    const inserted=(await tx.execute<Review>(sql`INSERT INTO food_shift_discrepancy_reviews
      (tenant_id,drawer_id,station_id,revision,command_id,basis_digest,frozen_close,outcome,reason,source_ref,cashier_id,reviewed_by)
      VALUES(${s.tenant},${s.drawer},${s.station},${input.revision+1},${commandId}::uuid,${basis.digest},${JSON.stringify(basis.details)}::jsonb,
        ${input.outcome},${input.reason},${input.sourceRef},${operator.id},${s.actor}) RETURNING ${fields}`)).rows[0];
    if(!inserted)throw new Error('Shift discrepancy review insert did not commit');
    return {created:true,value:wire(inserted)};
  });
}
