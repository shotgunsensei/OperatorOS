import { createPublicKey, verify } from 'node:crypto';
import type { Pool } from 'pg';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { databasePool, db } from '../../db.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';
import {activateCountedOfflinePolicy,hasStationCountedOfflinePolicy} from './food-register-counted-offline-policy.js';
import { drawerHasOfflineHold } from './food-register-offline-hold.js';
import { latestAvailability } from './food-register-availability.js';
import { registerMenuDefinition } from '@operatoros/sdk/food-register-pricing';

type Scope={tenant:string;actor:string;drawer:string};
const uuid=z.string().uuid().refine(s=>s===s.toLowerCase());
const enrollment=z.object({grantId:uuid,expectedMenuId:uuid,
  devicePublicKey:z.string().regex(/^[A-Za-z0-9_-]{122}$/),
  signature:z.string().regex(/^[A-Za-z0-9_-]{86}$/),
}).strict();
type Enrollment=z.infer<typeof enrollment>;
type GrantRow={grantId:string;menuId:string;stationId:string;soldOutItemIds:string[];expiresAt:string|Date};
type Code='REGISTER_OFFLINE_UNAVAILABLE'|'REGISTER_OFFLINE_DEVICE_PROOF'|'REGISTER_OFFLINE_MENU_CHANGED'|
  'REGISTER_OFFLINE_BATCH_INVALID'|'REGISTER_OFFLINE_BATCH_CONFLICT'|'REGISTER_OFFLINE_TOTAL_MISMATCH'|
  'REGISTER_OFFLINE_GRANT_CONFLICT'|'REGISTER_DRAWER_ORDERS_PENDING'|'REGISTER_DRAWER_OFFLINE_PENDING'|'REGISTER_DRAWER_OFFLINE_ALREADY_USED';
export class RegisterOfflineError extends Error {
  constructor(readonly code:Code){super(code);}
}

export async function ensureFoodRegisterOffline(pool:Pick<Pool,'query'>=databasePool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS food_register_offline_grants (
      tenant_id varchar(36) NOT NULL,
      drawer_id varchar(36) NOT NULL,
      station_id varchar(36) NOT NULL,
      id uuid NOT NULL,
      actor_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      menu_id varchar(36) NOT NULL,
      device_public_key text NOT NULL,
      sold_out_item_ids jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
      expires_at timestamptz NOT NULL,
      reconciled_at timestamptz,
      PRIMARY KEY (tenant_id,drawer_id,id),
      CONSTRAINT food_register_offline_drawer_fkey FOREIGN KEY (tenant_id,drawer_id)
        REFERENCES food_register_drawers(tenant_id,id),
      CONSTRAINT food_register_offline_menu_fkey FOREIGN KEY (tenant_id,station_id,menu_id)
        REFERENCES food_register_menus(tenant_id,station_id,id),
      CONSTRAINT food_register_offline_grant_value_check CHECK (
        expires_at>created_at AND (reconciled_at IS NULL OR reconciled_at>=created_at)
        AND jsonb_typeof(sold_out_item_ids)='array' AND jsonb_array_length(sold_out_item_ids)<=60
        AND device_public_key ~ '^[A-Za-z0-9_-]{122}$'
      )
    );
    CREATE UNIQUE INDEX IF NOT EXISTS food_register_offline_drawer_hold_key
      ON food_register_offline_grants(tenant_id,drawer_id) WHERE reconciled_at IS NULL;
    CREATE INDEX IF NOT EXISTS food_register_offline_station_hold_idx
      ON food_register_offline_grants(tenant_id,station_id) WHERE reconciled_at IS NULL;
    CREATE INDEX IF NOT EXISTS food_register_offline_actor_idx ON food_register_offline_grants(actor_id);
  `);
}

export async function verifyFoodRegisterOffline(pool:Pick<Pool,'query'>=databasePool) {
  const result=await pool.query<{present:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES ('food_register_offline_grants_pkey','p',NULL),
        ('food_register_offline_drawer_fkey','f','a'),('food_register_offline_menu_fkey','f','a'),
        ('food_register_offline_grants_actor_id_fkey','f','n'),('food_register_offline_grant_value_check','c',NULL)
      ) required(name,kind,delete_action)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_register_offline_grants') AND c.conname=required.name
        AND c.contype::text=required.kind AND c.convalidated
        AND (required.delete_action IS NULL OR c.confdeltype::text=required.delete_action)
      WHERE c.oid IS NULL
    ) AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('food_register_offline_drawer_hold_key')
      AND indrelid=to_regclass('food_register_offline_grants') AND indisunique AND indisvalid
      AND pg_get_expr(indpred,indrelid)='(reconciled_at IS NULL)') AS present
  `);
  if(!result.rows[0]?.present)throw new Error('Database release verification failed: incomplete offline register drawer scope');
}

export const offlineEnrollmentMessage=(s:Scope,input:Omit<Enrollment,'signature'>)=>Buffer.from(JSON.stringify([
  'operatoros-food-register-offline-enroll-v1',s.tenant,s.actor,s.drawer,input.grantId,input.expectedMenuId,input.devicePublicKey,
]),'utf8');

function isValidDeviceProof(s:Scope,command:Enrollment) {
  try {
    const spki=Buffer.from(command.devicePublicKey,'base64url'),signature=Buffer.from(command.signature,'base64url');
    const key=createPublicKey({key:spki,format:'der',type:'spki'});
    return key.asymmetricKeyType==='ec'&&key.asymmetricKeyDetails?.namedCurve==='prime256v1'&&
      key.export({type:'spki',format:'der'}).equals(spki)&&signature.toString('base64url')===command.signature&&
      spki.toString('base64url')===command.devicePublicKey&&signature.length===64&&
      verify('sha256',offlineEnrollmentMessage(s,command),{key,dsaEncoding:'ieee-p1363'},signature);
  } catch {return false;}
}

export function disposablePilotDatabase(tenant:string) {
  try {
    if(process.env.PARITY_DATABASE_IS_DISPOSABLE!=='1'||process.env.OPERATOROS_FOOD_REGISTER_OFFLINE_PILOT_TENANT_ID!==tenant)
      return null;
    // Validate pg's bound pool URL, not a potentially changed DATABASE_URL.
    const url=new URL(databasePool.options.connectionString??'');
    const name=decodeURIComponent(url.pathname.slice(1));
    if(!['postgres:','postgresql:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||
      url.search||url.hash||!/^[a-zA-Z0-9_-]+$/.test(name)||!/(^|[-_])(test|disposable)([-_]|$)/i.test(name))return null;
    return name;
  } catch {return null;}
}

const countedPolicyPilot=(tenant:string)=>{
  return process.env.OPERATOROS_FOOD_COUNTED_POLICY_PROOF==='1'?disposablePilotDatabase(tenant):null;
};
// Internal prototype only: no HTTP activation and neither flag nor schema is installed by the release.
export async function activateCountedOfflinePolicyProof(
  scope:{tenant:string;actor:string;station:string},input:{id:string;menu:string;item:string;revision:number}
){
  const database=countedPolicyPilot(scope.tenant);
  const shape=z.object({id:uuid,menu:uuid,item:z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/),revision:z.number().int().min(1).max(2147483646)}).strict();
  if(!database||!shape.safeParse(input).success)return 'unavailable';
  return activateCountedOfflinePolicy(scope,input,database);
}

// Read-only capability for the authenticated on-shift cashier. Never use
// this snapshot as permission to take cash; enrollment checks again under lock.
export async function readOfflineDrawerSetup(s:Scope) {
  const expected=disposablePilotDatabase(s.tenant);
  if(!expected)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const access=await resolveTenantModuleAccess(s.actor,s.tenant,'food-truck-ops');
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))
    throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const result=await db.execute<{station:string;menu:string|null;pending:boolean;used:boolean;unfinished:boolean}>(sql`
    SELECT d.station_id AS station, active.id AS menu,
      EXISTS (SELECT 1 FROM food_register_offline_grants g
        WHERE g.tenant_id=d.tenant_id AND g.drawer_id=d.id AND g.reconciled_at IS NULL) AS pending,
      EXISTS (SELECT 1 FROM food_register_offline_grants g
        WHERE g.tenant_id=d.tenant_id AND g.drawer_id=d.id AND g.reconciled_at IS NOT NULL) AS used,
      EXISTS (SELECT 1 FROM food_register_orders o WHERE o.tenant_id=d.tenant_id AND o.drawer_id=d.id
        AND o.remaining_cents>0 AND o.voided_at IS NULL) AS unfinished
    FROM food_register_drawers d
    JOIN food_register_stations station ON station.tenant_id=d.tenant_id AND station.id=d.station_id
      AND station.cashier_id=d.cashier_id
    JOIN tenant_users member ON member.tenant_id=d.tenant_id AND member.user_id=d.cashier_id
      AND member.role IN ('owner','admin','member')
    JOIN users actor ON actor.id=d.cashier_id AND actor.status='active'
    LEFT JOIN LATERAL (
      SELECT m.id FROM food_register_menus m WHERE m.tenant_id=d.tenant_id AND m.station_id=d.station_id
        AND m.effective_at<=statement_timestamp() ORDER BY m.effective_at DESC LIMIT 1
    ) active ON true
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.closed_at IS NULL
      AND current_database()=${expected} AND (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet)`);
  const drawer=result.rows[0];
  if(!drawer)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  // Report an existing hold even if today's menu has changed or expired.
  if(drawer.pending)throw new RegisterOfflineError('REGISTER_DRAWER_OFFLINE_PENDING');
  if(drawer.used)throw new RegisterOfflineError('REGISTER_DRAWER_OFFLINE_ALREADY_USED');
  if(drawer.unfinished)throw new RegisterOfflineError('REGISTER_DRAWER_ORDERS_PENDING');
  if(!drawer.menu)throw new RegisterOfflineError('REGISTER_OFFLINE_MENU_CHANGED');
  return {...s,station:drawer.station,menu:drawer.menu};
}

const serialize=(row:GrantRow,definition:unknown)=>({...row,definition:registerMenuDefinition.parse(definition),
  expiresAt:new Date(row.expiresAt).toISOString()});

// Internal synthetic service only. Do not mount an HTTP route until there is a
// tested signed cash reconciliation path and a controlled durable browser shell.
export async function enrollOfflineDrawer(s:Scope,input:unknown) {
  const expectedDatabase=disposablePilotDatabase(s.tenant);
  if(!expectedDatabase)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  const parsed=enrollment.safeParse(input);
  if(!parsed.success||!isValidDeviceProof(s,parsed.data))throw new RegisterOfflineError('REGISTER_OFFLINE_DEVICE_PROOF');
  const command=parsed.data;
  const access=await resolveTenantModuleAccess(s.actor,s.tenant,'food-truck-ops');
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))
    throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
  return db.transaction(async tx=>{
    const actual=await tx.execute<{allowed:boolean}>(sql`SELECT current_database()=${expectedDatabase} AND
      (inet_server_addr()<<='127.0.0.0/8'::inet OR inet_server_addr()='::1'::inet) AS allowed`);
    if(!actual.rows[0]?.allowed)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
    const drawer=(await tx.execute<{stationId:string}>(sql`
      SELECT d.station_id AS "stationId" FROM food_register_drawers d JOIN tenant_users m
      ON m.tenant_id=d.tenant_id AND m.user_id=d.cashier_id JOIN users u ON u.id=m.user_id AND u.status='active'
      WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.cashier_id=${s.actor} AND d.closed_at IS NULL
        AND d.station_id IS NOT NULL AND m.role IN ('owner','admin','member') FOR UPDATE OF d FOR SHARE OF m,u`)).rows[0];
    if(!drawer)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
    const station=await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${s.tenant}
      AND id=${drawer.stationId} AND cashier_id=${s.actor} FOR NO KEY UPDATE`);
    if(!station.rows.length)throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
    const prior=(await tx.execute<GrantRow & {definition:unknown;matches:boolean;reconciledAt:Date|null}>(sql`
      SELECT g.id AS "grantId",g.menu_id AS "menuId",g.station_id AS "stationId",m.definition,
        g.sold_out_item_ids AS "soldOutItemIds",g.expires_at AS "expiresAt",g.reconciled_at AS "reconciledAt",
        (g.menu_id=${command.expectedMenuId} AND g.device_public_key=${command.devicePublicKey} AND g.actor_id=${s.actor}) AS matches
      FROM food_register_offline_grants g JOIN food_register_menus m
      ON m.tenant_id=g.tenant_id AND m.station_id=g.station_id AND m.id=g.menu_id
      WHERE g.tenant_id=${s.tenant} AND g.drawer_id=${s.drawer} AND g.id=${command.grantId}::uuid`)).rows[0];
    if(prior){
      const {matches,reconciledAt,definition,...row}=prior;
      if(!matches||reconciledAt)throw new RegisterOfflineError('REGISTER_OFFLINE_GRANT_CONFLICT');
      return serialize(row,definition);
    }
    if(await drawerHasOfflineHold(tx,s.tenant,s.drawer))throw new RegisterOfflineError('REGISTER_DRAWER_OFFLINE_PENDING');
    // Enrollment and reconciliation both lock the drawer. A reconciled session
    // releases the online hold, not the drawer's one offline admission.
    const completed=await tx.execute(sql`SELECT 1 FROM food_register_offline_grants
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND reconciled_at IS NOT NULL LIMIT 1`);
    if(completed.rows.length)throw new RegisterOfflineError('REGISTER_DRAWER_OFFLINE_ALREADY_USED');
    if(countedPolicyPilot(s.tenant)&&await hasStationCountedOfflinePolicy(tx,s.tenant,drawer.stationId))
      throw new RegisterOfflineError('REGISTER_OFFLINE_UNAVAILABLE');
    const pending=await tx.execute(sql`SELECT 1 FROM food_register_orders
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND remaining_cents>0 AND voided_at IS NULL LIMIT 1`);
    if(pending.rows.length)throw new RegisterOfflineError('REGISTER_DRAWER_ORDERS_PENDING');

    const active=(await tx.execute<{id:string;definition:unknown;soldOutItemIds:string[]}>(sql`
      WITH active AS (SELECT * FROM food_register_menus WHERE tenant_id=${s.tenant} AND station_id=${drawer.stationId}
        AND effective_at<=statement_timestamp() ORDER BY effective_at DESC LIMIT 1)
      SELECT m.id,m.definition,COALESCE((SELECT json_agg(item->>'id' ORDER BY item->>'id')
        FROM jsonb_array_elements(m.definition->'items') AS item
        CROSS JOIN LATERAL (${latestAvailability(sql`m.tenant_id`,sql`m.station_id`,sql`item->>'id'`)}) state
        WHERE state.sold_out),'[]'::json) AS "soldOutItemIds" FROM active m`)).rows[0];
    if(active?.id!==command.expectedMenuId)throw new RegisterOfflineError('REGISTER_OFFLINE_MENU_CHANGED');
    const now=sql`statement_timestamp()`;
    const row=(await tx.execute<GrantRow>(sql`INSERT INTO food_register_offline_grants
      (tenant_id,drawer_id,station_id,id,actor_id,menu_id,device_public_key,sold_out_item_ids,created_at,expires_at)
      VALUES (${s.tenant},${s.drawer},${drawer.stationId},${command.grantId}::uuid,${s.actor},${active.id},
        ${command.devicePublicKey},${JSON.stringify(active.soldOutItemIds)}::jsonb,${now},${now}+interval '45 minutes')
      RETURNING id AS "grantId",menu_id AS "menuId",station_id AS "stationId",
        sold_out_item_ids AS "soldOutItemIds",expires_at AS "expiresAt"`)).rows[0];
    return serialize(row,active.definition);
  });
}
