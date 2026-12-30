import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {validatePropertyTimeZone} from './property-time-zone.js';
type Query=Pick<PoolClient,'query'>;
type Source={job_id:string;unit_id:string;vendor_id:string;offerHash:string;holdHash:string;zone:string;zoneHash:string};
type Plan={id:string;revision:number;offer_hash:string;hold_hash:string;zone_hash:string;zone:string;local_start:string;local_end:string;
  start_at:Date;end_at:Date;prior_hash:string|null;proposal_hash:string;recorded_at:Date;actor_key:string};
type Ack={id:string;proposal_hash:string;ack_hash:string;recorded_at:Date;vendor_key:string};
const cancelKind='private_hoa_vendor_visit_cancel_v1';
type Cancel={jobId:string;proposalHash:string;revision:number;reason:string;requestId:string;actorId:string;vendorDeclined?:true};
const cancelDigest=(value:Cancel)=>createHash('sha256').update(JSON.stringify([value.jobId,value.proposalHash,value.revision,value.reason,value.requestId,value.actorId,...(value.vendorDeclined?['vendor-declined']:[])])).digest('hex');
const cancelId=(tenant:string,job:string,proposalHash:string)=>{const h=createHash('sha256').update(JSON.stringify([cancelKind,tenant,job,proposalHash])).digest('hex');return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);};
const ackFields='id,proposal_hash,ack_hash,recorded_at,vendor_key';
const ackView=(row:Ack)=>({id:row.id,proposalHash:row.proposal_hash,receiptHash:row.ack_hash,recordedAt:row.recorded_at});
type Input={offerHash:string;holdHash:string;zoneHash:string;priorHash:string|null;localStart:string;localEnd:string};
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
export class PropertyVisitOverlapError extends PropertyCaseError {constructor(readonly scope:'vendor'|'unit'='vendor'){super('HOA_CASE_CONFLICT');}}
const fields='id,revision,offer_hash,hold_hash,zone_hash,zone,local_start,local_end,start_at,end_at,prior_hash,proposal_hash,recorded_at,actor_key';
const view=(row:Plan)=>({id:row.id,revision:row.revision,offerHash:row.offer_hash,holdHash:row.hold_hash,zoneHash:row.zone_hash,
 zone:row.zone,localStart:row.local_start,localEnd:row.local_end,startAt:row.start_at,endAt:row.end_at,priorHash:row.prior_hash,
 proposalHash:row.proposal_hash,recordedAt:row.recorded_at,internalProposalOnly:true as const});
type Local={value:string;parts:number[];naive:number};
function parseLocal(value:string):Local|null{
 const match=/^(20\d\d)-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
 if(!match)return null;
 const parts=match.slice(1).map(Number);
 const [year,month,day,hour,minute]=parts;
 const naive=Date.UTC(year,month-1,day,hour,minute);
 const check=new Date(naive);
 if(check.toISOString().slice(0,16)!==value)return null;
 return {value,parts,naive};
}
/** Match against every minute-aligned instant that could realize a modern wall-clock minute.
 * Zero results is a gap; two is ambiguous (including 30-minute folds).
 */
export function resolvePropertyVisitLocal(value:string,zone:string):string|null{
 const local=parseLocal(value);
 if(!local)return null;
 let intl:Intl.DateTimeFormat;
 try{intl=new Intl.DateTimeFormat('en-US',{timeZone:zone,calendar:'gregory',numberingSystem:'latn',hourCycle:'h23',
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});}
 catch{return null;}
 let found:number|undefined;
 for(let offset=-14*60;offset<=14*60;offset++){
  const time=local.naive+offset*60000;
  const pieces=intl.formatToParts(time);
  const nums=['year','month','day','hour','minute','second'].map(k=>Number(pieces.find(part=>part.type===k)?.value));
  if(nums[5]!==0||local.parts.some((n,i)=>nums[i]!==n))continue;
  if(found!==undefined)return null;
  found=time;
 }
 return found===undefined?null:new Date(found).toISOString();
}

export async function applyPropertyVisitProposalSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_vendor_visit_proposals(
  tenant_id varchar(36) NOT NULL,job_id uuid NOT NULL,id uuid NOT NULL,revision integer NOT NULL CHECK(revision>0),
  offer_hash text NOT NULL,hold_hash text NOT NULL,zone_hash text NOT NULL,zone text NOT NULL,
  local_start text NOT NULL CHECK(char_length(local_start)=16),local_end text NOT NULL CHECK(char_length(local_end)=16),
  start_at timestamptz NOT NULL,end_at timestamptz NOT NULL,
  prior_hash text,proposal_hash text NOT NULL CHECK(proposal_hash~'^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),actor_key varchar(36) NOT NULL,
  PRIMARY KEY(tenant_id,job_id,id),
  CONSTRAINT hoa_vendor_proposal_rev UNIQUE(tenant_id,job_id,revision),
  CONSTRAINT hoa_vendor_proposal_digest UNIQUE(tenant_id,job_id,proposal_hash),
  CONSTRAINT hoa_vendor_proposal_prior FOREIGN KEY(tenant_id,job_id,prior_hash)
   REFERENCES hoa_vendor_visit_proposals(tenant_id,job_id,proposal_hash),
  CONSTRAINT hoa_vendor_proposal_hold FOREIGN KEY(tenant_id,job_id,offer_hash)
   REFERENCES hoa_vendor_visit_holds(tenant_id,job_id,offer_hash) ON DELETE CASCADE,
  CONSTRAINT hoa_vendor_proposal_window CHECK(end_at>start_at AND end_at-start_at<=interval '12 hours'),
  CONSTRAINT hoa_vendor_proposal_shape CHECK((revision=1)=(prior_hash IS NULL))
 )`);
}
export async function verifyPropertyVisitProposalSchema(db:Query){
 const r=await db.query<{total:number}>(`SELECT count(*)::int AS total FROM pg_constraint WHERE
 conrelid=to_regclass('hoa_vendor_visit_proposals') AND convalidated AND conname IN
 ('hoa_vendor_visit_proposals_pkey','hoa_vendor_proposal_rev','hoa_vendor_proposal_digest','hoa_vendor_proposal_prior',
  'hoa_vendor_proposal_hold','hoa_vendor_proposal_window','hoa_vendor_proposal_shape')`);
 if(r.rows[0]?.total!==7)throw new Error('HOA visit proposal schema unavailable');
}
export async function applyPropertyVisitAcknowledgmentSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_vendor_visit_acknowledgments(
  tenant_id varchar(36) NOT NULL,job_id uuid NOT NULL,id uuid NOT NULL,proposal_hash text NOT NULL,
  vendor_key varchar(36) NOT NULL,ack_hash text NOT NULL CHECK(ack_hash~'^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,job_id,id),
  CONSTRAINT hoa_vendor_visit_ack_once UNIQUE(tenant_id,job_id,proposal_hash),
  CONSTRAINT hoa_vendor_visit_ack_proposal FOREIGN KEY(tenant_id,job_id,proposal_hash)
   REFERENCES hoa_vendor_visit_proposals(tenant_id,job_id,proposal_hash) ON DELETE CASCADE
 )`);
}
export async function verifyPropertyVisitAcknowledgmentSchema(db:Query){
 // Name-only checks would admit renamed or manually recreated constraints with broader scope.
 const r=await db.query<{ready:boolean}>(`
 WITH rel AS (SELECT to_regclass('hoa_vendor_visit_acknowledgments') AS ack,
    to_regclass('hoa_vendor_visit_proposals') AS proposals),
 required(name,kind,source_columns) AS (VALUES
   ('hoa_vendor_visit_acknowledgments_pkey','p',ARRAY['tenant_id','job_id','id']::text[]),
   ('hoa_vendor_visit_ack_once','u',ARRAY['tenant_id','job_id','proposal_hash']::text[]),
   ('hoa_vendor_visit_ack_proposal','f',ARRAY['tenant_id','job_id','proposal_hash']::text[]),
   ('hoa_vendor_visit_acknowledgments_ack_hash_check','c',ARRAY['ack_hash']::text[]))
 SELECT rel.ack IS NOT NULL AND rel.proposals IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM required req LEFT JOIN pg_constraint c
     ON c.conrelid=rel.ack AND c.convalidated AND NOT c.condeferrable
     AND c.conname::text=req.name AND c.contype::text=req.kind
     AND ARRAY(SELECT att.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n,ord)
       JOIN pg_attribute att ON att.attrelid=rel.ack AND att.attnum=k.n AND NOT att.attisdropped ORDER BY k.ord)=req.source_columns
     AND (req.kind<>'f' OR (c.confrelid=rel.proposals AND c.confdeltype='c'
       AND ARRAY(SELECT att.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n,ord)
        JOIN pg_attribute att ON att.attrelid=rel.proposals AND att.attnum=k.n AND NOT att.attisdropped ORDER BY k.ord)=req.source_columns))
     AND (req.kind<>'c' OR pg_get_expr(c.conbin,c.conrelid)=$1)
   WHERE c.oid IS NULL
 ) AND NOT EXISTS(
   SELECT 1 FROM unnest(ARRAY['tenant_id','job_id','id','proposal_hash','vendor_key','ack_hash','recorded_at']) req(name)
   LEFT JOIN pg_attribute a ON a.attrelid=rel.ack AND a.attname::text=req.name AND a.attnotnull AND NOT a.attisdropped
   WHERE a.attnum IS NULL
 ) AS ready FROM rel`,["(ack_hash ~ '^[a-f0-9]{64}$'::text)"]);
 if(r.rows[0]?.ready!==true)throw new Error('HOA visit acknowledgment schema unavailable');
}
const sourceSQL=`
 SELECT w.job_id,w.vendor_id,w.unit_id,e.receipt_hash FROM hoa_vendor_work w
 JOIN module_workflow_items u ON u.id=w.unit_id AND u.tenant_id=w.tenant_id
   AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
 JOIN LATERAL(SELECT kind,vendor_key,receipt_hash FROM hoa_vendor_offer_events
   WHERE tenant_id=w.tenant_id AND job_id=w.job_id ORDER BY revision DESC LIMIT 1)e
   ON e.kind='acknowledged' AND e.vendor_key=w.vendor_id
 JOIN hoa_case_portal_principals p ON p.tenant_id=w.tenant_id AND p.user_id=w.vendor_id
 JOIN tenant_users m ON m.tenant_id=w.tenant_id AND m.user_id=w.vendor_id AND m.role='member'
 JOIN users usr ON usr.id=w.vendor_id AND usr.status='active' AND usr.deleted_at IS NULL
 WHERE w.tenant_id=$1 AND w.revoked_at IS NULL AND w.state='dispatched'
 AND NOT EXISTS(SELECT 1 FROM hoa_case_residents r WHERE r.tenant_id=w.tenant_id AND r.user_id=w.vendor_id AND r.active)
`;

export function propertyVisitProposalService(pool:Pick<Pool,'connect'>){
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

 async function workLock(db:Query,actor:PropertyActor,jobId:string){
  const result=await db.query<{unit_id:string|null}>('SELECT unit_id FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 FOR UPDATE',[actor.tenantId,jobId]);
  if(result.rowCount!==1)throw missing();
  const unitId=result.rows[0].unit_id;
  if(unitId)await db.query('SELECT id FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 FOR SHARE',[actor.tenantId,unitId]);
 }
 async function source(db:Query,actor:PropertyActor,jobId:string):Promise<Source|null>{
  const detail=(await db.query<Source>(`SELECT s.job_id,s.unit_id,s.vendor_id,s.receipt_hash AS "offerHash",
    h.hold_hash AS "holdHash",z.zone,z.event_hash AS "zoneHash"
    FROM (${sourceSQL} AND w.job_id=$2 FOR SHARE OF u,p,m,usr) s
    JOIN hoa_vendor_visit_holds h ON h.tenant_id=$1 AND h.job_id=s.job_id AND h.offer_hash=s.receipt_hash
    JOIN LATERAL(SELECT zone,event_hash FROM hoa_unit_time_zone_events
      WHERE tenant_id=$1 AND unit_key=s.unit_id ORDER BY version DESC LIMIT 1) z ON true
  `,[actor.tenantId,jobId])).rows[0];
  if(!detail||validatePropertyTimeZone(detail.zone)!==detail.zone)return null;
  const access=await resolveTenantModuleAccess(detail.vendor_id,actor.tenantId,propertyModuleSlug,{requireTenantGrants:true});
  if(!access.hasAccess||!['user','manager'].includes(access.accessLevel))return null;
  return detail;
 }
 // Current internal windows only; immutable history and invalidated offers/holds/zones never occupy a slot.
 // This projection is manager-only; no other job's instructions, resident or account identity is returned.
 const busySQL=`SELECT p.start_at AS "startAt",p.end_at AS "endAt",p.local_start AS "localStart",p.local_end AS "localEnd",p.zone
   FROM (${sourceSQL} AND w.job_id<>$2 AND w.vendor_id=$3) s
   JOIN hoa_vendor_visit_holds h ON h.tenant_id=$1 AND h.job_id=s.job_id AND h.offer_hash=s.receipt_hash
   JOIN LATERAL(SELECT zone,event_hash FROM hoa_unit_time_zone_events WHERE tenant_id=$1 AND unit_key=s.unit_id ORDER BY version DESC LIMIT 1) z ON true
   JOIN LATERAL(SELECT start_at,end_at,local_start,local_end,zone,offer_hash,hold_hash,zone_hash,proposal_hash FROM hoa_vendor_visit_proposals
    WHERE tenant_id=$1 AND job_id=s.job_id ORDER BY revision DESC LIMIT 1)p ON p.offer_hash=s.receipt_hash AND p.hold_hash=h.hold_hash AND p.zone_hash=z.event_hash AND p.zone=z.zone
   WHERE p.end_at>now() AND NOT EXISTS(SELECT 1 FROM module_workflow_items cancellation
     WHERE cancellation.tenant_id=$1 AND cancellation.module_slug='hoa-property-management' AND cancellation.item_type='private_hoa_vendor_visit_cancel_v1'
       AND cancellation.status='recorded' AND cancellation.deleted_at IS NULL AND cancellation.data->>'jobId'=s.job_id::text AND cancellation.data->>'proposalHash'=p.proposal_hash)`;
 const unitBusySQL=busySQL.replace('AND w.vendor_id=$3','AND w.unit_id=$3');
 const matches=(pin:Source,p:Plan)=>pin.offerHash===p.offer_hash&&pin.holdHash===p.hold_hash&&pin.zoneHash===p.zone_hash;
 async function cancellation(db:Query,tenant:string,jobId:string,plan:Plan){
  const id=cancelId(tenant,jobId,plan.proposal_hash);
  const row=(await db.query<{data:any;status:string;deleted_at:Date|null;created_by_user_id:string|null}>(`SELECT data,status,deleted_at,created_by_user_id FROM module_workflow_items
    WHERE tenant_id=$1 AND module_slug=$2 AND item_type=$3 AND id=$4`,[tenant,propertyModuleSlug,cancelKind,id])).rows[0];
  if(!row)return null;
  const d=row.data as Cancel&{digest:string};
  if(row.status!=='recorded'||row.deleted_at||d.jobId!==jobId||d.proposalHash!==plan.proposal_hash||d.revision!==plan.revision||
    d.actorId!==row.created_by_user_id||(d.vendorDeclined!==undefined&&d.vendorDeclined!==true)||typeof d.reason!=='string'||d.reason.length<8||typeof d.requestId!=='string'||!/^[a-f0-9-]{36}$/i.test(d.requestId)||d.digest!==cancelDigest(d))throw conflict();
  return {jobId:d.jobId,proposalHash:d.proposalHash,revision:d.revision,reason:d.reason,requestId:d.requestId,actorId:d.actorId,...(d.vendorDeclined?{vendorDeclined:true as const}:{})};
 }
 async function acknowledgment(db:Query,tenantId:string,jobId:string,proposalHash:string){
  return (await db.query<Ack>(`SELECT ${ackFields} FROM hoa_vendor_visit_acknowledgments
   WHERE tenant_id=$1 AND job_id=$2 AND proposal_hash=$3`,[tenantId,jobId,proposalHash])).rows[0]??null;
 }
 async function ownVisit<T>(actor:PropertyActor,jobId:string,op:(db:Query,pin:Source,plan:Plan|null)=>Promise<T>){
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   await workLock(db,actor,jobId);
   const pin=await source(db,actor,jobId);
   if(!pin||pin.vendor_id!==actor.userId)throw missing();
   const newest=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals
    WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC LIMIT 1`,[actor.tenantId,jobId])).rows[0];
   const result=await op(db,pin,newest&&matches(pin,newest)&&newest.start_at.getTime()>Date.now()&&!await cancellation(db,actor.tenantId,jobId,newest)?newest:null);
   await db.query('COMMIT');return result;
  }catch(error){await db.query('ROLLBACK');if((error as {code?:string})?.code==='23505')throw conflict();throw error;}
  finally{db.release();}
 }
 async function writeProposal(db:PoolClient,actor:PropertyActor,jobId:string,id:string,input:Input){
    await workLock(db,actor,jobId);
    const pin=await source(db,actor,jobId);
    if(!pin||pin.offerHash!==input.offerHash||pin.holdHash!==input.holdHash||pin.zoneHash!==input.zoneHash)throw conflict();
    const retry=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2 AND id=$3`,
      [actor.tenantId,jobId,id])).rows[0];
    if(retry){
      if(retry.actor_key!==actor.userId||!matches(pin,retry)||retry.prior_hash!==input.priorHash||retry.local_start!==input.localStart||
          retry.local_end!==input.localEnd)throw conflict();
      return {created:false,proposal:view(retry)};
    }
    const previous=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals
       WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC LIMIT 1`,[actor.tenantId,jobId])).rows[0];
    if((previous?.proposal_hash??null)!==input.priorHash)throw conflict();
    const start=resolvePropertyVisitLocal(input.localStart,pin.zone),end=resolvePropertyVisitLocal(input.localEnd,pin.zone);
    if(!start||!end)throw conflict();
    const first=Date.parse(start),last=Date.parse(end),now=Date.now();
    if(first<=now||first>now+180*86400000||last<=first||last-first>12*3600000)throw conflict();
    // Serialize competing internal coordination proposals on either the same
    // vendor or exact managed unit. Sorted advisory keys avoid lock inversion;
    // no other job details are locked or exposed.
    for(const key of ['hoa-visit-window/'+actor.tenantId+'/'+pin.vendor_id,'hoa-unit-window/'+actor.tenantId+'/'+pin.unit_id].sort())
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[key]);
    const overlaps=await db.query(busySQL+' AND p.start_at<$5::timestamptz AND p.end_at>$4::timestamptz LIMIT 1',[actor.tenantId,jobId,pin.vendor_id,start,end]);
    if(overlaps.rows.length)throw new PropertyVisitOverlapError();
    const unitOverlaps=await db.query(unitBusySQL+' AND p.start_at<$5::timestamptz AND p.end_at>$4::timestamptz LIMIT 1',[actor.tenantId,jobId,pin.unit_id,start,end]);
    if(unitOverlaps.rows.length)throw new PropertyVisitOverlapError('unit');
    const revision=(previous?.revision??0)+1;
    const digest=createHash('sha256').update(JSON.stringify(['hoa-internal-visit-proposal-v1',actor.tenantId,jobId,id,revision,input,
      pin.zone,start,end,actor.userId])).digest('hex');
    const written=(await db.query<Plan>(`INSERT INTO hoa_vendor_visit_proposals
     (tenant_id,job_id,id,revision,offer_hash,hold_hash,zone_hash,zone,local_start,local_end,start_at,end_at,prior_hash,proposal_hash,actor_key)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12::timestamptz,$13,$14,$15) RETURNING ${fields}`,
     [actor.tenantId,jobId,id,revision,pin.offerHash,pin.holdHash,pin.zoneHash,pin.zone,input.localStart,input.localEnd,
      start,end,input.priorHash,digest,actor.userId])).rows[0];
    return {created:true,proposal:view(written)};
 }
 return {
  /** Reuse the native work lock and exact source in a caller-owned transaction.
   * Caller independently verifies resident/manager authority; never project this raw pin to a resident. */
  async currentAcknowledgedVisit(db:PoolClient,actor:PropertyActor,jobId:string,observationOnly=false){
   try{await workLock(db,actor,jobId);}catch(e){if(e instanceof PropertyCaseError&&e.code==='HOA_CASE_NOT_FOUND')return null;throw e;}
   const pin=await source(db,actor,jobId);if(!pin)return null;
   const plan=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC LIMIT 1`,[actor.tenantId,jobId])).rows[0];
   if(!plan||!matches(pin,plan)||(!observationOnly&&plan.start_at.getTime()<=Date.now())||await cancellation(db,actor.tenantId,jobId,plan))return null;
   const ack=await acknowledgment(db,actor.tenantId,jobId,plan.proposal_hash);
   if(!ack||ack.vendor_key!==pin.vendor_id)return null;
   const input={offerHash:plan.offer_hash,holdHash:plan.hold_hash,zoneHash:plan.zone_hash,priorHash:plan.prior_hash,localStart:plan.local_start,localEnd:plan.local_end};
   const proof=createHash('sha256').update(JSON.stringify(['hoa-internal-visit-proposal-v1',actor.tenantId,jobId,plan.id,plan.revision,input,
    pin.zone,plan.start_at.toISOString(),plan.end_at.toISOString(),plan.actor_key])).digest('hex');
   const receipt=createHash('sha256').update(JSON.stringify(['hoa-visit-ack-v1',actor.tenantId,jobId,ack.id,plan.proposal_hash,pin.offerHash,pin.zoneHash,pin.vendor_id])).digest('hex');
   if(proof!==plan.proposal_hash||receipt!==ack.ack_hash||plan.zone!==pin.zone)return null;
   return {unitId:pin.unit_id,proposalHash:plan.proposal_hash,ackHash:ack.ack_hash,revision:plan.revision,
    localStart:plan.local_start,localEnd:plan.local_end,zone:plan.zone,startAt:plan.start_at.toISOString(),...(observationOnly?{endAt:plan.end_at.toISOString()}: {})};
  },
  /** Only a caller with separately verified transactional manager/resident authority may use this.
   * The native existing work lock, source, acknowledged predecessor and proposal writer are reused. */
  async proposeReviewedPreference(db:PoolClient,actor:PropertyActor,jobId:string,id:string,priorHash:string,ackHash:string,localStart:string,localEnd:string){
   if(!actor.manager)throw noManager();
   await workLock(db,actor,jobId);
   const pin=await source(db,actor,jobId);
   const prior=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC LIMIT 1`,[actor.tenantId,jobId])).rows[0];
   if(!pin||!prior||prior.proposal_hash!==priorHash||!matches(pin,prior)||await cancellation(db,actor.tenantId,jobId,prior))throw conflict();
   const ack=await acknowledgment(db,actor.tenantId,jobId,priorHash);
   if(!ack||ack.vendor_key!==pin.vendor_id||ack.ack_hash!==ackHash)throw conflict();
   return writeProposal(db,actor,jobId,id,{offerHash:pin.offerHash,holdHash:pin.holdHash,zoneHash:pin.zoneHash,priorHash,localStart,localEnd});
  },
  async readReviewedPreferenceReceipt(db:PoolClient,actor:PropertyActor,jobId:string,id:string){
   if(!actor.manager)throw noManager();
   await workLock(db,actor,jobId);
   const pin=await source(db,actor,jobId);
   const plan=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2 AND id=$3`,[actor.tenantId,jobId,id])).rows[0];
   if(!pin||!plan||!matches(pin,plan)||plan.actor_key!==actor.userId)throw missing();
   const input={offerHash:plan.offer_hash,holdHash:plan.hold_hash,zoneHash:plan.zone_hash,priorHash:plan.prior_hash,localStart:plan.local_start,localEnd:plan.local_end};
   const proof=createHash('sha256').update(JSON.stringify(['hoa-internal-visit-proposal-v1',actor.tenantId,jobId,plan.id,plan.revision,input,
    pin.zone,plan.start_at.toISOString(),plan.end_at.toISOString(),plan.actor_key])).digest('hex');
   if(proof!==plan.proposal_hash||plan.zone!==pin.zone)throw conflict();
   return view(plan);
  },
  vendorRead(actor:PropertyActor,jobId:string){
   return ownVisit(actor,jobId,async(db,pin,plan)=>{
    if(!plan)return {current:null,acknowledgment:null};
    const ack=await acknowledgment(db,actor.tenantId,jobId,plan.proposal_hash);
    if(ack&&ack.vendor_key!==pin.vendor_id)throw missing();
    return {current:{proposalHash:plan.proposal_hash,revision:plan.revision,zone:plan.zone,localStart:plan.local_start,localEnd:plan.local_end},
      acknowledgment:ack?ackView(ack):null};
   });
  },
  vendorAcknowledge(actor:PropertyActor,jobId:string,id:string,expectedHash:string){
   return ownVisit(actor,jobId,async(db,pin,plan)=>{
    if(!plan||plan.proposal_hash!==expectedHash)throw conflict();
    const old=await acknowledgment(db,actor.tenantId,jobId,expectedHash);
    if(old){
     if(old.vendor_key!==actor.userId||old.id!==id)throw conflict();
     return {created:false,acknowledgment:ackView(old)};
    }
    const receipt=createHash('sha256').update(JSON.stringify(['hoa-visit-ack-v1',actor.tenantId,jobId,id,expectedHash,
      pin.offerHash,pin.zoneHash,actor.userId])).digest('hex');
    const ack=(await db.query<Ack>(`INSERT INTO hoa_vendor_visit_acknowledgments(tenant_id,job_id,id,proposal_hash,vendor_key,ack_hash)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING ${ackFields}`,[actor.tenantId,jobId,id,expectedHash,actor.userId,receipt])).rows[0];
    return {created:true,acknowledgment:ackView(ack)};
   });
  },
  read(actor:PropertyActor,jobId:string,ackEnabled=false){
   return managed(actor,async db=>{
    await workLock(db,actor,jobId);
    const pin=await source(db,actor,jobId);
    const prior=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals
      WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC LIMIT 100`,[actor.tenantId,jobId])).rows;
    const latest=prior[0];
    const cancelled=latest?await cancellation(db,actor.tenantId,jobId,latest):null;
    const cancellationHistory=[];for(const plan of prior){const c=plan===latest?cancelled:await cancellation(db,actor.tenantId,jobId,plan);if(c)cancellationHistory.push({proposalHash:c.proposalHash,revision:c.revision,reason:c.reason,...(c.vendorDeclined?{vendorDeclined:true}:{})});}
    const receipts=ackEnabled?(await db.query<Ack>(`SELECT ${ackFields} FROM hoa_vendor_visit_acknowledgments
      WHERE tenant_id=$1 AND job_id=$2 ORDER BY recorded_at DESC,id LIMIT 100`,[actor.tenantId,jobId])).rows:[];
    const ack=pin&&latest&&!cancelled&&matches(pin,latest)?receipts.find(row=>row.proposal_hash===latest.proposal_hash&&row.vendor_key===pin.vendor_id):null;
    const busyWindows=pin?(await db.query<{startAt:Date;endAt:Date;localStart:string;localEnd:string;zone:string}>(busySQL+' ORDER BY p.start_at LIMIT 101',[actor.tenantId,jobId,pin.vendor_id])).rows:[];
    const unitWindows=pin?(await db.query<{startAt:Date;endAt:Date;localStart:string;localEnd:string;zone:string}>(unitBusySQL+' ORDER BY p.start_at LIMIT 101',[actor.tenantId,jobId,pin.unit_id])).rows:[];
    return {unitWindows:unitWindows.slice(0,100),unitWindowsTruncated:unitWindows.length>100,busyWindows:busyWindows.slice(0,100),busyWindowsTruncated:busyWindows.length>100,...(ackEnabled?{acknowledgment:ack?ackView(ack):null,acknowledgmentHistory:receipts.map(ackView)}:{}),source:pin?{offerHash:pin.offerHash,holdHash:pin.holdHash,zone:pin.zone,zoneHash:pin.zoneHash}:null,
      current:pin&&latest&&!cancelled&&matches(pin,latest)&&latest.end_at.getTime()>Date.now()?view(latest):null,
      ...(cancellationHistory.length?{cancellationHistory}:{}),
      priorHash:latest?.proposal_hash??null,history:prior.map(view)};
   });
  },
  vendorDecline(actor:PropertyActor,jobId:string,input:{proposalHash:string;revision:number;reason:string;requestId:string},recover=false){
   return ownVisit(actor,jobId,async(db,pin,current)=>{
    const plan=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2 AND proposal_hash=$3`,[actor.tenantId,jobId,input.proposalHash])).rows[0];
    if(!plan||plan.revision!==input.revision||!matches(pin,plan))throw conflict();
    const command:Cancel={jobId,proposalHash:input.proposalHash,revision:input.revision,reason:input.reason,requestId:input.requestId,actorId:actor.userId,vendorDeclined:true};
    const previous=await cancellation(db,actor.tenantId,jobId,plan);
    if(previous){if(cancelDigest(previous)!==cancelDigest(command))throw conflict();return {created:false,receipt:previous};}
    if(recover||!current||current.proposal_hash!==plan.proposal_hash)throw conflict();
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['hoa-visit-window/'+actor.tenantId+'/'+pin.vendor_id]);
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Private internal vendor window decline','recorded',$6::jsonb)`,
     [cancelId(actor.tenantId,jobId,plan.proposal_hash),actor.tenantId,actor.userId,propertyModuleSlug,cancelKind,JSON.stringify({...command,digest:cancelDigest(command)})]);
    return {created:true,receipt:command};
   });
  },
  cancel(actor:PropertyActor,jobId:string,input:{proposalHash:string;revision:number;reason:string;requestId:string},recover=false){
   return managed(actor,async db=>{
    await workLock(db,actor,jobId);
    const plan=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2 AND proposal_hash=$3`,[actor.tenantId,jobId,input.proposalHash])).rows[0];
    if(!plan||plan.revision!==input.revision)throw conflict();
    const command={jobId,proposalHash:input.proposalHash,revision:input.revision,reason:input.reason,requestId:input.requestId,actorId:actor.userId};
    const previous=await cancellation(db,actor.tenantId,jobId,plan);
    if(previous){if(cancelDigest(previous)!==cancelDigest(command))throw conflict();return {created:false,receipt:previous};}
    if(recover)throw conflict();
    const pin=await source(db,actor,jobId),latest=(await db.query<Plan>(`SELECT ${fields} FROM hoa_vendor_visit_proposals WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC LIMIT 1`,[actor.tenantId,jobId])).rows[0];
    if(!pin||!latest||latest.proposal_hash!==plan.proposal_hash||!matches(pin,plan)||plan.start_at.getTime()<=Date.now())throw conflict();
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['hoa-visit-window/'+actor.tenantId+'/'+pin.vendor_id]);
    await db.query(`INSERT INTO module_workflow_items(id,tenant_id,created_by_user_id,module_slug,item_type,title,status,data)
      VALUES($1,$2,$3,$4,$5,'Private internal vendor window cancellation','recorded',$6::jsonb)`,
    [cancelId(actor.tenantId,jobId,plan.proposal_hash),actor.tenantId,actor.userId,propertyModuleSlug,cancelKind,JSON.stringify({...command,digest:cancelDigest(command)})]);
    return {created:true,receipt:command};
   });
  },
  propose(actor:PropertyActor,jobId:string,id:string,input:Input){
   return managed(actor,db=>writeProposal(db,actor,jobId,id,input));
  },
 };
}
