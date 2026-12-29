import type {Pool,PoolClient} from 'pg';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';

type Query=Pick<PoolClient,'query'>;
type Event={transfer_id:string;unit_id:string|null;owner_user_id:string|null;effective_on:string;recorded_at:Date;prior_transfer_id:string|null};
type HistoryRow=Event & {until_on:string|null};
type ImportRow={transferId:string;unitId:string;ownerAccountId:string;effectiveOn:string};
type ReviewedImportRow=ImportRow & {expectedPriorId:string|null};
type ActorBoundEvent=Event & {recorded_by:string|null};
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const occupancyKind='private_hoa_occupancy_event_v1';
const occupancyData=z.object({unitId:z.string().uuid(),accountId:z.string().uuid(),kind:z.enum(['start','end']),effectiveOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),priorId:z.string().uuid().nullable(),digest:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
type OccupancyInput=Omit<z.infer<typeof occupancyData>,'unitId'|'digest'>;
type OccupancyRow={id:string;created_by_user_id:string;created_at:Date;data:unknown;status:string};
const occupancyHash=(tenant:string,actor:string,id:string,unitId:string,value:OccupancyInput)=>createHash('sha256').update(JSON.stringify(['hoa-occupancy-event-v1',tenant,actor,id,unitId,value.accountId,value.kind,value.effectiveOn,value.priorId])).digest('hex');
const occupancyCohortKind='private_hoa_occupancy_cohort_v1';
type OccupancyCohortEntry=OccupancyInput&{id:string};
const occupancyCohortKey=(tenant:string,actor:string,requestId:string)=>{const k=createHash('sha256').update(JSON.stringify([occupancyCohortKind,tenant,actor,requestId])).digest('hex');return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
const occupancyHistoryImportKind='private_hoa_occupancy_history_import_v1';
type OccupancyHistoryImport={accountId:string;expectedPriorId:string|null;events:{id:string;kind:'start'|'end';effectiveOn:string}[]};
const occupancyHistoryImportKey=(tenant:string,actor:string,requestId:string)=>{const k=createHash('sha256').update(JSON.stringify([occupancyHistoryImportKind,tenant,actor,requestId])).digest('hex');return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);};
const occupancyHistoryImportDigest=(actor:PropertyActor,unitId:string,input:OccupancyHistoryImport)=>createHash('sha256').update(JSON.stringify([occupancyHistoryImportKind,actor.tenantId,actor.userId,unitId,input])).digest('hex');
const occupancyMoveKind='private_hoa_occupancy_move_v1';
type MovePin={destinationUnitId:string;accountId:string;effectiveOn:string};
type MoveInput=MovePin&{sourcePriorId:string;destinationPriorId:string|null;endId:string;startId:string;sourceDigest:string};
const householdMoveKind='private_hoa_occupancy_household_move_v1';
type HouseholdPin={destinationUnitId:string;effectiveOn:string;accountIds:string[]};
type HouseholdMove={destinationUnitId:string;effectiveOn:string;entries:Omit<MoveInput,'destinationUnitId'|'effectiveOn'>[]};
const householdKey=(tenant:string,actor:string,requestId:string,accountId?:string)=>{
  const k=createHash('sha256').update(JSON.stringify([householdMoveKind,tenant,actor,requestId,accountId??null])).digest('hex');
  return k.slice(0,8)+'-'+k.slice(8,12)+'-5'+k.slice(13,16)+'-a'+k.slice(17,20)+'-'+k.slice(20,32);
};
const moveDigest=(tenant:string,actor:string,requestId:string,unitId:string,input:MoveInput)=>createHash('sha256').update(JSON.stringify([occupancyMoveKind,tenant,actor,requestId,unitId,input.destinationUnitId,input.accountId,input.effectiveOn,input.sourcePriorId,input.destinationPriorId,input.endId,input.startId,input.sourceDigest])).digest('hex');
const columns='transfer_id,unit_id,owner_user_id,effective_on::text,recorded_at,prior_transfer_id';
const eventView=(row:Event)=>({id:row.transfer_id,unitId:row.unit_id,ownerAccountId:row.owner_user_id,effectiveOn:row.effective_on,recordedAt:row.recorded_at,priorId:row.prior_transfer_id});

export async function applyPropertyOwnershipSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_unit_ownership_events(
      tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      transfer_id uuid NOT NULL,
      unit_key varchar(36) NOT NULL,
      unit_id varchar(36) REFERENCES module_workflow_items(id) ON DELETE SET NULL,
      owner_user_id varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      recorded_by varchar(36) REFERENCES users(id) ON DELETE SET NULL,
      prior_transfer_id uuid,
      effective_on date NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant_id,transfer_id),
      CONSTRAINT hoa_ownership_prior_fk FOREIGN KEY(tenant_id,prior_transfer_id) REFERENCES hoa_unit_ownership_events(tenant_id,transfer_id),
      CONSTRAINT hoa_ownership_unit_date_key UNIQUE(tenant_id,unit_key,effective_on),
      CONSTRAINT hoa_ownership_unit_identity CHECK(unit_id IS NULL OR unit_id=unit_key),
      CONSTRAINT hoa_ownership_date_range CHECK(effective_on BETWEEN DATE '2000-01-01' AND DATE '2099-12-31')
    );
  `);
}
export async function verifyPropertyOwnershipSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM (VALUES
        ('hoa_unit_ownership_events_pkey','p',NULL),
        ('hoa_unit_ownership_events_tenant_id_fkey','f','c'),
        ('hoa_unit_ownership_events_unit_id_fkey','f','n'),
        ('hoa_unit_ownership_events_owner_user_id_fkey','f','n'),
        ('hoa_unit_ownership_events_recorded_by_fkey','f','n'),
        ('hoa_ownership_unit_date_key','u',NULL),
        ('hoa_ownership_prior_fk','f','a'),
        ('hoa_ownership_unit_identity','c',NULL),
        ('hoa_ownership_date_range','c',NULL)
      ) AS required(name,kind,del)
      LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_unit_ownership_events') AND c.convalidated
         AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA ownership-event schema is incomplete');
}

export function propertyOwnershipService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      const auth=await db.query<{role:string}>(`
        SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id
        WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.status='active' AND u.deleted_at IS NULL FOR SHARE OF m,u
      `,[actor.tenantId,actor.userId]);
      if(auth.rows.length!==1||auth.rows[0].role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
      if(!['owner','admin'].includes(auth.rows[0].role)){
        const activeGrant=await db.query(`
          SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
          WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL
          FOR SHARE OF a
        `,[actor.tenantId,actor.userId]);
        if(!activeGrant.rows.length)throw noManager();
      }
      const result=await op(db);await db.query('COMMIT');return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function unit(db:Query,tenant:string,id:string,write=false){
    const result=await db.query<{name:string}>(`
      SELECT concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name FROM module_workflow_items WHERE id=$1 AND tenant_id=$2 AND module_slug='hoa-property-management'
        AND item_type='industry_v1:unit' ${write?"AND deleted_at IS NULL AND status='active' FOR UPDATE":"FOR SHARE"}
    `,[id,tenant]);
    if(result.rows.length!==1)throw missing();
    return result.rows[0].name;
  }
  async function targetAccount(db:Query,tenant:string,id:string){
    const result=await db.query<{name:string}>(`
      SELECT u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=$2 AND u.deleted_at IS NULL AND u.status='active' FOR SHARE OF m,u
    `,[tenant,id]);
    if(result.rows.length!==1)throw missing();
    return result.rows[0].name;
  }
  async function occupancyHistory(db:Query,tenant:string,unitId:string){
    const rows=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND data->>'unitId'=$3 AND deleted_at IS NULL ORDER BY data->>'effectiveOn',CASE WHEN data->>'kind'='end' THEN 0 ELSE 1 END,id LIMIT 251 FOR SHARE`,[tenant,occupancyKind,unitId])).rows;
    if(rows.length>250)throw conflict();
    const latest=new Map<string,{id:string;kind:'start'|'end';effectiveOn:string}>();
    const events=rows.map(row=>{
      const parsed=occupancyData.safeParse(row.data);if(!parsed.success||row.status!=='recorded'||!row.created_by_user_id)throw conflict();const d=parsed.data;
      const before=latest.get(d.accountId),date=new Date(d.effectiveOn+'T00:00:00Z');
      if(d.unitId!==unitId||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==d.effectiveOn||d.effectiveOn<'2000-01-01'||d.effectiveOn>'2099-12-31'||d.digest!==occupancyHash(tenant,row.created_by_user_id,row.id,unitId,d)||d.priorId!==(before?.id??null)||
        (d.kind==='start'?before&&(before.kind!=='end'||d.effectiveOn<before.effectiveOn):!before||before.kind!=='start'||d.effectiveOn<=before.effectiveOn))throw conflict();
      latest.set(d.accountId,{id:row.id,kind:d.kind,effectiveOn:d.effectiveOn});
      return {id:row.id,accountId:d.accountId,kind:d.kind,effectiveOn:d.effectiveOn,priorId:d.priorId,recordedAt:row.created_at};
    });
    return {events,latest};
  }
  function historyImportEntries(input:OccupancyHistoryImport){
    if(input.events.length<2||input.events.length>20||new Set(input.events.map(e=>e.id)).size!==input.events.length)throw conflict();
    return input.events.map((e,i)=>({...e,accountId:input.accountId,priorId:i?input.events[i-1].id:input.expectedPriorId}));
  }
  async function historyImportCheck(db:Query,actor:PropertyActor,unitId:string,input:OccupancyHistoryImport){
    const entries=historyImportEntries(input),{events,latest}=await occupancyHistory(db,actor.tenantId,unitId);
    let previous=latest.get(input.accountId);
    if((previous?.id??null)!==input.expectedPriorId||events.length+entries.length>250)throw conflict();
    // Every start must identify an already eligible current tenant account. No
    // inferred identity, historical account creation, or portal grant.
    if(entries.some(e=>e.kind==='start'))await targetAccount(db,actor.tenantId,input.accountId);
    const clock=(await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0].today;
    for(const e of entries){
      if(e.effectiveOn>clock||e.priorId!==(previous?.id??null)||(e.kind==='start'?previous&&(previous.kind!=='end'||e.effectiveOn<previous.effectiveOn):!previous||previous.kind!=='start'||e.effectiveOn<=previous.effectiveOn))throw conflict();
      previous={id:e.id,kind:e.kind,effectiveOn:e.effectiveOn};
    }
    if(events.some(e=>entries.some(entry=>entry.id===e.id)))throw conflict();
    return {entries,prior:latest.get(input.accountId)??null};
  }
  async function recordHistoryImport(db:Query,actor:PropertyActor,unitId:string,requestId:string,input:OccupancyHistoryImport,previewDigest:string,recover:boolean){
    const entries=historyImportEntries(input),seal=occupancyHistoryImportDigest(actor,unitId,input),slot=occupancyHistoryImportKey(actor.tenantId,actor.userId,requestId);
    if(seal!==previewDigest)throw conflict();
    await unit(db,actor.tenantId,unitId,true);
    // Same unit lock as single entries, same-day households and moves; exact
    // private command additionally serializes a reused batch key across units.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[occupancyHistoryImportKind+':'+slot]);
    const retained=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,slot,occupancyHistoryImportKind])).rows[0];
    if(retained||recover){
      const marker=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),unitId:z.string().uuid(),requestId:z.string().uuid()}).strict().safeParse(retained?.data);
      if(!retained||retained.created_by_user_id!==actor.userId||retained.status!=='recorded'||!marker.success||marker.data.digest!==seal||marker.data.unitId!==unitId||marker.data.requestId!==requestId)throw conflict();
      const {events}=await occupancyHistory(db,actor.tenantId,unitId),restored=entries.map(e=>events.find(row=>row.id===e.id&&row.accountId===e.accountId&&row.kind===e.kind&&row.effectiveOn===e.effectiveOn&&row.priorId===e.priorId));
      if(restored.some(e=>!e||e.recordedAt.getTime()!==retained.created_at.getTime()))throw conflict();
      const authors=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::varchar[]) AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,entries.map(e=>e.id),occupancyKind])).rows;
      if(authors.length!==entries.length||authors.some(r=>r.created_by_user_id!==actor.userId||r.created_at.getTime()!==retained.created_at.getTime()))throw conflict();
      return {created:false,unitId,requestId,previewDigest:seal,events:restored.map(e=>e!)};
    }
    await historyImportCheck(db,actor,unitId,input);
    const saved:Array<OccupancyCohortEntry&{recordedAt:Date}>=[];
    for(const entry of entries){const {id,...data}=entry,digest=occupancyHash(actor.tenantId,actor.userId,id,unitId,data);
      const added=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private dated occupancy designation','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,[id,actor.tenantId,actor.userId,occupancyKind,JSON.stringify({unitId,...data,digest})]);
      if(!added.rows[0])throw conflict();saved.push({...entry,recordedAt:added.rows[0].created_at});}
    const marker=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private chronological occupancy import','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,[slot,actor.tenantId,actor.userId,occupancyHistoryImportKind,JSON.stringify({digest:seal,unitId,requestId})]);
    if(!marker.rows[0]||saved.some(e=>e.recordedAt.getTime()!==marker.rows[0].created_at.getTime()))throw conflict();
    return {created:true,unitId,requestId,previewDigest:seal,events:saved};
  }
  async function occupancyCohort(db:Query,actor:PropertyActor,unitId:string,requestId:string,entries:OccupancyCohortEntry[],recover=false){
    if(entries.length<2||entries.length>20||new Set(entries.map(e=>e.accountId)).size!==entries.length||
       new Set(entries.map(e=>e.id)).size!==entries.length||new Set(entries.map(e=>e.effectiveOn)).size!==1)throw conflict();
    await unit(db,actor.tenantId,unitId,!recover);
    const ordered=[...entries].sort((a,b)=>a.accountId.localeCompare(b.accountId)),slot=occupancyCohortKey(actor.tenantId,actor.userId,requestId);
    const digest=createHash('sha256').update(JSON.stringify([occupancyCohortKind,actor.tenantId,actor.userId,requestId,unitId,ordered])).digest('hex');
    const retained=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,slot,occupancyCohortKind])).rows[0];
    const {events,latest}=await occupancyHistory(db,actor.tenantId,unitId);
    if(retained||recover){
      const marker=z.object({digest:z.string().regex(/^[a-f0-9]{64}$/),unitId:z.string().uuid(),requestId:z.string().uuid()}).strict().safeParse(retained?.data);
      if(!retained||retained.created_by_user_id!==actor.userId||retained.status!=='recorded'||!marker.success||marker.data.digest!==digest||marker.data.unitId!==unitId||marker.data.requestId!==requestId)throw conflict();
      const restored=ordered.map(e=>events.find(r=>r.id===e.id&&r.accountId===e.accountId&&r.kind===e.kind&&r.effectiveOn===e.effectiveOn&&r.priorId===e.priorId));
      if(restored.some(e=>!e||e.recordedAt.getTime()!==retained.created_at.getTime()))throw conflict();
      // Every event must belong to the same original current manager command and transaction.
      const rows=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::varchar[]) AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,ordered.map(e=>e.id),occupancyKind])).rows;
      if(rows.length!==entries.length||rows.some(r=>r.created_by_user_id!==actor.userId||r.created_at.getTime()!==retained.created_at.getTime()))throw conflict();
      return {created:false,unitId,requestId,events:restored.map(e=>e!)};
    }
    if(events.length+ordered.length>250)throw conflict();
    for(const e of ordered){
      const before=latest.get(e.accountId);
      if(e.priorId!==(before?.id??null)||(e.kind==='start'?before&&(before.kind!=='end'||e.effectiveOn<before.effectiveOn):!before||before.kind!=='start'||e.effectiveOn<=before.effectiveOn))throw conflict();
      if(e.kind==='start')await targetAccount(db,actor.tenantId,e.accountId);
    }
    const saved:Array<OccupancyCohortEntry&{recordedAt:Date}>=[];
    for(const e of ordered){
      const {id,...input}=e,data={unitId,...input,digest:occupancyHash(actor.tenantId,actor.userId,id,unitId,input)};
      const added=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
        VALUES($1,$2,$3,'hoa-property-management',$4,'Private dated occupancy designation','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,[id,actor.tenantId,actor.userId,occupancyKind,JSON.stringify(data)]);
      if(!added.rows[0])throw conflict();saved.push({id,...input,recordedAt:added.rows[0].created_at});
    }
    const marker=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,'hoa-property-management',$4,'Private dated occupancy cohort','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,[slot,actor.tenantId,actor.userId,occupancyCohortKind,JSON.stringify({digest,unitId,requestId})]);
    if(!marker.rows[0]||saved.some(e=>e.recordedAt.getTime()!==marker.rows[0].created_at.getTime()))throw conflict();
    return {created:true,unitId,requestId,events:saved};
  }
  async function moveScope(db:Query,actor:PropertyActor,unitId:string,pin:MovePin){
    if(pin.destinationUnitId===unitId)throw conflict();
    const names=new Map<string,string>();for(const id of [unitId,pin.destinationUnitId].sort())names.set(id,await unit(db,actor.tenantId,id,true));
    const source=await occupancyHistory(db,actor.tenantId,unitId),destination=await occupancyHistory(db,actor.tenantId,pin.destinationUnitId);
    return {source,destination,names};
  }
  async function movePreview(db:Query,actor:PropertyActor,unitId:string,pin:MovePin,scope:Awaited<ReturnType<typeof moveScope>>){
    const {source,destination,names}=scope,a=source.latest.get(pin.accountId),b=destination.latest.get(pin.accountId);
    if(!a||a.kind!=='start'||pin.effectiveOn<=a.effectiveOn||b&&(b.kind!=='end'||pin.effectiveOn<b.effectiveOn)||source.events.length>=250||destination.events.length>=250)throw conflict();
    const accountName=await targetAccount(db,actor.tenantId,pin.accountId);
    const sourceDigest=createHash('sha256').update(JSON.stringify([occupancyMoveKind,actor.tenantId,actor.userId,unitId,pin.destinationUnitId,pin.accountId,pin.effectiveOn,a.id,a.effectiveOn,b?.id??null,b?.effectiveOn??null])).digest('hex');
    return {...pin,unitId,sourcePriorId:a.id,destinationPriorId:b?.id??null,sourceDigest,sourceName:names.get(unitId),destinationName:names.get(pin.destinationUnitId),accountName};
  }
  async function occupancyMove(db:Query,actor:PropertyActor,unitId:string,requestId:string,input:MoveInput,recover=false){
    if(input.endId===input.startId)throw conflict();
    const scope=await moveScope(db,actor,unitId,input),digest=moveDigest(actor.tenantId,actor.userId,requestId,unitId,input);
    const key=createHash('sha256').update(JSON.stringify([occupancyMoveKind,actor.tenantId,actor.userId,requestId])).digest('hex'),slot=key.slice(0,8)+'-'+key.slice(8,12)+'-5'+key.slice(13,16)+'-a'+key.slice(17,20)+'-'+key.slice(20,32);
    const retained=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,slot,occupancyMoveKind])).rows[0];
    const commands=[{id:input.endId,unitId,accountId:input.accountId,kind:'end' as const,effectiveOn:input.effectiveOn,priorId:input.sourcePriorId},{id:input.startId,unitId:input.destinationUnitId,accountId:input.accountId,kind:'start' as const,effectiveOn:input.effectiveOn,priorId:input.destinationPriorId}];
    if(retained||recover){
      const marker=z.object({digest:z.string(),requestId:z.string(),sourceUnitId:z.string(),destinationUnitId:z.string()}).strict().safeParse(retained?.data);
      if(!retained||retained.created_by_user_id!==actor.userId||retained.status!=='recorded'||!marker.success||marker.data.digest!==digest||marker.data.requestId!==requestId||marker.data.sourceUnitId!==unitId||marker.data.destinationUnitId!==input.destinationUnitId)throw conflict();
      const events=commands.map((c,i)=>(i?scope.destination:scope.source).events.find(e=>e.id===c.id&&e.accountId===c.accountId&&e.kind===c.kind&&e.effectiveOn===c.effectiveOn&&e.priorId===c.priorId));
      const authors=await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=ANY($2::varchar[]) AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,commands.map(c=>c.id),occupancyKind]);
      if(events.some(e=>!e||e.recordedAt.getTime()!==retained.created_at.getTime())||authors.rows.length!==2||authors.rows.some(r=>r.created_by_user_id!==actor.userId||r.created_at.getTime()!==retained.created_at.getTime()))throw conflict();
      return {created:false,requestId,unitId,destinationUnitId:input.destinationUnitId,events:events.map((e,i)=>({...e!,unitId:commands[i].unitId}))};
    }
    const preview=await movePreview(db,actor,unitId,input,scope);if(preview.sourceDigest!==input.sourceDigest||preview.sourcePriorId!==input.sourcePriorId||preview.destinationPriorId!==input.destinationPriorId)throw conflict();
    const events=[];
    for(const c of commands){const {id,unitId:target,...value}=c,data={unitId:target,...value,digest:occupancyHash(actor.tenantId,actor.userId,id,target,value)};
      const saved=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private dated occupancy designation','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,[id,actor.tenantId,actor.userId,occupancyKind,JSON.stringify(data)]);if(!saved.rows[0])throw conflict();events.push({...c,recordedAt:saved.rows[0].created_at});}
    const saved=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private dated occupancy move','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,[slot,actor.tenantId,actor.userId,occupancyMoveKind,JSON.stringify({digest,requestId,sourceUnitId:unitId,destinationUnitId:input.destinationUnitId})]);
    if(!saved.rows[0]||events.some(e=>e.recordedAt.getTime()!==saved.rows[0].created_at.getTime()))throw conflict();
    return {created:true,requestId,unitId,destinationUnitId:input.destinationUnitId,events};
  }
  function householdAccounts(ids:string[]){
    if(ids.length<2||ids.length>8||new Set(ids).size!==ids.length)throw conflict();
    return [...ids].sort();
  }
  async function previewHousehold(db:Query,actor:PropertyActor,unitId:string,input:HouseholdPin){
    const accounts=householdAccounts(input.accountIds);
    const scope=await moveScope(db,actor,unitId,{destinationUnitId:input.destinationUnitId,accountId:accounts[0],effectiveOn:input.effectiveOn});
    if(scope.source.events.length+accounts.length>250||scope.destination.events.length+accounts.length>250)throw conflict();
    const entries=[];
    for(const accountId of accounts)entries.push(await movePreview(db,actor,unitId,{destinationUnitId:input.destinationUnitId,accountId,effectiveOn:input.effectiveOn},scope));
    return {unitId,destinationUnitId:input.destinationUnitId,effectiveOn:input.effectiveOn,entries};
  }
  async function householdMove(db:Query,actor:PropertyActor,unitId:string,requestId:string,input:HouseholdMove,recover=false){
    const accounts=householdAccounts(input.entries.map(e=>e.accountId)),ids=input.entries.flatMap(e=>[e.endId,e.startId]);
    if(new Set(ids).size!==ids.length)throw conflict();
    const entries=accounts.map(id=>input.entries.find(e=>e.accountId===id)!);
    // Acquire both unit locks in the native order before looking up or writing any paired event.
    const scope=await moveScope(db,actor,unitId,{destinationUnitId:input.destinationUnitId,accountId:accounts[0],effectiveOn:input.effectiveOn});
    const slot=householdKey(actor.tenantId,actor.userId,requestId);
    const digest=createHash('sha256').update(JSON.stringify([householdMoveKind,actor.tenantId,actor.userId,requestId,unitId,input.destinationUnitId,input.effectiveOn,entries])).digest('hex');
    const stored=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,slot,householdMoveKind])).rows[0];
    if(stored||recover){
      const marker=z.object({digest:z.string(),requestId:z.string(),unitId:z.string(),destinationUnitId:z.string(),effectiveOn:z.string()}).strict().safeParse(stored?.data);
      if(!stored||stored.created_by_user_id!==actor.userId||stored.status!=='recorded'||!marker.success||marker.data.digest!==digest||marker.data.requestId!==requestId||
        marker.data.unitId!==unitId||marker.data.destinationUnitId!==input.destinationUnitId||marker.data.effectiveOn!==input.effectiveOn)throw conflict();
    }else{
      if(scope.source.events.length+entries.length>250||scope.destination.events.length+entries.length>250)throw conflict();
      // Verify all exact source and destination histories before issuing even the first native write.
      for(const entry of entries){
        const v=await movePreview(db,actor,unitId,{destinationUnitId:input.destinationUnitId,accountId:entry.accountId,effectiveOn:input.effectiveOn},scope);
        if(v.sourcePriorId!==entry.sourcePriorId||v.destinationPriorId!==entry.destinationPriorId||v.sourceDigest!==entry.sourceDigest)throw conflict();
      }
    }
    const events=[];
    for(const entry of entries){
      const paired=await occupancyMove(db,actor,unitId,householdKey(actor.tenantId,actor.userId,requestId,entry.accountId),
        {...entry,destinationUnitId:input.destinationUnitId,effectiveOn:input.effectiveOn},!!stored);
      if(paired.created===!!stored)throw conflict();events.push(...paired.events);
    }
    if(stored){
      if(events.some(e=>e.recordedAt.getTime()!==stored.created_at.getTime()))throw conflict();
      return {created:false,requestId,unitId,destinationUnitId:input.destinationUnitId,effectiveOn:input.effectiveOn,events};
    }
    const added=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,'hoa-property-management',$4,'Private dated household occupancy move','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,
      [slot,actor.tenantId,actor.userId,householdMoveKind,JSON.stringify({digest,requestId,unitId,destinationUnitId:input.destinationUnitId,effectiveOn:input.effectiveOn})]);
    if(!added.rows[0]||events.some(e=>e.recordedAt.getTime()!==added.rows[0].created_at.getTime()))throw conflict();
    return {created:true,requestId,unitId,destinationUnitId:input.destinationUnitId,effectiveOn:input.effectiveOn,events};
  }
  function importShape(rows:ImportRow[]){
    if(rows.length<1||rows.length>20||new Set(rows.map(row=>row.unitId)).size!==rows.length||
      new Set(rows.map(row=>row.transferId)).size!==rows.length)throw conflict();
  }
  async function importUnits(db:PoolClient,tenant:string,rows:ImportRow[]){
    const names=new Map<string,string>();
    // Every writer takes the same unit lock as a single transfer. Acquire distinct
    // unit locks in ascending order so opposing imports cannot deadlock each other.
    for(const id of rows.map(row=>row.unitId).sort())names.set(id,await unit(db,tenant,id,true));
    return names;
  }
  async function reviewLockedImport(db:PoolClient,tenant:string,rows:ImportRow[],units:Map<string,string>){
    const names=new Map<string,string>();
    for(const id of [...new Set(rows.map(row=>row.ownerAccountId))].sort())names.set(id,await targetAccount(db,tenant,id));
    const reviews=[];
    for(const row of rows){
      const previous=await db.query<Event>(`
        SELECT ${columns} FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND unit_key=$2
        ORDER BY effective_on DESC LIMIT 1
      `,[tenant,row.unitId]);
      const last=previous.rows[0];
      if(last&&(last.effective_on>=row.effectiveOn||last.owner_user_id===row.ownerAccountId))throw conflict();
      reviews.push({...row,unitName:units.get(row.unitId)!,ownerName:names.get(row.ownerAccountId)!,
        expectedPriorId:last?.transfer_id??null,priorEffectiveOn:last?.effective_on??null});
    }
    return reviews;
  }
  return{
    previewOccupancyHistory(actor:PropertyActor,unitId:string,input:OccupancyHistoryImport){return managed(actor,async db=>{await unit(db,actor.tenantId,unitId);const result=await historyImportCheck(db,actor,unitId,input);return {unitId,...result,previewDigest:occupancyHistoryImportDigest(actor,unitId,input)};});},
    recordOccupancyHistory(actor:PropertyActor,unitId:string,requestId:string,input:OccupancyHistoryImport,previewDigest:string,recover=false){return managed(actor,db=>recordHistoryImport(db,actor,unitId,requestId,input,previewDigest,recover));},
    previewHouseholdMove(actor:PropertyActor,unitId:string,input:HouseholdPin){return managed(actor,db=>previewHousehold(db,actor,unitId,input));},
    recordHouseholdMove(actor:PropertyActor,unitId:string,requestId:string,input:HouseholdMove,recover=false){return managed(actor,db=>householdMove(db,actor,unitId,requestId,input,recover));},
    previewOccupancyMove(actor:PropertyActor,unitId:string,pin:MovePin){return managed(actor,async db=>movePreview(db,actor,unitId,pin,await moveScope(db,actor,unitId,pin)));},
    recordOccupancyMove(actor:PropertyActor,unitId:string,requestId:string,input:MoveInput,recover=false){return managed(actor,db=>occupancyMove(db,actor,unitId,requestId,input,recover));},
    recordOccupancyCohort(actor:PropertyActor,unitId:string,requestId:string,entries:OccupancyCohortEntry[],recover=false){
      return managed(actor,db=>occupancyCohort(db,actor,unitId,requestId,entries,recover));
    },
    occupancyTimeline(actor:PropertyActor,unitId:string,asOf:string){return managed(actor,async db=>{
      await unit(db,actor.tenantId,unitId);
      const {events,latest}=await occupancyHistory(db,actor.tenantId,unitId);
      const active=new Map<string,typeof events[number]>();for(const e of events){if(e.effectiveOn>asOf)continue;if(e.kind==='start')active.set(e.accountId,e);else active.delete(e.accountId);}
      return {unitId,asOf,events,active:[...active.values()],latest:[...latest.entries()].map(([accountId,e])=>({accountId,...e})),internalRelationshipNotAccess:true as const};
    });},
    recordOccupancy(actor:PropertyActor,unitId:string,id:string,input:OccupancyInput){return managed(actor,async db=>{
      await unit(db,actor.tenantId,unitId,true);
      const digest=occupancyHash(actor.tenantId,actor.userId,id,unitId,input);
      const current=(await db.query<OccupancyRow>(`SELECT id,created_by_user_id,created_at,data,status FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,id,occupancyKind])).rows[0];
      const {events,latest}=await occupancyHistory(db,actor.tenantId,unitId);
      if(current){const prior=occupancyData.safeParse(current.data);const event=events.find(e=>e.id===id);if(!event||!prior.success||prior.data.digest!==digest||current.created_by_user_id!==actor.userId)throw conflict();return {created:false,event};}
      if(events.length>=250)throw conflict();
      const before=latest.get(input.accountId);
      if(input.priorId!==(before?.id??null)||(input.kind==='start'?before&&(before.kind!=='end'||input.effectiveOn<before.effectiveOn):!before||before.kind!=='start'||input.effectiveOn<=before.effectiveOn))throw conflict();
      if(input.kind==='start')await targetAccount(db,actor.tenantId,input.accountId);
      const data={unitId,...input,digest};
      const added=await db.query<{created_at:Date}>(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Private dated occupancy designation','recorded',$5::jsonb) ON CONFLICT DO NOTHING RETURNING created_at`,[id,actor.tenantId,actor.userId,occupancyKind,JSON.stringify(data)]);
      if(!added.rows[0])throw conflict();
      return {created:true,event:{id,accountId:input.accountId,kind:input.kind,effectiveOn:input.effectiveOn,priorId:input.priorId,recordedAt:added.rows[0].created_at}};
    });},
    occupancyReceipt(actor:PropertyActor,unitId:string,id:string){return managed(actor,async db=>{
      await unit(db,actor.tenantId,unitId);const {events}=await occupancyHistory(db,actor.tenantId,unitId);
      const own=await db.query(`SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management' AND item_type=$3 AND created_by_user_id=$4 AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,id,occupancyKind,actor.userId]);
      const event=events.find(e=>e.id===id);if(!event||own.rows.length!==1)throw missing();return {unitId,event};
    });},
    previewImport(actor:PropertyActor,rows:ImportRow[]){
      return managed(actor,async db=>{
        importShape(rows);
        const units=await importUnits(db,actor.tenantId,rows);
        const used=await db.query(`SELECT 1 FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND transfer_id=ANY($2::uuid[]) LIMIT 1`,
          [actor.tenantId,rows.map(row=>row.transferId)]);
        if(used.rowCount)throw conflict();
        return {rows:await reviewLockedImport(db,actor.tenantId,rows,units)};
      });
    },
    recordImport(actor:PropertyActor,rows:ReviewedImportRow[]){
      return managed(actor,async db=>{
        importShape(rows);
        const units=await importUnits(db,actor.tenantId,rows);
        const existing=await db.query<ActorBoundEvent>(`
          SELECT ${columns},recorded_by FROM hoa_unit_ownership_events
          WHERE tenant_id=$1 AND transfer_id=ANY($2::uuid[]) FOR SHARE
        `,[actor.tenantId,rows.map(row=>row.transferId)]);
        if(existing.rows.length){
          // Never commit only the missing tail of an ambiguous batch. Every exact
          // receipt must already exist and belong to the original manager.
          const byId=new Map(existing.rows.map(event=>[event.transfer_id,event]));
          const exact=rows.map(row=>{
            const event=byId.get(row.transferId);
            if(!event||event.recorded_by!==actor.userId||event.unit_id!==row.unitId||
              event.owner_user_id!==row.ownerAccountId||event.effective_on!==row.effectiveOn||
              event.prior_transfer_id!==row.expectedPriorId)throw conflict();
            return eventView(event);
          });
          return {created:false,events:exact};
        }
        const reviews=await reviewLockedImport(db,actor.tenantId,rows,units);
        if(reviews.some((review,index)=>review.expectedPriorId!==rows[index].expectedPriorId))throw conflict();
        const events=[];
        for(const row of rows){
          const inserted=await db.query<Event>(`
            INSERT INTO hoa_unit_ownership_events(tenant_id,transfer_id,unit_key,unit_id,owner_user_id,recorded_by,effective_on,prior_transfer_id)
            VALUES($1,$2,$3,$3,$4,$5,$6::date,$7) ON CONFLICT DO NOTHING RETURNING ${columns}
          `,[actor.tenantId,row.transferId,row.unitId,row.ownerAccountId,actor.userId,row.effectiveOn,row.expectedPriorId]);
          if(!inserted.rows[0])throw conflict();
          events.push(eventView(inserted.rows[0]));
        }
        return {created:true,events};
      });
    },
    record(actor:PropertyActor,unitId:string,transferId:string,ownerAccountId:string,effectiveOn:string,expectedPriorId:string|null){
      return managed(actor,async db=>{
        // One row lock serializes a unit's entire primary designation history even if it is empty.
        await unit(db,actor.tenantId,unitId,true);
        const priorRequest=await db.query<Event>(`
          SELECT ${columns} FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND transfer_id=$2 FOR SHARE
        `,[actor.tenantId,transferId]);
        if(priorRequest.rows[0]){
          const row=priorRequest.rows[0];
          if(row.unit_id!==unitId||row.owner_user_id!==ownerAccountId||row.effective_on!==effectiveOn||row.prior_transfer_id!==expectedPriorId)throw conflict();
          return {created:false,event:eventView(row)};
        }
        await targetAccount(db,actor.tenantId,ownerAccountId);
        const previous=await db.query<Event>(`
          SELECT ${columns} FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND unit_key=$2
          ORDER BY effective_on DESC LIMIT 1
        `,[actor.tenantId,unitId]);
        const last=previous.rows[0];
        if((last?.transfer_id??null)!==expectedPriorId)throw conflict();
        if(last && (last.effective_on>=effectiveOn||last.owner_user_id===ownerAccountId))throw conflict();
        const inserted=await db.query<Event>(`
          INSERT INTO hoa_unit_ownership_events(tenant_id,transfer_id,unit_key,unit_id,owner_user_id,recorded_by,effective_on,prior_transfer_id)
          VALUES($1,$2,$3,$3,$4,$5,$6::date,$7) ON CONFLICT DO NOTHING RETURNING ${columns}
        `,[actor.tenantId,transferId,unitId,ownerAccountId,actor.userId,effectiveOn,expectedPriorId]);
        if(!inserted.rows[0])throw conflict();
        return {created:true,event:eventView(inserted.rows[0])};
      });
    },
    options(actor:PropertyActor){
      return managed(actor,async db=>{
        const units=await db.query<{id:string;name:string}>(`
          SELECT id,concat_ws(' · ',data->>'propertyName',data->>'unitCode') AS name
          FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL
          ORDER BY name,id LIMIT 250
        `,[actor.tenantId]);
        const principals=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM tenant_users m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND u.status='active' AND u.deleted_at IS NULL
          ORDER BY u.name,u.id LIMIT 250
        `,[actor.tenantId]);
        return {units:units.rows,principals:principals.rows};
      });
    },
    evidenceDelta(actor:PropertyActor,unitId:string,from:string,through:string){
      return managed(actor,async db=>{
        const dayMs=86400000;
        const duration=Date.parse(through+'T00:00:00Z')-Date.parse(from+'T00:00:00Z');
        if(!Number.isFinite(duration)||duration<=0||duration>366*dayMs)throw conflict();
        const unitLock=await db.query(`
          SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management'
            AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR SHARE
        `,[actor.tenantId,unitId]);
        if(unitLock.rowCount!==1)throw missing();
        const clock=(await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0];
        if(!clock||through>clock.today)throw conflict();
        type Redacted={id:string;priorId:string|null;effectiveOn:string;untilOnExclusive:string|null};
        const baseline=await db.query<Redacted>(`
          SELECT e.transfer_id AS id,e.prior_transfer_id AS "priorId",e.effective_on::text AS "effectiveOn",
            (SELECT min(next.effective_on)::text FROM hoa_unit_ownership_events next
             WHERE next.tenant_id=e.tenant_id AND next.unit_key=e.unit_key AND next.effective_on>e.effective_on) AS "untilOnExclusive"
          FROM hoa_unit_ownership_events e WHERE e.tenant_id=$1 AND e.unit_key=$2 AND e.effective_on<=$3::date
          ORDER BY e.effective_on DESC LIMIT 1
        `,[actor.tenantId,unitId,from]);
        const changed=await db.query<Redacted>(`
          SELECT e.transfer_id AS id,e.prior_transfer_id AS "priorId",e.effective_on::text AS "effectiveOn",
            (SELECT min(next.effective_on)::text FROM hoa_unit_ownership_events next
             WHERE next.tenant_id=e.tenant_id AND next.unit_key=e.unit_key AND next.effective_on>e.effective_on) AS "untilOnExclusive"
          FROM hoa_unit_ownership_events e WHERE e.tenant_id=$1 AND e.unit_key=$2 AND e.effective_on>$3::date AND e.effective_on<=$4::date
          ORDER BY e.effective_on LIMIT 101
        `,[actor.tenantId,unitId,from,through]);
        if(changed.rows.length>100)throw conflict();
        const before=baseline.rows[0]??null, after=changed.rows.at(-1)??before;
        return {from,through,designation:{before,after,changes:changed.rows,status:changed.rows.length?
          (before?'designation-changed':'first-designation-in-window'):before?'same-designation':'no-dated-designation'},
          occupancy:{status:'unresolved-no-trusted-dated-source' as const},internalDesignationNotLegalTitle:true as const};
      });
    },
    timeline(actor:PropertyActor,unitId:string,asOf:string){
      return managed(actor,async db=>{
        await unit(db,actor.tenantId,unitId);
        const result=await db.query<HistoryRow>(`
          SELECT ${columns},LEAD(effective_on) OVER (ORDER BY effective_on ASC)::text AS until_on
          FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND unit_key=$2
          ORDER BY effective_on DESC LIMIT 100
        `,[actor.tenantId,unitId]);
        const period=(row:HistoryRow)=>({...eventView(row),untilOnExclusive:row.until_on});
        // Query as-of independently so dates older than the recent 100 periods remain authoritative.
        const asOfOwner=await db.query<HistoryRow>(`
          SELECT ${columns},(SELECT min(next.effective_on)::text FROM hoa_unit_ownership_events next
            WHERE next.tenant_id=$1 AND next.unit_key=$2 AND next.effective_on>$3::date) AS until_on
          FROM hoa_unit_ownership_events WHERE tenant_id=$1 AND unit_key=$2 AND effective_on<=$3::date
          ORDER BY effective_on DESC LIMIT 1
        `,[actor.tenantId,unitId,asOf]);
        return {asOf,primary:asOfOwner.rows[0]?period(asOfOwner.rows[0]):null,timeline:result.rows.map(period)};
      });
    },
  };
}
