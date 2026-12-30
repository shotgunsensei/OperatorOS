import type { Pool } from 'pg';
import {z} from 'zod';
import { sql } from 'drizzle-orm';
import { databasePool, db } from '../../db.js';
import { KitchenAccessError, type KitchenScope, type PrepLane } from './food-register-kitchen-access.js';

type Action = 'ready'|'recall';
type RecoveryAction = 'send-offline-to-prep'|'mark-offline-fulfilled';
type Command = {action:Action|RecoveryAction;revision:number;commandId:string;expectedActorId?:string};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ticket=Result & {recoveryState:'pending'|'sent'|'fulfilled'|null;recoveryActor:string|null;recoveryCommand:string|null};
type Result = {revision:number;readyAt:string|Date|null};
const serialize=(row:Result)=>({revision:row.revision,readyAt:row.readyAt?new Date(row.readyAt).toISOString():null});

export async function ensureFoodRegisterKitchenActions(pool:Pick<Pool,'query'> = databasePool) {
  await pool.query(`
    ALTER TABLE food_register_kitchen_tickets ADD COLUMN IF NOT EXISTS ready_at timestamptz,
      ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;
    DO $kitchen_actions$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='food_register_kitchen_tickets'::regclass
        AND conname='kitchen_ticket_revision_check') THEN
        ALTER TABLE food_register_kitchen_tickets ADD CONSTRAINT kitchen_ticket_revision_check
          CHECK (revision>=0 AND (ready_at IS NULL OR revision>0));
      END IF;
    END $kitchen_actions$;
    CREATE TABLE IF NOT EXISTS food_register_kitchen_actions (
      tenant_id varchar(36) NOT NULL,
      drawer_id varchar(36) NOT NULL,
      order_id varchar(36) NOT NULL,
      lane varchar(4) NOT NULL,
      command_id uuid NOT NULL,
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      action text NOT NULL,
      revision integer NOT NULL,
      ready_at timestamptz,
      acted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      PRIMARY KEY (tenant_id,drawer_id,order_id,lane,command_id),
      CONSTRAINT kitchen_action_revision_key UNIQUE (tenant_id,drawer_id,order_id,lane,revision),
      CONSTRAINT kitchen_action_ticket_fkey FOREIGN KEY (tenant_id,drawer_id,order_id,lane)
        REFERENCES food_register_kitchen_tickets(tenant_id,drawer_id,order_id,lane),
      CONSTRAINT kitchen_action_transition_check CHECK (revision>0 AND
        ((action='ready' AND ready_at IS NOT NULL) OR (action='recall' AND ready_at IS NULL)))
    );
    CREATE INDEX IF NOT EXISTS kitchen_actions_actor_idx ON food_register_kitchen_actions(actor_id);
    CREATE INDEX IF NOT EXISTS kitchen_ticket_queue_state_idx ON food_register_kitchen_tickets
      (tenant_id,station_id,lane,(ready_at IS NOT NULL),queued_at,drawer_id,order_id);
  `);
}

export async function verifyFoodRegisterKitchenActions(pool:Pick<Pool,'query'> = databasePool) {
  const result=await pool.query<{present:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_register_kitchen_tickets','kitchen_ticket_revision_check','c',NULL),
        ('food_register_kitchen_actions','food_register_kitchen_actions_pkey','p',NULL),
        ('food_register_kitchen_actions','kitchen_action_revision_key','u',NULL),
        ('food_register_kitchen_actions','kitchen_action_transition_check','c',NULL),
        ('food_register_kitchen_actions','kitchen_action_ticket_fkey','f','a'),
        ('food_register_kitchen_actions','food_register_kitchen_actions_actor_id_fkey','f','n')
      ) AS expected(tab,name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass(expected.tab) AND c.conname=expected.name
        AND c.contype::text=expected.kind AND c.convalidated
        AND (expected.delete_action IS NULL OR expected.delete_action=c.confdeltype::text)
      WHERE c.oid IS NULL
    ) AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('kitchen_ticket_queue_state_idx')
      AND indrelid=to_regclass('food_register_kitchen_tickets') AND indisvalid) AS present
  `);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete kitchen action scope');
}

async function scopedTicket(tx:Tx,s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,write:boolean) {
  // Both the read-only receipt and write require current station/assignment
  // authority. Assignment changes lock the same station row.
  const stationRow=await tx.execute(sql`SELECT 1 FROM food_register_stations
    WHERE tenant_id=${s.tenantId} AND id=${station} ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`);
  if(!stationRow.rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const allowed=await tx.execute(sql`
    SELECT m.id FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE m.tenant_id=${s.tenantId} AND m.user_id=${s.actorId} AND m.role IN ('owner','admin','member')
      AND (${s.manager} OR EXISTS (
        SELECT 1 FROM food_register_kitchen_staff a WHERE a.tenant_id=m.tenant_id AND a.station_id=${station}
          AND a.lane=${lane} AND a.member_id=m.id
      )) FOR SHARE OF m,u`);
  if(!allowed.rows.length)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  const ticketScope=sql`tenant_id=${s.tenantId} AND station_id=${station} AND drawer_id=${drawer}
    AND order_id=${order} AND lane=${lane}`;
  const ticket=(await tx.execute<Ticket>(sql`SELECT revision,ready_at AS "readyAt",offline_recovery_state AS "recoveryState",
    offline_recovery_actor_id AS "recoveryActor",offline_recovery_command_id AS "recoveryCommand"
    FROM food_register_kitchen_tickets WHERE ${ticketScope} ${write?sql`FOR UPDATE`:sql`FOR SHARE`}`)).rows[0];
  if(!ticket)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
  return {ticket,ticketScope};
}
const actorMatches=(s:KitchenScope,input:Command)=>{
  if(input.expectedActorId!==undefined&&input.expectedActorId!==s.actorId)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
};
const changed=()=>new KitchenAccessError('KITCHEN_TICKET_CHANGED');
const conflict=()=>new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');

/** Read only the exact actor's original durable action. Never infer a prior
 * command from the current ticket state or issue a second kitchen action. */
export async function readKitchenActionReceipt(s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,input:Command){
  return db.transaction(async tx=>{
    actorMatches(s,input);
    const {ticket}=await scopedTicket(tx,s,station,lane,drawer,order,false);
    const details={actorId:s.actorId,stationId:station,lane,drawerId:drawer,orderId:order,action:input.action,commandId:input.commandId};
    const recorded=(result:Result)=>({...details,state:'recorded' as const,...serialize(result)});
    const notRecorded=()=>({...details,state:'not_recorded' as const,revision:input.revision});
    if(input.action==='send-offline-to-prep'||input.action==='mark-offline-fulfilled'){
      const state=input.action==='send-offline-to-prep'?'sent':'fulfilled';
      if(ticket.recoveryCommand===input.commandId){
        if(ticket.recoveryActor!==s.actorId||ticket.recoveryState!==state||input.revision!==0)throw conflict();
        return recorded({revision:1,readyAt:null});
      }
      if(ticket.recoveryState!=='pending'||ticket.revision!==0||input.revision!==0)throw changed();
      return notRecorded();
    }
    if(ticket.recoveryCommand===input.commandId)throw conflict();
    const prior=(await tx.execute<Result & {actorId:string|null;action:Action}>(sql`
      SELECT revision,ready_at AS "readyAt",actor_id AS "actorId",action FROM food_register_kitchen_actions
      WHERE tenant_id=${s.tenantId} AND drawer_id=${drawer} AND order_id=${order} AND lane=${lane}
        AND command_id=${input.commandId}::uuid`)).rows[0];
    if(prior){
      if(prior.actorId!==s.actorId||prior.action!==input.action||prior.revision!==input.revision+1)throw conflict();
      return recorded(prior);
    }
    if(ticket.recoveryState==='pending'||ticket.recoveryState==='fulfilled'||ticket.revision!==input.revision||
      (input.action==='ready')===(ticket.readyAt!==null))throw changed();
    return notRecorded();
  });
}

async function changeKitchenTicketInTx(tx:Tx,s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,input:Command) {
    actorMatches(s,input);
    const {ticket,ticketScope}=await scopedTicket(tx,s,station,lane,drawer,order,true);
    if(input.action==='send-offline-to-prep'||input.action==='mark-offline-fulfilled'){
      const state=input.action==='send-offline-to-prep'?'sent':'fulfilled';
      const response={revision:1,readyAt:null};
      if(ticket.recoveryCommand===input.commandId){
        if(ticket.recoveryActor!==s.actorId||ticket.recoveryState!==state||input.revision!==0)
          throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
        // Replay the original disposition after later ready/recall transitions.
        return response;
      }
      if(ticket.recoveryState!=='pending'||ticket.revision!==0||input.revision!==0)
        throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
      const recovered=await tx.execute(sql`
        UPDATE food_register_kitchen_tickets
        SET offline_recovery_state=${state},offline_recovery_actor_id=${s.actorId},
          offline_recovery_command_id=${input.commandId}::uuid,offline_recovery_at=statement_timestamp(),
          revision=1,queued_at=CASE WHEN ${state}='sent' THEN statement_timestamp() ELSE queued_at END
        WHERE ${ticketScope} AND offline_recovery_state='pending' AND revision=0
        RETURNING 1`);
      if(!recovered.rows.length)throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
      return response;
    }
    if(ticket.recoveryCommand===input.commandId)throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
    if(ticket.recoveryState==='pending'||ticket.recoveryState==='fulfilled')
      throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
    const actionScope=sql`tenant_id=${s.tenantId} AND drawer_id=${drawer} AND order_id=${order} AND lane=${lane}`;
    const prior=(await tx.execute<Result & {actorId:string|null;action:Action}>(sql`
      SELECT revision,ready_at AS "readyAt",actor_id AS "actorId",action FROM food_register_kitchen_actions
      WHERE ${actionScope} AND command_id=${input.commandId}::uuid`)).rows[0];
    if(prior){
      if(prior.actorId!==s.actorId || prior.action!==input.action || prior.revision!==input.revision+1)
        throw new KitchenAccessError('KITCHEN_COMMAND_CONFLICT');
      return serialize(prior);
    }
    if(ticket.revision!==input.revision || (input.action==='ready')===(ticket.readyAt!==null))
      throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
    // Only a NEW recall is fenced, not a replay of an already recorded action.
    // This shares the station write lock with collection, so the winner decides
    // whether the ticket leaves prep or goes back to the lane. A dismissed code
    // is not evidence that food was handed over.
    if(input.action==='recall'){
      const schema=(await tx.execute<{present:boolean}>(sql`SELECT to_regclass('food_register_pickup_display') IS NOT NULL AS present`)).rows[0];
      if(schema?.present){
        const collected=await tx.execute(sql`SELECT 1 FROM food_register_pickup_display e
          JOIN food_register_cash_postings p ON p.tenant_id=e.tenant_id AND p.drawer_id=e.drawer_id AND p.receipt_id=e.receipt_id
          WHERE e.tenant_id=${s.tenantId} AND e.station_id=${station} AND e.drawer_id=${drawer} AND p.order_id=${order}
            AND e.terminal_action='collected' LIMIT 1`);
        if(collected.rows.length)throw new KitchenAccessError('KITCHEN_TICKET_CHANGED');
      }
    }
    const result=(await tx.execute<Result>(sql`
      WITH updated AS (
        UPDATE food_register_kitchen_tickets SET revision=revision+1,
          ready_at=CASE WHEN ${input.action}='ready' THEN statement_timestamp() ELSE NULL END
        WHERE ${ticketScope}
        RETURNING tenant_id,drawer_id,order_id,lane,revision,ready_at
      )
      INSERT INTO food_register_kitchen_actions (tenant_id,drawer_id,order_id,lane,command_id,actor_id,action,revision,ready_at)
      SELECT tenant_id,drawer_id,order_id,lane,${input.commandId}::uuid,${s.actorId},${input.action},revision,ready_at
      FROM updated RETURNING revision,ready_at AS "readyAt"`)).rows[0];
    if(!result)throw new Error('Kitchen action did not commit');
    return serialize(result);
}
export async function changeKitchenTicket(s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,input:Command){
  return db.transaction(tx=>changeKitchenTicketInTx(tx,s,station,lane,drawer,order,input));
}
const batchKind='private_food_kitchen_ready_batch_v1',id=z.string().uuid();
const batchEntry=z.object({drawerId:id,orderId:id,commandId:id,revision:z.number().int().min(0).max(2147483646),physicallyChecked:z.literal(true)}).strict();
export const kitchenReadyBatchInput=z.object({expectedActorId:id,action:z.literal('recall').optional(),entries:z.array(batchEntry).min(2).max(12)}).strict().refine(v=>
  new Set(v.entries.map(e=>e.drawerId+':'+e.orderId)).size===v.entries.length&&new Set(v.entries.map(e=>e.commandId)).size===v.entries.length);
const batchRecord=z.object({stationId:id,lane:z.enum(['hot','cold']),actorId:id,action:z.literal('recall').optional(),entries:z.array(batchEntry).min(2).max(12),
  results:z.array(z.object({drawerId:id,orderId:id,commandId:id,revision:z.number().int().min(1),readyAt:z.string().datetime().nullable()}).strict()).min(2).max(12)}).strict();
type BatchRow={id:string;actorId:string;status:string;version:number;data:unknown};
function parseReadyBatch(row:BatchRow){
  const v=batchRecord.safeParse(row.data);
  if(!v.success||row.actorId!==v.data.actorId||row.status!=='recorded'||row.version!==1||v.data.results.length!==v.data.entries.length||
    v.data.entries.some(e=>!v.data.results.some(r=>r.drawerId===e.drawerId&&r.orderId===e.orderId&&r.commandId===e.commandId&&r.revision===e.revision+1&&((r.readyAt===null)===(v.data.action==='recall')))))throw conflict();
  return {id:row.id,...v.data};
}
/** Assigned prep worker confirms individually checked native active tickets.
 * Recall is an explicit alternative using the same native single-ticket collection fence. No offline disposition, expo assembly or collection is inferred. */
export async function changeKitchenReadyBatch(s:KitchenScope,station:string,lane:PrepLane,commandId:string,input:z.infer<typeof kitchenReadyBatchInput>){
  return db.transaction(async tx=>{
    if(s.actorId!==input.expectedActorId||input.entries.some(e=>e.commandId===commandId))throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
    const action=input.action??'ready';
    const entries=[...input.entries].sort((a,b)=>a.drawerId.localeCompare(b.drawerId)||a.orderId.localeCompare(b.orderId));
    const scoped=[];
    // Existing station/assignment and ticket locks; acquire all before changes.
    for(const e of entries)scoped.push(await scopedTicket(tx,s,station,lane,e.drawerId,e.orderId,true));
    const prior=(await tx.execute<BatchRow>(sql`SELECT id,created_by_user_id AS "actorId",status,version,data FROM module_workflow_items
      WHERE tenant_id=${s.tenantId} AND module_slug='food-truck-ops' AND item_type=${batchKind} AND deleted_at IS NULL AND id=${commandId}`)).rows[0];
    if(prior){const r=parseReadyBatch(prior);if(r.actorId!==s.actorId||r.stationId!==station||r.lane!==lane||(r.action??'ready')!==action||JSON.stringify(r.entries)!==JSON.stringify(entries))throw conflict();return {created:false,value:r};}
    if(scoped.some((r,i)=>r.ticket.recoveryState!==null||(r.ticket.readyAt!==null)!==(action==='recall')||r.ticket.revision!==entries[i].revision))throw changed();
    const results=[];
    for(const e of entries){
      const saved=await changeKitchenTicketInTx(tx,s,station,lane,e.drawerId,e.orderId,{action,revision:e.revision,commandId:e.commandId,expectedActorId:s.actorId});
      if((saved.readyAt===null)!==(action==='recall')||saved.revision!==e.revision+1)throw changed();
      results.push({drawerId:e.drawerId,orderId:e.orderId,commandId:e.commandId,...saved});
    }
    const data={stationId:station,lane,actorId:s.actorId,...(input.action?{action:input.action}:{}),entries,results};
    const row=(await tx.execute<BatchRow>(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
      VALUES(${commandId},${s.tenantId},${s.actorId},'food-truck-ops',${batchKind},'Private kitchen ready batch','recorded',${JSON.stringify(data)}::jsonb,1)
      ON CONFLICT DO NOTHING RETURNING id,created_by_user_id AS "actorId",status,version,data`)).rows[0];
    if(!row)throw conflict();return {created:true,value:parseReadyBatch(row)};
  });
}
