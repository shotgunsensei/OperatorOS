import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
type Query=Pick<PoolClient,'query'>;
export const propertyBlockerKinds=['scope-confirmation','site-readiness','schedule-confirmation','work-evidence'] as const;
type Kind=typeof propertyBlockerKinds[number];
type Order={unit_key:string;version:number;status:string};
type Row={event_id:string;unit_key:string;order_version:number;source_digest:string;kind:Kind;receipt_hash:string;
 filed_by:string;filed_at:Date;reviewer_key:string|null;reviewed_at:Date|null;clearance_hash:string|null};
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const hash=(parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const fields='event_id,unit_key,order_version,source_digest,kind,receipt_hash,filed_by,filed_at,reviewer_key,reviewed_at,clearance_hash';
const view=(r:Row)=>({id:r.event_id,workVersion:r.order_version,sourceDigest:r.source_digest,kind:r.kind,
 receiptHash:r.receipt_hash,recordedAt:r.filed_at,reviewedAt:r.reviewed_at,clearanceHash:r.clearance_hash,
 operationalEvidenceOnly:true as const});
export async function applyPropertyOperationsBlockerSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_operations_blockers(
  tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,work_key varchar(36) NOT NULL,
  unit_key varchar(36) NOT NULL,order_version integer NOT NULL CHECK(order_version>0),event_id uuid NOT NULL,
  source_digest text NOT NULL CHECK(source_digest~'^[a-f0-9]{64}$'),kind text NOT NULL,
  receipt_hash text NOT NULL CHECK(receipt_hash~'^[a-f0-9]{64}$'),filed_by varchar(36) NOT NULL,filed_at timestamptz NOT NULL DEFAULT now(),
  reviewer_key varchar(36),reviewed_at timestamptz,clearance_hash text,
  PRIMARY KEY(tenant_id,work_key,event_id),
  CONSTRAINT hoa_operations_blocker_version_once UNIQUE(tenant_id,work_key,order_version),
  CONSTRAINT hoa_operations_blocker_kind CHECK(kind IN ('scope-confirmation','site-readiness','schedule-confirmation','work-evidence')),
  CONSTRAINT hoa_operations_blocker_review CHECK((reviewer_key IS NULL AND reviewed_at IS NULL AND clearance_hash IS NULL)
   OR (reviewer_key IS NOT NULL AND reviewer_key<>filed_by AND reviewed_at IS NOT NULL
    AND clearance_hash IS NOT NULL AND clearance_hash~'^[a-f0-9]{64}$'))
 )`);
}
export async function verifyPropertyOperationsBlockerSchema(db:Query){
 const r=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_operations_blockers') AND convalidated AND conname IN
 ('hoa_operations_blockers_pkey','hoa_operations_blocker_version_once','hoa_operations_blocker_kind',
  'hoa_operations_blocker_review','hoa_operations_blockers_tenant_id_fkey','hoa_operations_blockers_order_version_check',
  'hoa_operations_blockers_source_digest_check','hoa_operations_blockers_receipt_hash_check')`);
 if(r.rows[0]?.total!==8)throw new Error('HOA operational blocker schema unavailable');
}
export function propertyOperationsBlockerService(pool:Pick<Pool,'connect'>){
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

 const digest=(tenantId:string,id:string,source:Order)=>hash(['hoa-work-blocker-source-v1',tenantId,id,source.unit_key,source.version,source.status]);
 const allowed=(source:Order)=>['reported','assigned','scheduled','awaiting_acceptance'].includes(source.status);
 async function native(db:Query,actor:PropertyActor,unitId:string,workId:string,write=false){
  if(write)await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+actor.tenantId+':'+propertyModuleSlug]);
  const r=(await db.query<Order>(`SELECT u.id AS unit_key,w.version,w.status FROM module_workflow_items w
    JOIN module_workflow_items u ON u.tenant_id=w.tenant_id AND u.id=w.data->>'unitId'
     AND u.module_slug=$4 AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
    WHERE w.tenant_id=$1 AND u.id=$2 AND w.id=$3 AND w.module_slug=$4
     AND w.item_type='industry_v1:maintenance' AND w.deleted_at IS NULL FOR SHARE OF w,u`,
    [actor.tenantId,unitId,workId,propertyModuleSlug])).rows[0];
  if(!r)throw missing();
  return r;
 }
 async function record(db:Query,actor:PropertyActor,workId:string,id:string){
  return (await db.query<Row>(`SELECT ${fields} FROM hoa_operations_blockers
    WHERE tenant_id=$1 AND work_key=$2 AND event_id=$3`,[actor.tenantId,workId,id])).rows[0];
 }
 type CohortPin={unitId:string;workId:string;workVersion:number};
 type ClearancePin=CohortPin&{eventId:string;receiptHash:string};
 function ordered<T extends CohortPin>(pins:T[]){if(pins.length<2||pins.length>8||new Set(pins.map(p=>p.workId)).size!==pins.length)throw conflict();return [...pins].sort((a,b)=>a.workId.localeCompare(b.workId));}
 async function inspectClearance<T extends CohortPin>(db:Query,actor:PropertyActor,p:T,expected?:ClearancePin){
  const source=await native(db,actor,p.unitId,p.workId,true),d=digest(actor.tenantId,p.workId,source);
  if(!allowed(source)||source.version!==p.workVersion)throw conflict();
  const matches=(await db.query<Row>(`SELECT ${fields} FROM hoa_operations_blockers WHERE tenant_id=$1 AND work_key=$2 AND unit_key=$3 AND order_version=$4 LIMIT 2`,[actor.tenantId,p.workId,p.unitId,p.workVersion])).rows;
  const r=matches[0];if(matches.length!==1||!r||r.source_digest!==d||r.receipt_hash!==hash(['hoa-work-blocker-v1',actor.tenantId,p.unitId,p.workId,r.event_id,d,r.kind,r.filed_by]))throw conflict();
  if(r.filed_by===actor.userId)throw noManager();
  if(expected&&(r.event_id!==expected.eventId||r.receipt_hash!==expected.receiptHash))throw conflict();
  if(r.clearance_hash&&(r.reviewer_key!==actor.userId||!r.reviewed_at||r.clearance_hash!==hash(['hoa-work-blocker-review-v1',actor.tenantId,p.unitId,p.workId,r.event_id,r.receipt_hash,actor.userId])))throw conflict();
  return {p,r,status:source.status};
 }
 async function writeClearance(db:Query,actor:PropertyActor,unitId:string,workId:string,r:Row){
  const reviewed=(await db.query<Row>(`UPDATE hoa_operations_blockers SET reviewer_key=$4,reviewed_at=now(),clearance_hash=$5
    WHERE tenant_id=$1 AND work_key=$2 AND event_id=$3 AND reviewed_at IS NULL RETURNING ${fields}`,
    [actor.tenantId,workId,r.event_id,actor.userId,hash(['hoa-work-blocker-review-v1',actor.tenantId,unitId,workId,r.event_id,r.receipt_hash,actor.userId])])).rows[0];
  if(!reviewed)throw conflict();return reviewed;
 }
 return {
  reviewClearanceCohort(actor:PropertyActor,pins:CohortPin[]){
   return managed(actor,async db=>{const rows=[];for(const p of ordered(pins)){const x=await inspectClearance(db,actor,p);if(x.r.clearance_hash)throw conflict();rows.push({...p,status:x.status,blocker:view(x.r)});}return {items:rows};});
  },
  clearCohort(actor:PropertyActor,pins:ClearancePin[],readOnly=false){
   return managed(actor,async db=>{const checked=[];for(const p of ordered(pins))checked.push(await inspectClearance(db,actor,p,p));
    if(readOnly||checked.some(x=>x.r.clearance_hash)){
     if(!checked.every(x=>x.r.clearance_hash&&x.r.reviewer_key===actor.userId))throw conflict();
     return {items:checked.map(x=>({...x.p,blocker:view(x.r)})),written:false};
    }
    const items=[];for(const x of checked){const r=await writeClearance(db,actor,x.p.unitId,x.p.workId,x.r);items.push({...x.p,blocker:view(r)});}
    return {items,written:true};});
  },
  reviewFilingCohort(actor:PropertyActor,pins:CohortPin[]){
   return managed(actor,async db=>{const items=[];for(const p of ordered(pins)){
    const source=await native(db,actor,p.unitId,p.workId,true);if(!allowed(source)||source.version!==p.workVersion)throw conflict();
    const prior=await db.query(`SELECT 1 FROM hoa_operations_blockers WHERE tenant_id=$1 AND work_key=$2 AND order_version=$3 LIMIT 1`,[actor.tenantId,p.workId,p.workVersion]);if(prior.rowCount)throw conflict();
    items.push({...p,status:source.status,sourceDigest:digest(actor.tenantId,p.workId,source)});
   }return {items};});
  },
  fileCohort(actor:PropertyActor,batchId:string,pins:(CohortPin&{eventId:string;sourceDigest:string;kind:Kind})[],recover=false){
   return managed(actor,async db=>{
    const entries=ordered(pins);if(new Set(entries.map(e=>e.eventId)).size!==entries.length)throw conflict();
    const membership=(await db.query<{id:string}>('SELECT id FROM tenant_users WHERE tenant_id=$1 AND user_id=$2 FOR SHARE',[actor.tenantId,actor.userId])).rows[0];if(!membership)throw missing();
    const kind='private_hoa_blocker_filing_cohort_v1',commandDigest=hash(entries),h=hash([kind,actor.tenantId,actor.userId,membership.id,batchId]),marker=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['industry-v1:'+actor.tenantId+':'+propertyModuleSlug]);
    const old=(await db.query<{created_by_user_id:string;version:number;data:{commandDigest:string;receiptDigest:string;items:string}}>(`SELECT created_by_user_id,version,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4 AND status='recorded' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,propertyModuleSlug,kind,marker])).rows[0];
    if(old){const items=JSON.parse(old.data.items);if(old.created_by_user_id!==actor.userId||old.version!==1||old.data.commandDigest!==commandDigest||!Array.isArray(items)||hash(items)!==old.data.receiptDigest)throw conflict();return {created:false,batchId,items};}
    if(recover)throw missing();
    for(const p of entries){
     const source=await native(db,actor,p.unitId,p.workId,true),d=digest(actor.tenantId,p.workId,source);
     if(!allowed(source)||source.version!==p.workVersion||d!==p.sourceDigest)throw conflict();
     const prior=await db.query(`SELECT 1 FROM hoa_operations_blockers WHERE tenant_id=$1 AND work_key=$2 AND (order_version=$3 OR event_id=$4) LIMIT 1`,[actor.tenantId,p.workId,p.workVersion,p.eventId]);if(prior.rowCount)throw conflict();
    }
    const items=[];
    for(const p of entries){
     const receiptHash=hash(['hoa-work-blocker-v1',actor.tenantId,p.unitId,p.workId,p.eventId,p.sourceDigest,p.kind,actor.userId]);
     const written=(await db.query<Row>(`INSERT INTO hoa_operations_blockers(tenant_id,work_key,unit_key,order_version,event_id,source_digest,kind,receipt_hash,filed_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING ${fields}`,[actor.tenantId,p.workId,p.unitId,p.workVersion,p.eventId,p.sourceDigest,p.kind,receiptHash,actor.userId])).rows[0];
     if(!written)throw conflict();items.push({...p,blocker:view(written)});
    }
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,$4,$5,'Reviewed operational blocker filing cohort','recorded',$6::jsonb)`,
      [marker,actor.tenantId,actor.userId,propertyModuleSlug,kind,JSON.stringify({commandDigest,receiptDigest:hash(items),items:JSON.stringify(items)})]);
    return {created:true,batchId,items};
   });
  },
  access(actor:PropertyActor){return managed(actor,async()=>({enabled:true as const}));},
  read(actor:PropertyActor,unitId:string,workId:string){
   return managed(actor,async db=>{
    const source=await native(db,actor,unitId,workId);
    const d=digest(actor.tenantId,workId,source);
    const rows=(await db.query<Row>(`SELECT ${fields} FROM hoa_operations_blockers
     WHERE tenant_id=$1 AND work_key=$2 AND unit_key=$3 ORDER BY order_version DESC LIMIT 101`,
     [actor.tenantId,workId,unitId])).rows;
    const current=rows.find(r=>r.order_version===source.version&&r.source_digest===d);
    const invalid=rows.some(r=>r.order_version===source.version&&r.source_digest!==d);
    return {workVersion:source.version,sourceDigest:allowed(source)&&!invalid?d:null,status:source.status,
      canRecord:allowed(source)&&!current&&!invalid,current:current?view(current):null,
      canClear:Boolean(current&&!current.clearance_hash&&current.filed_by!==actor.userId&&allowed(source)),
      history:rows.slice(0,100).map(view),more:rows.length>100};
   });
  },
  file(actor:PropertyActor,unitId:string,workId:string,id:string,expectedVersion:number,sourceDigest:string,kind:Kind){
   return managed(actor,async db=>{
    const source=await native(db,actor,unitId,workId,true);
    const d=digest(actor.tenantId,workId,source);
    const prior=await record(db,actor,workId,id);
    if(prior){
      if(prior.unit_key!==unitId||prior.filed_by!==actor.userId||prior.kind!==kind||prior.source_digest!==sourceDigest||
       prior.order_version!==expectedVersion)throw conflict();
      return {created:false,blocker:view(prior)};
    }
    if(!allowed(source)||source.version!==expectedVersion||d!==sourceDigest)throw conflict();
    const receiptHash=hash(['hoa-work-blocker-v1',actor.tenantId,unitId,workId,id,d,kind,actor.userId]);
    const written=(await db.query<Row>(`INSERT INTO hoa_operations_blockers
      (tenant_id,work_key,unit_key,order_version,event_id,source_digest,kind,receipt_hash,filed_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING ${fields}`,
      [actor.tenantId,workId,unitId,source.version,id,d,kind,receiptHash,actor.userId])).rows[0];
    if(!written)throw conflict();
    return {created:true,blocker:view(written)};
   });
  },
  clear(actor:PropertyActor,unitId:string,workId:string,id:string,receiptHash:string){
   return managed(actor,async db=>{
    const source=await native(db,actor,unitId,workId,true);
    const row=await record(db,actor,workId,id);
    if(!row||row.unit_key!==unitId)throw missing();
    if(row.filed_by===actor.userId)throw noManager();
    if(!allowed(source)||row.order_version!==source.version||row.source_digest!==digest(actor.tenantId,workId,source)||
      row.receipt_hash!==receiptHash)throw conflict();
    if(row.clearance_hash){
      if(row.reviewer_key!==actor.userId)throw conflict();
      return view(row);
    }
    return view(await writeClearance(db,actor,unitId,workId,row));
   });
  },
 };
}
