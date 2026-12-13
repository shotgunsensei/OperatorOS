import type { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { databasePool, db } from '../../db.js';
import { KitchenAccessError, type KitchenScope, type PrepLane } from './food-register-kitchen-access.js';

type Action = 'ready'|'recall';
type RecoveryAction = 'send-offline-to-prep'|'mark-offline-fulfilled';
type Command = {action:Action|RecoveryAction;revision:number;commandId:string};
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

export async function changeKitchenTicket(s:KitchenScope,station:string,lane:PrepLane,drawer:string,order:string,input:Command) {
  return db.transaction(async tx=>{
    // A new command or replay must retain live authority. Assignment changes
    // use the same station lock; the second statement reads the current grant.
    const stationRow=await tx.execute(sql`SELECT 1 FROM food_register_stations
      WHERE tenant_id=${s.tenantId} AND id=${station} FOR UPDATE`);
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
    const ticket=(await tx.execute<Result & {
      recoveryState:'pending'|'sent'|'fulfilled'|null; recoveryActor:string|null; recoveryCommand:string|null;
    }>(sql`SELECT revision,ready_at AS "readyAt",offline_recovery_state AS "recoveryState",
      offline_recovery_actor_id AS "recoveryActor",offline_recovery_command_id AS "recoveryCommand"
      FROM food_register_kitchen_tickets WHERE ${ticketScope} FOR UPDATE`)).rows[0];
    if(!ticket)throw new KitchenAccessError('KITCHEN_LANE_NOT_FOUND');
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
  });
}
