import {sql} from 'drizzle-orm';
import {db} from '../../db.js';
import {pickupSlotPlan,type PickupSlotPlan} from './food-pickup-capacity-shape.js';

type Scope={tenant:string;actor:string;stop:string;station:string;manager:boolean};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Stop={date:string;startTime:string;version:number;status:string};
type Plan=Omit<PickupSlotPlan,'baseRevision'|'reviewed'> & {revision:number;commandId:string;stopId:string;stationId:string;reviewedBy:string|null;reviewedAt:string|Date};
type ErrorCode='PICKUP_PLAN_NOT_FOUND'|'PICKUP_PLAN_CHANGED'|'PICKUP_PLAN_SCOPE_CHANGED'|'PICKUP_PLAN_SLOT_BEFORE_STOP'|'PICKUP_PLAN_COMMAND_CONFLICT';
export class PickupCapacityError extends Error{
  constructor(readonly code:ErrorCode){super(code);}
}
const refuse=(code:ErrorCode)=>new PickupCapacityError(code);
const columns=sql`stop_id AS "stopId",station_id AS "stationId",revision,command_id AS "commandId",stop_version AS "stopVersion",
  to_char(local_date,'YYYY-MM-DD') AS date,timezone,paused,slots,reviewed_by AS "reviewedBy",reviewed_at AS "reviewedAt"`;
const inScope=(s:Scope)=>sql`tenant_id=${s.tenant} AND stop_id=${s.stop} AND station_id=${s.station}`;
async function lockScope(tx:Tx,s:Scope,write:boolean,assignedStaffWrites=false){
  await tx.execute(sql`SELECT ${write?sql`pg_advisory_xact_lock`:sql`pg_advisory_xact_lock_shared`}(
    hashtextextended(${'industry-v1:'+s.tenant+':food-truck-ops'},0))`);
  const member=(await tx.execute<{role:string;cashierId:string|null}>(sql`SELECT m.role,st.cashier_id AS "cashierId"
    FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
    JOIN food_register_stations st ON st.tenant_id=m.tenant_id AND st.id=${s.station}
    WHERE m.tenant_id=${s.tenant} AND m.user_id=${s.actor} AND m.role IN ('owner','admin','member')
    FOR SHARE OF m,u,st`)).rows[0];
  if(!member||(!s.manager&&((write&&!assignedStaffWrites)||member.cashierId!==s.actor)))throw refuse('PICKUP_PLAN_NOT_FOUND');
  if(s.manager&&member.role==='member'){
    const granted=await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
        AND a.access_level IN ('manager','module_admin') FOR SHARE OF a,mod`);
    if(!granted.rows.length)throw refuse('PICKUP_PLAN_NOT_FOUND');
  }
  const event=(await tx.execute<Stop>(sql`SELECT version,status,data->>'date' AS date,data->>'startTime' AS "startTime"
    FROM module_workflow_items WHERE tenant_id=${s.tenant} AND id=${s.stop} AND deleted_at IS NULL
      AND module_slug='food-truck-ops' AND item_type='industry_v1:service_event' FOR SHARE`)).rows[0];
  if(!event)throw refuse('PICKUP_PLAN_NOT_FOUND');
  return event;
}
const visible=(p:Plan)=>({revision:p.revision,stopVersion:p.stopVersion,date:p.date,timezone:p.timezone,paused:p.paused,slots:p.slots,
  reviewedAt:new Date(p.reviewedAt).toISOString()});
const current=async(tx:Tx,s:Scope)=>(await tx.execute<Plan>(sql`SELECT ${columns} FROM food_pickup_capacity_plans
  WHERE ${inScope(s)} ORDER BY revision DESC LIMIT 1`)).rows[0];
const inactive=(stop:Stop)=>stop.status==='closed'||stop.status==='cancelled';
export const validatePersistedPickupCapacity=(row:Plan)=>pickupSlotPlan.parse({stopVersion:row.stopVersion,date:row.date,timezone:row.timezone,
  baseRevision:row.revision-1,paused:row.paused,reviewed:true,slots:row.slots});

// Share the same transaction, station assignment, and stop revision locks with related planning desks.
export type PickupPlanningScope=Scope;
export type PickupPlanningTransaction=Tx;
export async function readLockedPickupCapacity(tx:Tx,s:Scope,write:boolean,assignedStaffWrites=false){
  const stop=await lockScope(tx,s,write,assignedStaffWrites),row=await current(tx,s);
  return {stop,row,available:Boolean(row&&!inactive(stop)&&row.stopVersion===stop.version&&row.date===stop.date&&!row.paused)};
}

export async function readPickupCapacity(s:Scope){
  return db.transaction(async tx=>{
    const stop=await lockScope(tx,s,false),row=await current(tx,s);
    let status:'closed'|'unplanned'|'stale'|'paused'|'reviewed';
    if(inactive(stop))status='closed';
    else if(!row)status='unplanned';
    else if(row.stopVersion!==stop.version||row.date!==stop.date)status='stale';
    else status=row.paused?'paused':'reviewed';
    return {status,stop,revision:row?.revision??0,
      plan:row&&(status==='reviewed'||(status==='paused'&&s.manager))?{...visible(row),slots:validatePersistedPickupCapacity(row).slots}:null};
  });
}
export async function reviewPickupCapacity(s:Scope,id:string,input:PickupSlotPlan){
  return db.transaction(async tx=>{
    const stop=await lockScope(tx,s,true);
    const existing=(await tx.execute<Plan>(sql`SELECT ${columns} FROM food_pickup_capacity_plans WHERE tenant_id=${s.tenant}
      AND command_id=${id}::uuid`)).rows[0];
    if(existing){
      if(existing.reviewedBy!==s.actor||existing.stopId!==s.stop||existing.stationId!==s.station||
        JSON.stringify(validatePersistedPickupCapacity(existing))!==JSON.stringify(input))throw refuse('PICKUP_PLAN_COMMAND_CONFLICT');
      return {created:false,value:{revision:existing.revision}};
    }
    if(inactive(stop)||input.stopVersion!==stop.version||input.date!==stop.date)throw refuse('PICKUP_PLAN_SCOPE_CHANGED');
    if(input.slots.some(slot=>slot.start<stop.startTime))throw refuse('PICKUP_PLAN_SLOT_BEFORE_STOP');
    const before=await current(tx,s);
    if((before?.revision??0)!==input.baseRevision)throw refuse('PICKUP_PLAN_CHANGED');
    const next=input.baseRevision+1;
    const saved=(await tx.execute<{revision:number}>(sql`INSERT INTO food_pickup_capacity_plans
      (tenant_id,stop_id,station_id,revision,command_id,stop_version,local_date,timezone,paused,slots,reviewed_by)
      VALUES (${s.tenant},${s.stop},${s.station},${next},${id}::uuid,${input.stopVersion},${input.date}::date,
        ${input.timezone},${input.paused},${JSON.stringify(input.slots)}::jsonb,${s.actor})
      ON CONFLICT DO NOTHING RETURNING revision`)).rows[0];
    if(!saved)throw refuse('PICKUP_PLAN_COMMAND_CONFLICT');
    return {created:true,value:saved};
  });
}
