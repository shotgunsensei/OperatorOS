import type {Pool,PoolClient} from 'pg';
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
