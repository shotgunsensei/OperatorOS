import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
type Query=Pick<PoolClient,'query'>;
type Event={event_id:string;zone:string;version:number;prior_hash:string|null;event_hash:string;recorded_at:Date;actor_key:string};
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const fields='event_id,zone,version,prior_hash,event_hash,recorded_at,actor_key';
const view=(r:Event)=>({id:r.event_id,zone:r.zone,version:r.version,priorHash:r.prior_hash,eventHash:r.event_hash,recordedAt:r.recorded_at});
/** Offset strings, unlabeled abbreviations, and POSIX Etc/GMT offsets are not property zones. */
export function validatePropertyTimeZone(value:string):string|null{
 if(value==='UTC')return 'UTC';
 if(value.length>80||!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(value)||value.startsWith('Etc/'))return null;
 try{
  const canonical=new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone;
  return canonical.includes('/')&&!canonical.startsWith('Etc/')?canonical:null;
 }catch{return null;}
}
export async function applyPropertyTimeZoneSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_unit_time_zone_events(
   tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
   unit_key varchar(36) NOT NULL,event_id uuid NOT NULL,zone text NOT NULL CHECK(char_length(zone) BETWEEN 3 AND 80),
   version integer NOT NULL CHECK(version>0),prior_hash text CHECK(prior_hash~'^[a-f0-9]{64}$'),
   event_hash text NOT NULL CHECK(event_hash~'^[a-f0-9]{64}$'),actor_key varchar(36) NOT NULL,
   recorded_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,unit_key,event_id),
   CONSTRAINT hoa_unit_time_zone_version_once UNIQUE(tenant_id,unit_key,version),
   CONSTRAINT hoa_unit_time_zone_hash_once UNIQUE(tenant_id,unit_key,event_hash),
   CONSTRAINT hoa_unit_time_zone_prior_fk FOREIGN KEY(tenant_id,unit_key,prior_hash)
    REFERENCES hoa_unit_time_zone_events(tenant_id,unit_key,event_hash),
   CONSTRAINT hoa_unit_time_zone_shape CHECK((version=1)=(prior_hash IS NULL))
 )`);
}
export async function verifyPropertyTimeZoneSchema(db:Query){
 const result=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint
 WHERE conrelid=to_regclass('hoa_unit_time_zone_events') AND convalidated AND conname IN
 ('hoa_unit_time_zone_events_pkey','hoa_unit_time_zone_version_once','hoa_unit_time_zone_hash_once',
 'hoa_unit_time_zone_prior_fk','hoa_unit_time_zone_shape','hoa_unit_time_zone_events_zone_check',
 'hoa_unit_time_zone_events_version_check','hoa_unit_time_zone_events_prior_hash_check',
 'hoa_unit_time_zone_events_event_hash_check','hoa_unit_time_zone_events_tenant_id_fkey')`);
 if(result.rows[0]?.total!==10)throw new Error('HOA managed unit time zone schema unavailable');
}
export function propertyTimeZoneService(pool:Pick<Pool,'connect'>){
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

 async function unit(db:Query,tenantId:string,id:string,lock:boolean){
  const result=await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2
   AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active'
   AND deleted_at IS NULL ${lock?'FOR UPDATE':'FOR SHARE'}`,[tenantId,id]);
  if(result.rowCount!==1)throw missing();
 }
 return {
  undeclaredOptions(actor:PropertyActor){
   return managed(actor,async db=>{
    const rows=await db.query<{id:string;version:number;propertyName:string;unitCode:string}>(`SELECT u.id,u.version,u.data->>'propertyName' AS "propertyName",u.data->>'unitCode' AS "unitCode"
      FROM module_workflow_items u WHERE u.tenant_id=$1 AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM hoa_unit_time_zone_events e WHERE e.tenant_id=u.tenant_id AND e.unit_key=u.id)
      ORDER BY u.data->>'propertyName',u.data->>'unitCode',u.id LIMIT 201`,[actor.tenantId]);
    return {tenantId:actor.tenantId,units:rows.rows.slice(0,200),more:rows.rows.length>200};
   });
  },
  initialBatch(actor:PropertyActor,batchId:string,input:{zone:string;entries:{unitId:string;unitVersion:number;eventId:string}[]},recover=false){
   return managed(actor,async db=>{
    const zone=validatePropertyTimeZone(input.zone),entries=[...input.entries].sort((a,b)=>a.unitId.localeCompare(b.unitId));
    if(!zone||entries.length<2||entries.length>50||new Set(entries.map(e=>e.unitId)).size!==entries.length||new Set(entries.map(e=>e.eventId)).size!==entries.length)throw conflict();
    const member=(await db.query<{id:string}>('SELECT id FROM tenant_users WHERE tenant_id=$1 AND user_id=$2 FOR SHARE',[actor.tenantId,actor.userId])).rows[0];if(!member)throw missing();
    const kind='private_hoa_initial_unit_zone_batch_v1',hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex'),commandDigest=hash([zone,entries]),
      h=hash([kind,actor.tenantId,actor.userId,member.id,batchId]),marker=h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[kind+':'+marker]);
    const old=(await db.query<{created_by_user_id:string;version:number;data:{commandDigest:string;receiptDigest:string;declarations:string}}>(`SELECT created_by_user_id,version,data FROM module_workflow_items WHERE tenant_id=$1 AND module_slug='hoa-property-management' AND item_type=$2 AND id=$3 AND status='recorded' AND deleted_at IS NULL FOR SHARE`,[actor.tenantId,kind,marker])).rows[0];
    if(old){
     const declarations=JSON.parse(old.data.declarations);
     if(old.created_by_user_id!==actor.userId||old.version!==1||old.data.commandDigest!==commandDigest||!Array.isArray(declarations)||hash(declarations)!==old.data.receiptDigest)throw conflict();
     return {created:false,batchId,zone,declarations};
    }
    if(recover)throw missing();
    // Match the ordinary single-unit writer's exact row lock, ordered by ID.
    for(const e of entries){
     const current=await db.query(`SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND version=$3 AND module_slug='hoa-property-management' AND item_type='industry_v1:unit' AND status='active' AND deleted_at IS NULL FOR UPDATE`,[actor.tenantId,e.unitId,e.unitVersion]);
     if(current.rowCount!==1)throw conflict();
     const prior=await db.query('SELECT 1 FROM hoa_unit_time_zone_events WHERE tenant_id=$1 AND unit_key=$2 LIMIT 1',[actor.tenantId,e.unitId]);if(prior.rowCount)throw conflict();
    }
    const declarations=[];
    for(const e of entries){
     const eventHash=hash(['hoa-unit-time-zone-v1',actor.tenantId,e.unitId,e.eventId,zone,1,null,actor.userId]);
     const inserted=(await db.query<Event>(`INSERT INTO hoa_unit_time_zone_events(tenant_id,unit_key,event_id,zone,version,prior_hash,event_hash,actor_key)
       VALUES($1,$2,$3,$4,1,NULL,$5,$6) RETURNING ${fields}`,[actor.tenantId,e.unitId,e.eventId,zone,eventHash,actor.userId])).rows[0];
     declarations.push({unitId:e.unitId,unitVersion:e.unitVersion,...view(inserted)});
    }
    const frozen=JSON.stringify(declarations);
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data) VALUES($1,$2,$3,'hoa-property-management',$4,'Reviewed initial unit zone declarations','recorded',$5::jsonb)`,
     [marker,actor.tenantId,actor.userId,kind,JSON.stringify({commandDigest,receiptDigest:hash(declarations),declarations:frozen})]);
    return {created:true,batchId,zone,declarations};
   });
  },
  read(actor:PropertyActor,id:string){
   return managed(actor,async db=>{
    await unit(db,actor.tenantId,id,false);
    const result=await db.query<Event>(`SELECT ${fields} FROM hoa_unit_time_zone_events
      WHERE tenant_id=$1 AND unit_key=$2 ORDER BY version DESC LIMIT 100`,[actor.tenantId,id]);
    return {current:result.rows[0]?view(result.rows[0]):null,history:result.rows.map(view)};
   });
  },
  record(actor:PropertyActor,id:string,eventId:string,zone:string,expectedPreviousHash:string|null){
   return managed(actor,async db=>{
    await unit(db,actor.tenantId,id,true);
    const validated=validatePropertyTimeZone(zone);
    if(!validated)throw conflict();
    const prior=(await db.query<Event>(`SELECT ${fields} FROM hoa_unit_time_zone_events
       WHERE tenant_id=$1 AND unit_key=$2 AND event_id=$3`,[actor.tenantId,id,eventId])).rows[0];
    if(prior){
     if(prior.actor_key!==actor.userId||prior.zone!==validated||prior.prior_hash!==expectedPreviousHash)throw conflict();
     return {created:false,receipt:view(prior)};
    }
    const latest=(await db.query<Event>(`SELECT ${fields} FROM hoa_unit_time_zone_events
      WHERE tenant_id=$1 AND unit_key=$2 ORDER BY version DESC LIMIT 1`,[actor.tenantId,id])).rows[0];
    if((latest?.event_hash??null)!==expectedPreviousHash||latest?.zone===validated)throw conflict();
    const version=(latest?.version??0)+1;
    const hash=createHash('sha256').update(JSON.stringify(['hoa-unit-time-zone-v1',actor.tenantId,id,eventId,
      validated,version,expectedPreviousHash,actor.userId])).digest('hex');
    const inserted=(await db.query<Event>(`INSERT INTO hoa_unit_time_zone_events
      (tenant_id,unit_key,event_id,zone,version,prior_hash,event_hash,actor_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${fields}`,[actor.tenantId,id,eventId,
      validated,version,expectedPreviousHash,hash,actor.userId])).rows[0];
    return {created:true,receipt:view(inserted)};
   });
  },
 };
}
