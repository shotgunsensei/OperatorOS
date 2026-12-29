import {z} from 'zod';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';

type Station = { id: string; label: string; cashierId: string | null };
type Drawer = { id: string; stationId: string; cashierId: string | null; floatCents: number; openedAt: string | Date; closedAt: string | Date | null };
type Refusal = 'REGISTER_STATION_NOT_FOUND' | 'REGISTER_CASHIER_NOT_FOUND' |
  'REGISTER_STATION_CONFLICT' | 'REGISTER_DRAWER_CONFLICT' | 'REGISTER_STATION_HAS_OPEN_DRAWER';

function serializeDrawer(drawer: Drawer) {
  return { ...drawer, openedAt: new Date(drawer.openedAt).toISOString(),
    closedAt: drawer.closedAt === null ? null : new Date(drawer.closedAt).toISOString() };
}

export class RegisterStationError extends Error {
  constructor(readonly code: Refusal) { super(code); }
}

async function hasRegisterWrite(tenant:string,user:string) {
  const access=await resolveTenantModuleAccess(user,tenant,'food-truck-ops');
  return access.hasAccess&&(access.accessLevel==='user'||access.accessLevel==='manager');
}

export async function readRegisterCashiers(tenant:string,after?:string) {
  // Paginate candidates first. A page can legitimately contain zero eligible results.
  // Keep the current entitlement resolver as the source of truth for offerings and seats.
  const page=await db.execute<{id:string;name:string}>(sql`SELECT DISTINCT u.id,u.name
    FROM tenant_users m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=${tenant} AND m.role IN ('owner','admin','member') AND u.status='active'
      AND (${after??null}::varchar IS NULL OR u.id>${after??null}::varchar)
    ORDER BY u.id LIMIT 13`);
  const candidates=page.rows.slice(0,12);
  const eligibility=await Promise.all(candidates.map(user=>hasRegisterWrite(tenant,user.id)));
  return { cashiers:candidates.filter((_,i)=>eligibility[i]),
    nextCursor:page.rows.length>12?candidates.at(-1)?.id??null:null };
}

export async function createRegisterStation(tenant: string, station: string, input: { label: string; cashierId: string }) {
  if(!await hasRegisterWrite(tenant,input.cashierId)) throw new RegisterStationError('REGISTER_CASHIER_NOT_FOUND');
  return db.transaction(async tx => {
    const member = await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=${tenant} AND m.user_id=${input.cashierId} AND u.status='active'
      AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`);
    if (!member.rows.length) throw new RegisterStationError('REGISTER_CASHIER_NOT_FOUND');
    const inserted = await tx.execute<Station>(sql`INSERT INTO food_register_stations (tenant_id,id,label,cashier_id)
      VALUES (${tenant},${station},${input.label},${input.cashierId}) ON CONFLICT (tenant_id,id) DO NOTHING
      RETURNING id,label,cashier_id AS "cashierId"`);
    if (inserted.rows[0]) return { created: true, value: inserted.rows[0] };
    const result = await tx.execute<Station>(sql`SELECT id,label,cashier_id AS "cashierId"
      FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station}`);
    const saved = result.rows[0];
    if (saved?.label !== input.label || saved.cashierId !== input.cashierId) {
      throw new RegisterStationError('REGISTER_STATION_CONFLICT');
    }
    return { created: false, value: saved };
  });
}

export async function openRegisterDrawer(tenant: string, actor: string, station: string, drawer: string, floatCents: number) {
  return db.transaction(async tx => {
    const assigned = await tx.execute(sql`SELECT 1 FROM food_register_stations s
      JOIN tenant_users u ON u.tenant_id=s.tenant_id AND u.user_id=s.cashier_id
      WHERE s.tenant_id=${tenant} AND s.id=${station} AND s.cashier_id=${actor}
        AND u.role IN ('owner','admin','member')
      FOR UPDATE OF s FOR SHARE OF u`);
    if (!assigned.rows.length) throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
    const readDrawer = async () => (await tx.execute<Drawer>(sql`
      SELECT id,station_id AS "stationId",cashier_id AS "cashierId",
        float_cents AS "floatCents",opened_at AS "openedAt",closed_at AS "closedAt"
      FROM food_register_drawers WHERE tenant_id=${tenant} AND id=${drawer}
    `)).rows[0];
    const replay = (prior: Drawer | undefined) => {
      if (prior?.cashierId !== actor || prior.stationId !== station || prior.floatCents !== floatCents) {
        throw new RegisterStationError('REGISTER_DRAWER_CONFLICT');
      }
      return { created: false, value: serializeDrawer(prior) };
    };
    const prior = await readDrawer();
    if (prior) return replay(prior);
    const active = await tx.execute(sql`SELECT 1 FROM food_register_drawers
      WHERE tenant_id=${tenant} AND station_id=${station} AND closed_at IS NULL`);
    if (active.rows.length) throw new RegisterStationError('REGISTER_STATION_HAS_OPEN_DRAWER');
    const result = await tx.execute<Drawer>(sql`INSERT INTO food_register_drawers(tenant_id,id,station_id,cashier_id,float_cents)
      VALUES (${tenant},${drawer},${station},${actor},${floatCents}) ON CONFLICT (tenant_id,id) DO NOTHING
      RETURNING id,station_id AS "stationId",cashier_id AS "cashierId",
        float_cents AS "floatCents",opened_at AS "openedAt",closed_at AS "closedAt"`);
    return result.rows[0] ? { created: true, value: serializeDrawer(result.rows[0]) } : replay(await readDrawer());
  });
}

export async function readRegisterStations(tenant: string, actor: string, manager: boolean, after?: string) {
  const result = await db.execute<Station & { activeDrawer: Drawer | null }>(sql`SELECT s.id,s.label,s.cashier_id AS "cashierId",
    CASE WHEN d.id IS NOT NULL THEN json_build_object('id',d.id,'stationId',d.station_id,'cashierId',d.cashier_id,
      'floatCents',d.float_cents,'openedAt',d.opened_at,'closedAt',d.closed_at) ELSE NULL END AS "activeDrawer"
    FROM food_register_stations s LEFT JOIN food_register_drawers d
      ON d.tenant_id=s.tenant_id AND d.station_id=s.id AND d.closed_at IS NULL
      AND (${manager} OR d.cashier_id=${actor})
    WHERE s.tenant_id=${tenant} AND (${manager} OR s.cashier_id=${actor})
      AND (${after ?? null}::varchar IS NULL OR s.id > ${after ?? null}::varchar)
    ORDER BY s.id LIMIT 51`);
  const stations = result.rows.slice(0,50).map(row => ({
    ...row, assignedToYou: row.cashierId === actor, activeDrawer: row.activeDrawer ? serializeDrawer(row.activeDrawer) : null,
  }));
  return { stations, nextCursor: result.rows.length > 50 ? stations.at(-1)?.id : null };
}

const assignmentKind='private_food_register_cashier_assignment_v1',uuid=z.string().uuid();
export const cashierReassignmentInput=z.object({expectedCashierId:uuid.nullable(),expectedRevision:z.number().int().min(0),cashierId:uuid,
 reason:z.string().trim().min(3).max(240),reviewed:z.literal(true)}).strict().refine(v=>v.expectedCashierId!==v.cashierId);
const assignmentRecord=z.object({stationId:uuid,actorId:uuid,commandId:uuid,revision:z.number().int().min(1),input:cashierReassignmentInput,recordedAt:z.string().datetime()}).strict();
type Tx=Parameters<Parameters<typeof db.transaction>[0]>[0];
async function assignmentRevision(tx:Tx,tenant:string,station:string){
 const row=(await tx.execute<{data:unknown}>(sql`SELECT data FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='food-truck-ops'
   AND item_type=${assignmentKind} AND data->>'stationId'=${station} AND deleted_at IS NULL AND status='recorded' ORDER BY (data->>'revision')::int DESC LIMIT 1`)).rows[0];
 return row?assignmentRecord.parse(row.data).revision:0;
}
export async function reviewCashierReassignment(tenant:string,station:string){
 return db.transaction(async tx=>{
  const row=(await tx.execute<Station>(sql`SELECT id,label,cashier_id AS "cashierId" FROM food_register_stations
   WHERE tenant_id=${tenant} AND id=${station} FOR SHARE`)).rows[0];
  if(!row)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
  const active=(await tx.execute(sql`SELECT 1 FROM food_register_drawers WHERE tenant_id=${tenant} AND station_id=${station} AND closed_at IS NULL`)).rows.length>0;
  return {...row,revision:await assignmentRevision(tx,tenant,station),activeDrawer:active};
 });
}
export async function reassignRegisterCashier(tenant:string,actor:string,station:string,commandId:string,input:z.infer<typeof cashierReassignmentInput>){
 const conflict=()=>new RegisterStationError('REGISTER_STATION_CONFLICT');
 return db.transaction(async tx=>{
  const membership=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
  if(!membership)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
  const row=(await tx.execute<Station>(sql`SELECT id,label,cashier_id AS "cashierId" FROM food_register_stations
    WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`)).rows[0];
  if(!row)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
  const prior=(await tx.execute<{actorId:string;data:unknown;status:string;version:number}>(sql`SELECT created_by_user_id AS "actorId",data,status,version
    FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${assignmentKind}
      AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
  if(prior){const r=assignmentRecord.safeParse(prior.data);
   if(!r.success||prior.actorId!==actor||prior.status!=='recorded'||prior.version!==1||r.data.actorId!==actor||r.data.stationId!==station||r.data.commandId!==commandId||
    JSON.stringify(r.data.input)!==JSON.stringify(input))throw conflict();
   return {created:false,value:r.data};}
  if(row.cashierId!==input.expectedCashierId||await assignmentRevision(tx,tenant,station)!==input.expectedRevision)throw conflict();
  if((await tx.execute(sql`SELECT 1 FROM food_register_drawers WHERE tenant_id=${tenant} AND station_id=${station} AND closed_at IS NULL`)).rows.length)
    throw new RegisterStationError('REGISTER_STATION_HAS_OPEN_DRAWER');
  const nextMember=(await tx.execute(sql`SELECT 1 FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active'
    WHERE m.tenant_id=${tenant} AND m.user_id=${input.cashierId} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
  if(!nextMember||!await hasRegisterWrite(tenant,input.cashierId))throw new RegisterStationError('REGISTER_CASHIER_NOT_FOUND');
  const updated=await tx.execute(sql`UPDATE food_register_stations SET cashier_id=${input.cashierId} WHERE tenant_id=${tenant} AND id=${station} RETURNING id`);
  if(!updated.rows.length)throw conflict();
  const data=assignmentRecord.parse({stationId:station,actorId:actor,commandId,revision:input.expectedRevision+1,input,recordedAt:new Date().toISOString()});
  const marker=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${tenant},${actor},'food-truck-ops',${assignmentKind},'Private closed-shift cashier reassignment','recorded',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING id`);
  if(!marker.rows.length)throw conflict();
  return {created:true,value:data};
 });
}
