import type {Pool} from 'pg';
import {sql} from 'drizzle-orm';
import {z} from 'zod';
import {databasePool,db} from '../../db.js';

type Scope={tenant:string;station:string;drawer:string;actor:string;manager:boolean};
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
export const safeDropInput=z.object({sourceRef:z.string().regex(/^[A-Z0-9][A-Z0-9-]{5,39}$/),
  amountCents:z.number().int().min(1).max(999999999),movedAt:z.string().datetime({precision:3}),independentlyReceived:z.literal(true),expectedActorId:z.string().min(1).max(36).optional()}).strict();
type Input=z.infer<typeof safeDropInput>;
export class SafeDropError extends Error{
  constructor(readonly code:'DROP_NOT_FOUND'|'DROP_INDEPENDENT_REQUIRED'|'DROP_BASIS_CHANGED'|'DROP_CONFLICT'){super(code);}
}
const missing=()=>new SafeDropError('DROP_NOT_FOUND');
const iso=(d:string|Date)=>new Date(d).toISOString();

export async function ensureFoodSafeDropReceipts(pool:Pick<Pool,'query'>=databasePool){
  await pool.query(`CREATE TABLE IF NOT EXISTS food_safe_drop_receipts (
    tenant_id varchar(36) NOT NULL, drawer_id varchar(36) NOT NULL, movement_id uuid NOT NULL, command_id uuid NOT NULL,
    source_ref varchar(40) NOT NULL, amount_cents integer NOT NULL, moved_at timestamptz NOT NULL, sealed_at timestamptz NOT NULL,
    accepted_by varchar(36), accepted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    CONSTRAINT food_safe_drop_receipts_pkey PRIMARY KEY(tenant_id,drawer_id,movement_id),
    CONSTRAINT food_safe_drop_receipts_command_unique UNIQUE(tenant_id,command_id),
    CONSTRAINT food_safe_drop_receipts_movement_fkey FOREIGN KEY(tenant_id,drawer_id,movement_id)
      REFERENCES food_register_movements(tenant_id,drawer_id,operation_id) ON DELETE CASCADE,
    CONSTRAINT food_safe_drop_receipts_accepted_by_fkey FOREIGN KEY(accepted_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT food_safe_drop_receipts_basis_ck CHECK(source_ref ~ '^[A-Z0-9][A-Z0-9-]{5,39}$' AND amount_cents BETWEEN 1 AND 999999999 AND moved_at<=sealed_at AND sealed_at<=accepted_at)
  )`);
}
export async function verifyFoodSafeDropReceipts(pool:Pick<Pool,'query'>=databasePool){
  const result=await pool.query<{valid:boolean}>(`SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('food_safe_drop_receipts_pkey','p',NULL,NULL),
        ('food_safe_drop_receipts_command_unique','u',NULL,NULL),
        ('food_safe_drop_receipts_movement_fkey','f','c','food_register_movements'),
        ('food_safe_drop_receipts_accepted_by_fkey','f','n','users'),
        ('food_safe_drop_receipts_basis_ck','c',NULL,NULL)
      ) AS required(name,kind,delete_action,target)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('food_safe_drop_receipts')
        AND c.conname=required.name AND c.contype::text=required.kind AND c.convalidated
        AND (required.delete_action IS NULL OR c.confdeltype::text=required.delete_action)
        AND (required.target IS NULL OR c.confrelid=to_regclass(required.target))
      WHERE c.oid IS NULL
    ) AS valid`);
  if(!result.rows[0]?.valid)throw new Error('Safe-drop receipt schema incomplete');
}
async function authorize(tx:Tx,s:Scope){
  const row=(await tx.execute<{role:string;cashier:string|null;sealedAt:Date|string}>(sql`SELECT m.role,c.cashier_id AS cashier,c.closed_at AS "sealedAt"
    FROM food_register_drawers d JOIN food_register_closes c ON c.tenant_id=d.tenant_id AND c.drawer_id=d.id
    JOIN tenant_users m ON m.tenant_id=d.tenant_id AND m.user_id=${s.actor}
    JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
    WHERE d.tenant_id=${s.tenant} AND d.id=${s.drawer} AND d.station_id=${s.station} AND c.closed_at=d.closed_at
      AND m.role IN ('owner','admin','member') AND (${s.manager} OR c.cashier_id=${s.actor}) FOR SHARE OF d,c,m,u`)).rows[0];
  if(!row)throw missing();
  if(s.manager&&row.role==='member'){
    const access=await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
      WHERE a.tenant_id=${s.tenant} AND a.user_id=${s.actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL
        AND a.access_level IN ('manager','module_admin') FOR SHARE OF a`);
    if(!access.rows.length)throw missing();
  }
  return row;
}
/** Sealed drawer and all of its safe-drop acknowledgments from one snapshot.
 * This reports internal custody only, never bank deposits or drawer balance.
 */
export async function summarizeFoodSafeDropHandoffs(s:Scope){
  return db.transaction(async tx=>{
    if(!s.manager)throw missing();
    const {sealedAt,cashier}=await authorize(tx,s);
    if(!cashier)throw new SafeDropError('DROP_BASIS_CHANGED');
    const entries=(await tx.execute<{amountCents:number;validMove:boolean;hasReceipt:boolean;validReceipt:boolean}>(sql`
      SELECT m.amount_cents AS "amountCents",
        (m.kind='drop' AND m.moved_at<=c.closed_at AND m.actor_id IS NOT NULL) AS "validMove",
        (r.movement_id IS NOT NULL) AS "hasReceipt",
        COALESCE(r.amount_cents=m.amount_cents AND r.moved_at=m.moved_at AND r.sealed_at=c.closed_at
          AND r.accepted_at>=c.closed_at AND r.accepted_by<>m.actor_id AND r.accepted_by<>c.cashier_id,false) AS "validReceipt"
      FROM food_register_movements m
      JOIN food_register_closes c ON c.tenant_id=m.tenant_id AND c.drawer_id=m.drawer_id
      LEFT JOIN food_safe_drop_receipts r ON r.tenant_id=m.tenant_id AND r.drawer_id=m.drawer_id AND r.movement_id=m.operation_id
      WHERE m.tenant_id=${s.tenant} AND m.drawer_id=${s.drawer} AND (m.kind='drop' OR r.movement_id IS NOT NULL)
      LIMIT 10001`)).rows;
    if(entries.length>10000||entries.some(e=>!e.validMove||(e.hasReceipt&&!e.validReceipt)
      ||!Number.isSafeInteger(e.amountCents)||e.amountCents<1||e.amountCents>999999999))
      throw new SafeDropError('DROP_BASIS_CHANGED');
    let recordedCents=0,receivedCents=0,receivedDrops=0;
    for(const entry of entries){
      recordedCents+=entry.amountCents;
      if(entry.hasReceipt){receivedDrops++;receivedCents+=entry.amountCents;}
    }
    return {drawerId:s.drawer,sealedAt:iso(sealedAt),recordedDrops:entries.length,receivedDrops,waitingDrops:entries.length-receivedDrops,
      recordedCents,receivedCents,waitingCents:recordedCents-receivedCents};
  },{isolationLevel:'repeatable read'});
}
type Item={id:string;amountCents:number;movedAt:Date|string;actor:string|null;sealedAt:Date|string;sourceRef:string|null;acceptedAt:Date|string|null};
export async function listFoodSafeDrops(s:Scope,after?:string,movement?:string){
  return db.transaction(async tx=>{
    const {cashier}=await authorize(tx,s);
    const rows=(await tx.execute<Item>(sql`SELECT m.operation_id AS id,m.amount_cents AS "amountCents",m.moved_at AS "movedAt",
      m.actor_id AS actor,c.closed_at AS "sealedAt",r.source_ref AS "sourceRef",r.accepted_at AS "acceptedAt"
      FROM food_register_movements m JOIN food_register_closes c ON c.tenant_id=m.tenant_id AND c.drawer_id=m.drawer_id
      LEFT JOIN food_safe_drop_receipts r ON r.tenant_id=m.tenant_id AND r.drawer_id=m.drawer_id AND r.movement_id=m.operation_id
      WHERE m.tenant_id=${s.tenant} AND m.drawer_id=${s.drawer} AND m.kind='drop' AND m.moved_at<=c.closed_at
      AND (${after??null}::uuid IS NULL OR m.operation_id>${after??null}::uuid)
      AND (${movement??null}::uuid IS NULL OR m.operation_id=${movement??null}::uuid) ORDER BY m.operation_id LIMIT 26`)).rows;
    if(movement&&rows.length!==1)throw missing();
    const drops=rows.slice(0,25).map(({actor,sealedAt:_,sourceRef,acceptedAt,...drop})=>({...drop,movedAt:iso(drop.movedAt),
      evidence:acceptedAt?{sourceRef,acceptedAt:iso(acceptedAt)}:null,
      canAccept:s.manager&&actor!==null&&cashier!==null&&s.actor!==actor&&s.actor!==cashier&&!acceptedAt}));
    return {drops,nextCursor:rows.length>25?drops.at(-1)?.id??null:null};
  });
}
type Saved={commandId:string;sourceRef:string;amountCents:number;movedAt:Date|string;acceptedAt:Date|string;acceptedBy:string|null};
/** Read only the original independent manager command; a shared reference string is not proof of authorship. */
export async function readFoodSafeDropCommand(s:Scope,movement:string,command:string){
  return db.transaction(async tx=>{
    if(!s.manager)throw missing();
    const {cashier}=await authorize(tx,s);
    const original=(await tx.execute<{amount:number;actor:string|null;movedAt:Date|string;sealedAt:Date|string}>(sql`
      SELECT m.amount_cents AS amount,m.actor_id AS actor,m.moved_at AS "movedAt",c.closed_at AS "sealedAt"
      FROM food_register_movements m JOIN food_register_closes c ON c.tenant_id=m.tenant_id AND c.drawer_id=m.drawer_id
      WHERE m.tenant_id=${s.tenant} AND m.drawer_id=${s.drawer} AND m.operation_id=${movement}::uuid
      AND m.kind='drop' AND m.moved_at<=c.closed_at FOR SHARE OF m`)).rows[0];
    if(!original)throw missing();
    if(!cashier||!original.actor||s.actor===cashier||s.actor===original.actor)throw new SafeDropError('DROP_INDEPENDENT_REQUIRED');
    const prior=(await tx.execute<Saved&{sealedAt:Date|string}>(sql`SELECT command_id AS "commandId",source_ref AS "sourceRef",amount_cents AS "amountCents",
      moved_at AS "movedAt",sealed_at AS "sealedAt",accepted_at AS "acceptedAt",accepted_by AS "acceptedBy" FROM food_safe_drop_receipts
      WHERE tenant_id=${s.tenant} AND drawer_id=${s.drawer} AND movement_id=${movement}::uuid`)).rows[0];
    const basis={actorId:s.actor,stationId:s.station,drawerId:s.drawer,movementId:movement,commandId:command,amountCents:original.amount,movedAt:iso(original.movedAt)};
    if(prior){
      if(prior.commandId!==command||prior.acceptedBy!==s.actor)throw new SafeDropError('DROP_CONFLICT');
      if(prior.amountCents!==original.amount||iso(prior.movedAt)!==basis.movedAt||iso(prior.sealedAt)!==iso(original.sealedAt)||new Date(prior.acceptedAt)<new Date(original.sealedAt))throw new SafeDropError('DROP_BASIS_CHANGED');
      return {...basis,state:'matched' as const,evidence:{sourceRef:prior.sourceRef,acceptedAt:iso(prior.acceptedAt)}};
    }
    const elsewhere=await tx.execute(sql`SELECT 1 FROM food_safe_drop_receipts WHERE tenant_id=${s.tenant} AND command_id=${command}::uuid`);
    if(elsewhere.rows.length)throw new SafeDropError('DROP_CONFLICT');
    return {...basis,state:'absent' as const,evidence:null};
  },{isolationLevel:'repeatable read'});
}
export async function recordFoodSafeDrop(s:Scope,movement:string,command:string,input:Input){
  return db.transaction(async tx=>{
    if(!s.manager||input.expectedActorId!==undefined&&input.expectedActorId!==s.actor)throw missing();
    const {cashier}=await authorize(tx,s);
    const original=(await tx.execute<{amount:number;actor:string|null;movedAt:Date|string;sealedAt:Date|string}>(sql`
      SELECT m.amount_cents AS amount,m.actor_id AS actor,m.moved_at AS "movedAt",c.closed_at AS "sealedAt"
      FROM food_register_movements m JOIN food_register_closes c ON c.tenant_id=m.tenant_id AND c.drawer_id=m.drawer_id
      WHERE m.tenant_id=${s.tenant} AND m.drawer_id=${s.drawer} AND m.operation_id=${movement}::uuid
      AND m.kind='drop' AND m.moved_at<=c.closed_at FOR NO KEY UPDATE OF m`)).rows[0];
    if(!original)throw missing();
    if(!cashier||!original.actor||s.actor===cashier||s.actor===original.actor)throw new SafeDropError('DROP_INDEPENDENT_REQUIRED');
    if(original.amount!==input.amountCents||iso(original.movedAt)!==input.movedAt)throw new SafeDropError('DROP_BASIS_CHANGED');
    const fields=sql`command_id AS "commandId",source_ref AS "sourceRef",amount_cents AS "amountCents",moved_at AS "movedAt",
      accepted_at AS "acceptedAt",accepted_by AS "acceptedBy"`;
    const prior=(await tx.execute<Saved>(sql`SELECT ${fields} FROM food_safe_drop_receipts WHERE tenant_id=${s.tenant}
      AND drawer_id=${s.drawer} AND movement_id=${movement}::uuid`)).rows[0];
    if(prior){
      if(prior.commandId!==command||prior.sourceRef!==input.sourceRef||prior.acceptedBy!==s.actor
        ||prior.amountCents!==input.amountCents||iso(prior.movedAt)!==input.movedAt)throw new SafeDropError('DROP_CONFLICT');
      return {created:false,value:{sourceRef:prior.sourceRef,acceptedAt:iso(prior.acceptedAt)}};
    }
    const saved=(await tx.execute<Saved>(sql`INSERT INTO food_safe_drop_receipts
      (tenant_id,drawer_id,movement_id,command_id,source_ref,amount_cents,moved_at,sealed_at,accepted_by)
      SELECT m.tenant_id,m.drawer_id,m.operation_id,${command}::uuid,${input.sourceRef},m.amount_cents,m.moved_at,c.closed_at,${s.actor}
      FROM food_register_movements m JOIN food_register_closes c ON c.tenant_id=m.tenant_id AND c.drawer_id=m.drawer_id
      WHERE m.tenant_id=${s.tenant} AND m.drawer_id=${s.drawer} AND m.operation_id=${movement}::uuid
      ON CONFLICT DO NOTHING RETURNING ${fields}`)).rows[0];
    if(!saved)throw new SafeDropError('DROP_CONFLICT');
    return {created:true,value:{sourceRef:saved.sourceRef,acceptedAt:iso(saved.acceptedAt)}};
  });
}
