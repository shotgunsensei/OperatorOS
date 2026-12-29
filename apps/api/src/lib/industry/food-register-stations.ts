import {z} from 'zod';
import { sql } from 'drizzle-orm';
import { db } from '../../db.js';
import { resolveTenantModuleAccess } from '../tenant-entitlements.js';

type Station = { id: string; label: string; cashierId: string | null };
type Drawer = { id: string; stationId: string; cashierId: string | null; floatCents: number; openedAt: string | Date; closedAt: string | Date | null };
type Refusal = 'REGISTER_STATION_NOT_FOUND' | 'REGISTER_CASHIER_NOT_FOUND' |
  'REGISTER_STATION_CONFLICT' | 'REGISTER_DRAWER_CONFLICT' | 'REGISTER_STATION_HAS_OPEN_DRAWER' | 'REGISTER_STATION_LABEL_HISTORY';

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

// A station label currently appears in historical manager exports by station
// identity. Until a stable historical label snapshot exists, only a station
// that has never opened a drawer may be renamed.
const identityKind='private_food_register_station_label_v1';
const stationLabel=z.string().trim().min(1).max(100).refine(v=>!/[\x00-\x1f\x7f]/.test(v));
export const stationLabelInput=z.object({expectedActorId:uuid,expectedLabel:stationLabel,expectedRevision:z.number().int().min(0).max(2147483646),label:stationLabel,reviewed:z.literal(true)}).strict()
 .refine(v=>v.expectedLabel!==v.label);
const labelRecord=z.object({stationId:uuid,actorId:uuid,commandId:uuid,revision:z.number().int().positive(),input:stationLabelInput,recordedAt:z.string().datetime()}).strict();
async function labelRevision(tx:Tx,tenant:string,station:string){
 const row=(await tx.execute<{data:unknown}>(sql`SELECT data FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='food-truck-ops'
   AND item_type=${identityKind} AND data->>'stationId'=${station} AND deleted_at IS NULL AND status='recorded' AND version=1 ORDER BY (data->>'revision')::int DESC LIMIT 1`)).rows[0];
 return row?labelRecord.parse(row.data).revision:0;
}
async function currentStationManager(tx:Tx,tenant:string,actor:string){
 const member=(await tx.execute<{role:string}>(sql`SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
   WHERE m.tenant_id=${tenant} AND m.user_id=${actor} AND m.role IN ('owner','admin','member') FOR SHARE OF m,u`)).rows[0];
 if(!member||member.role==='member'&&!(await tx.execute(sql`SELECT 1 FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
   WHERE a.tenant_id=${tenant} AND a.user_id=${actor} AND mod.slug='food-truck-ops' AND mod.archived_at IS NULL AND a.access_level IN ('manager','module_admin') FOR SHARE OF a,mod`)).rows.length)
   throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
}
const stationHasDrawer=async(tx:Tx,tenant:string,station:string)=>(await tx.execute(sql`SELECT 1 FROM food_register_drawers WHERE tenant_id=${tenant} AND station_id=${station} LIMIT 1`)).rows.length>0;
export async function reviewStationLabel(tenant:string,actor:string,station:string){
 return db.transaction(async tx=>{
   await currentStationManager(tx,tenant,actor);
   const row=(await tx.execute<Station>(sql`SELECT id,label,cashier_id AS "cashierId" FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR SHARE`)).rows[0];
   if(!row)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
   return {stationId:station,label:row.label,actorId:actor,revision:await labelRevision(tx,tenant,station),canRename:!await stationHasDrawer(tx,tenant,station)};
 });
}
export async function renameRegisterStation(tenant:string,actor:string,station:string,commandId:string,input:z.infer<typeof stationLabelInput>){
 const conflict=()=>new RegisterStationError('REGISTER_STATION_CONFLICT');
 return db.transaction(async tx=>{
   await currentStationManager(tx,tenant,actor);
   if(actor!==input.expectedActorId)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
   const row=(await tx.execute<Station>(sql`SELECT id,label,cashier_id AS "cashierId" FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`)).rows[0];
   if(!row)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
   const prior=(await tx.execute<{data:unknown;actorId:string;status:string;version:number}>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
     WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${identityKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
   if(prior){const r=labelRecord.safeParse(prior.data);if(!r.success||prior.actorId!==actor||prior.status!=='recorded'||prior.version!==1||r.data.stationId!==station||r.data.actorId!==actor||r.data.commandId!==commandId||r.data.revision!==input.expectedRevision+1||JSON.stringify(r.data.input)!==JSON.stringify(input))throw conflict();return {created:false,value:r.data};}
   if(row.label!==input.expectedLabel||await labelRevision(tx,tenant,station)!==input.expectedRevision)throw conflict();
   if(await stationHasDrawer(tx,tenant,station))throw new RegisterStationError('REGISTER_STATION_LABEL_HISTORY');
   const changed=await tx.execute(sql`UPDATE food_register_stations SET label=${input.label} WHERE tenant_id=${tenant} AND id=${station} RETURNING id`);
   if(changed.rows.length!==1)throw conflict();
   const data=labelRecord.parse({stationId:station,actorId:actor,commandId,revision:input.expectedRevision+1,input,recordedAt:new Date().toISOString()});
   const audit=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
     VALUES(${commandId},${tenant},${actor},'food-truck-ops',${identityKind},'Reviewed pre-service station label correction','recorded',${JSON.stringify(data)}::jsonb,1)
     ON CONFLICT DO NOTHING RETURNING id`);
   if(audit.rows.length!==1)throw conflict();return {created:true,value:data};
 });
}

// Station-specific *input shortcuts*, not tender policies or funds. Cashiers
// must still physically observe cash and use their original signed cash route.
const tenderPresetKind='private_food_register_cash_input_preset_v1';
export const defaultCashInputPresets=[100,500,1000,2000,5000,10000] as const;
const tenderAmounts=z.array(z.number().int().min(1).max(999999999)).min(1).max(8).refine(v=>new Set(v).size===v.length);
export const cashInputPresetInput=z.object({expectedActorId:uuid,expectedRevision:z.number().int().min(0).max(2147483646),amounts:tenderAmounts,reviewed:z.literal(true)}).strict();
const tenderPresetRecord=z.object({stationId:uuid,actorId:uuid,commandId:uuid,revision:z.number().int().positive(),input:cashInputPresetInput,recordedAt:z.string().datetime()}).strict();
type PresetRow={actorId:string;data:unknown;status:string;version:number};
function presetRecord(row:PresetRow,station:string){
 const v=tenderPresetRecord.safeParse(row.data);
 if(!v.success||v.data.stationId!==station||v.data.actorId!==row.actorId||v.data.actorId!==v.data.input.expectedActorId||v.data.revision!==v.data.input.expectedRevision+1||row.status!=='recorded'||row.version!==1)throw new RegisterStationError('REGISTER_STATION_CONFLICT');
 return v.data;
}
async function latestCashPresets(tx:Tx,tenant:string,station:string){
 const row=(await tx.execute<PresetRow>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
 WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${tenderPresetKind} AND data->>'stationId'=${station} AND deleted_at IS NULL ORDER BY (data->>'revision')::int DESC LIMIT 1`)).rows[0];
 return row?presetRecord(row,station):null;
}
export async function reviewCashInputPresets(tenant:string,actor:string,station:string,manager:boolean){
 return db.transaction(async tx=>{
  if(manager)await currentStationManager(tx,tenant,actor);
  const row=(await tx.execute(sql`SELECT 1 FROM food_register_stations st JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${actor}
   JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
   WHERE st.tenant_id=${tenant} AND st.id=${station} AND m.role IN ('owner','admin','member') AND (${manager} OR st.cashier_id=${actor}) FOR SHARE OF st,m,u`)).rows[0];
  if(!row)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
  const previous=await latestCashPresets(tx,tenant,station);
  return {stationId:station,currentActorId:actor,revision:previous?.revision??0,amounts:previous?.input.amounts??[...defaultCashInputPresets],configured:!!previous,canManage:manager};
 });
}
export async function saveCashInputPresets(tenant:string,actor:string,station:string,commandId:string,input:z.infer<typeof cashInputPresetInput>){
 const conflict=()=>new RegisterStationError('REGISTER_STATION_CONFLICT');
 return db.transaction(async tx=>{
  await currentStationManager(tx,tenant,actor);
  if(input.expectedActorId!==actor||!(await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`)).rows.length)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
  const prior=(await tx.execute<PresetRow>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${tenderPresetKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
  if(prior){const r=presetRecord(prior,station);if(r.actorId!==actor||r.commandId!==commandId||JSON.stringify(r.input)!==JSON.stringify(input))throw conflict();return {created:false,value:r};}
  const latest=await latestCashPresets(tx,tenant,station);
  if((latest?.revision??0)!==input.expectedRevision)throw conflict();
  const data=tenderPresetRecord.parse({stationId:station,actorId:actor,commandId,revision:input.expectedRevision+1,input,recordedAt:new Date().toISOString()});
  const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${tenant},${actor},'food-truck-ops',${tenderPresetKind},'Reviewed register cash input shortcuts','recorded',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING id`);
  if(saved.rows.length!==1)throw conflict();return {created:true,value:data};
 });
}

const openingPlanKind='private_food_register_opening_float_plan_v1';
// v1 fixed denomination order, cents. This is a desired change reserve, not a counted float.
const openingDenominations=[10000,5000,2000,1000,500,200,100,100,50,25,10,5,1] as const;
const openingAmounts=z.array(z.number().int().min(0).max(9999)).length(openingDenominations.length)
 .refine(v=>v.reduce((n,count,i)=>n+count*openingDenominations[i],0)<=999999999);

export const openingFloatPlanInput=z.object({expectedActorId:uuid,expectedRevision:z.number().int().min(0).max(2147483646),counts:openingAmounts,reviewed:z.literal(true)}).strict();
const openingPlanRecord=z.object({stationId:uuid,actorId:uuid,commandId:uuid,revision:z.number().int().positive(),input:openingFloatPlanInput,recordedAt:z.string().datetime()}).strict();
type OpeningPlanRow={actorId:string;data:unknown;status:string;version:number};
function openingPlanRecordFromRow(row:OpeningPlanRow,station:string){
 const v=openingPlanRecord.safeParse(row.data);
 if(!v.success||v.data.stationId!==station||v.data.actorId!==row.actorId||v.data.actorId!==v.data.input.expectedActorId||v.data.revision!==v.data.input.expectedRevision+1||row.status!=='recorded'||row.version!==1)throw new RegisterStationError('REGISTER_STATION_CONFLICT');
 return v.data;
}
async function latestOpeningFloatPlan(tx:Tx,tenant:string,station:string){
 const row=(await tx.execute<OpeningPlanRow>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items
 WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${openingPlanKind} AND data->>'stationId'=${station} AND deleted_at IS NULL ORDER BY (data->>'revision')::int DESC LIMIT 1`)).rows[0];
 return row?openingPlanRecordFromRow(row,station):null;
}
export async function reviewOpeningFloatPlan(tenant:string,actor:string,station:string,manager:boolean){
 return db.transaction(async tx=>{
  if(manager)await currentStationManager(tx,tenant,actor);
  const row=(await tx.execute(sql`SELECT 1 FROM food_register_stations st JOIN tenant_users m ON m.tenant_id=st.tenant_id AND m.user_id=${actor}
   JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
   WHERE st.tenant_id=${tenant} AND st.id=${station} AND m.role IN ('owner','admin','member') AND (${manager} OR st.cashier_id=${actor}) FOR SHARE OF st,m,u`)).rows[0];
  if(!row)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
  const previous=await latestOpeningFloatPlan(tx,tenant,station);
  return {stationId:station,currentActorId:actor,revision:previous?.revision??0,counts:previous?.input.counts??null,configured:!!previous,canManage:manager};
 });
}
export async function saveOpeningFloatPlan(tenant:string,actor:string,station:string,commandId:string,input:z.infer<typeof openingFloatPlanInput>){
 const conflict=()=>new RegisterStationError('REGISTER_STATION_CONFLICT');
 return db.transaction(async tx=>{
  await currentStationManager(tx,tenant,actor);
  if(input.expectedActorId!==actor||!(await tx.execute(sql`SELECT 1 FROM food_register_stations WHERE tenant_id=${tenant} AND id=${station} FOR UPDATE`)).rows.length)throw new RegisterStationError('REGISTER_STATION_NOT_FOUND');
  const prior=(await tx.execute<OpeningPlanRow>(sql`SELECT data,created_by_user_id AS "actorId",status,version FROM module_workflow_items WHERE tenant_id=${tenant} AND module_slug='food-truck-ops' AND item_type=${openingPlanKind} AND id=${commandId} AND deleted_at IS NULL`)).rows[0];
  if(prior){const r=openingPlanRecordFromRow(prior,station);if(r.actorId!==actor||r.commandId!==commandId||JSON.stringify(r.input)!==JSON.stringify(input))throw conflict();return {created:false,value:r};}
  const latest=await latestOpeningFloatPlan(tx,tenant,station);
  if((latest?.revision??0)!==input.expectedRevision)throw conflict();
  const data=openingPlanRecord.parse({stationId:station,actorId:actor,commandId,revision:input.expectedRevision+1,input,recordedAt:new Date().toISOString()});
  const saved=await tx.execute(sql`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data,version)
    VALUES(${commandId},${tenant},${actor},'food-truck-ops',${openingPlanKind},'Reviewed station opening float plan','recorded',${JSON.stringify(data)}::jsonb,1)
    ON CONFLICT DO NOTHING RETURNING id`);
  if(saved.rows.length!==1)throw conflict();return {created:true,value:data};
 });
}
