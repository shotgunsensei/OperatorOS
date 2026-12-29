import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly,propertyModuleSlug} from './property-case-fence.js';
import {resolveTenantModuleAccess} from '../tenant-entitlements.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {vendorProgressExists} from './property-vendor-progress.js';
import {assertVendorRoutingOpen,heldVendorIds} from './property-vendor-routing-hold.js';

type Query=Pick<PoolClient,'query'>;
type Work={job_id:string;unit_id:string|null;vendor_id:string|null;instructions:string;state:'dispatched'|'proof_submitted'|'accepted';
  dispatched_at:Date;revoked_at:Date|null;revoked_by:string|null};
type Event={event_id:string;revision:number;kind:'acknowledged'|'declined'|'reassigned';actor_key:string;vendor_key:string;
  next_vendor_key:string|null;reason:string|null;input_digest:string;receipt_hash:string;recorded_at:Date};
type Response={revision:number;offerDigest:string;decision:'acknowledged'|'declined';reason:string|null};
type Reassign={revision:number;nextVendorId:string;reason:string}&({declineHash:string}|{activeOfferDigest:string});
const workFields='job_id,unit_id,vendor_id,instructions,state,dispatched_at,revoked_at,revoked_by';
const eventFields='event_id,revision,kind,actor_key,vendor_key,next_vendor_key,reason,input_digest,receipt_hash,recorded_at';
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const hash=(items:unknown[])=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const offerDigest=(r:Work,e:Event|null)=>hash([r.job_id,r.unit_id,r.vendor_id,r.instructions,r.dispatched_at.toISOString(),e?.revision??0,e?.receipt_hash??null]);
const receipt=(r:Work,e:Event)=>({jobId:r.job_id,eventId:e.event_id,revision:e.revision,kind:e.kind,receiptHash:e.receipt_hash,recordedAt:e.recorded_at});
const managedEvent=(r:Work,e:Event)=>({...receipt(r,e),vendorId:e.vendor_key,nextVendorId:e.next_vendor_key,reason:e.reason});
const wasDeclined=(r:Work,e:Event|null)=>Boolean(e?.kind==='declined'&&r.vendor_id===e.vendor_key&&r.revoked_by===e.vendor_key
  &&r.revoked_at?.getTime()===e.recorded_at.getTime()&&r.state==='dispatched');
export async function applyPropertyVendorOfferSchema(db:Query){
  await db.query(`
    CREATE TABLE IF NOT EXISTS hoa_vendor_offer_events(
      tenant_id varchar(36) NOT NULL,
      job_id uuid NOT NULL,
      event_id uuid NOT NULL,
      revision integer NOT NULL CHECK(revision BETWEEN 1 AND 100),
      kind text NOT NULL,
      actor_key varchar(36) NOT NULL,
      vendor_key varchar(36) NOT NULL,
      next_vendor_key varchar(36),
      reason text,
      input_digest varchar(64) NOT NULL CHECK(input_digest ~ '^[a-f0-9]{64}$'),
      receipt_hash varchar(64) NOT NULL CHECK(receipt_hash ~ '^[a-f0-9]{64}$'),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(tenant_id,job_id,event_id),
      CONSTRAINT hoa_vendor_offer_revision_once UNIQUE(tenant_id,job_id,revision),
      CONSTRAINT hoa_vendor_offer_work_fk FOREIGN KEY(tenant_id,job_id) REFERENCES hoa_vendor_work(tenant_id,job_id) ON DELETE CASCADE,
      CONSTRAINT hoa_vendor_offer_shape CHECK(
        (kind='acknowledged' AND actor_key=vendor_key AND next_vendor_key IS NULL AND reason IS NULL)
        OR (kind='declined' AND actor_key=vendor_key AND next_vendor_key IS NULL AND reason IS NOT NULL AND char_length(reason) BETWEEN 5 AND 400)
        OR (kind='reassigned' AND actor_key<>vendor_key AND next_vendor_key IS NOT NULL AND next_vendor_key<>vendor_key
          AND reason IS NOT NULL AND char_length(reason) BETWEEN 5 AND 400))
    );
  `);
}
export async function verifyPropertyVendorOfferSchema(db:Query){
  const result=await db.query<{ready:boolean}>(`
    SELECT NOT EXISTS(
      SELECT 1 FROM (VALUES ('hoa_vendor_offer_events_pkey','p',NULL),('hoa_vendor_offer_revision_once','u',NULL),
        ('hoa_vendor_offer_work_fk','f','c'),('hoa_vendor_offer_shape','c',NULL),
        ('hoa_vendor_offer_events_input_digest_check','c',NULL),('hoa_vendor_offer_events_receipt_hash_check','c',NULL)
      ) AS required(name,kind,del) LEFT JOIN pg_constraint c ON c.conrelid=to_regclass('hoa_vendor_offer_events') AND c.convalidated
        AND c.conname=required.name AND c.contype::text=required.kind AND (required.del IS NULL OR c.confdeltype::text=required.del)
      WHERE c.oid IS NULL
    ) AS ready
  `);
  if(!result.rows[0]?.ready)throw new Error('Database release verification failed: HOA vendor response evidence schema incomplete');
}
export function propertyVendorOfferService(pool:Pick<Pool,'connect'>){
  async function membership(db:Query,tenant:string,user:string){
    const rows=await db.query<{role:string}>(`
      SELECT m.role FROM tenant_users m JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
      WHERE m.tenant_id=$1 AND m.user_id=$2 FOR SHARE OF m,u
    `,[tenant,user]);
    return rows.rows[0]?.role??null;
  }
  async function hasVendorWriteGrant(tenant:string,user:string){
    const grant=await resolveTenantModuleAccess(user,tenant,propertyModuleSlug,{requireTenantGrants:true});
    return grant.hasAccess&&(grant.accessLevel==='manager'||grant.accessLevel==='user');
  }
  async function vendor(db:Query,tenant:string,user:string){
    if(await membership(db,tenant,user)!=='member'||!await isPropertyPortalOnly(db,tenant,user))return false;
    const resident=await db.query(`
      SELECT 1 FROM hoa_case_residents WHERE tenant_id=$1 AND user_id=$2 AND active LIMIT 1 FOR SHARE
    `,[tenant,user]);
    return !resident.rows.length&&await hasVendorWriteGrant(tenant,user);
  }
  async function asActor<T>(actor:PropertyActor,lane:'manager'|'vendor',op:(db:PoolClient)=>Promise<T>){
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      if(lane==='manager'){
        const role=await membership(db,actor.tenantId,actor.userId);
        if(!actor.manager||!role||role==='viewer'||await isPropertyPortalOnly(db,actor.tenantId,actor.userId))throw noManager();
        if(!['owner','admin'].includes(role)){
          const grant=await db.query(`SELECT a.id FROM tenant_user_module_access a JOIN modules mod ON mod.id=a.module_id
            WHERE a.tenant_id=$1 AND a.user_id=$2 AND a.access_level IN ('manager','module_admin')
            AND mod.slug='hoa-property-management' AND mod.archived_at IS NULL FOR SHARE OF a`,[actor.tenantId,actor.userId]);
          if(!grant.rows.length)throw noManager();
        }
      }else if(!await vendor(db,actor.tenantId,actor.userId))throw missing();
      const result=await op(db);await db.query('COMMIT');return result;
    }catch(error){await db.query('ROLLBACK');throw error;}
    finally{db.release();}
  }
  async function work(db:Query,tenant:string,id:string,lock=false){
    const result=await db.query<Work>(`
      SELECT ${workFields} FROM hoa_vendor_work WHERE tenant_id=$1 AND job_id=$2 ${lock?'FOR UPDATE':''}
    `,[tenant,id]);
    if(!result.rows[0])throw missing();
    return result.rows[0];
  }
  async function liveUnit(db:Query,tenant:string,id:string|null){
    if(!id)throw conflict();
    const result=await db.query(`
      SELECT 1 FROM module_workflow_items WHERE tenant_id=$1 AND id=$2 AND module_slug='hoa-property-management'
      AND item_type='industry_v1:unit' AND deleted_at IS NULL AND status='active' FOR SHARE
    `,[tenant,id]);
    if(!result.rows.length)throw conflict();
  }
  async function hasQuote(db:Query,tenant:string,id:string){
    return (await db.query('SELECT 1 FROM hoa_vendor_closeout_reviews WHERE tenant_id=$1 AND job_id=$2',[tenant,id])).rows.length>0;
  }
  const activeOffer=(r:Work,e:Event|null)=>r.state==='dispatched'&&!r.revoked_at&&!!r.vendor_id&&
    (!e||e.kind==='acknowledged'&&e.vendor_key===r.vendor_id||e.kind==='reassigned'&&e.next_vendor_key===r.vendor_id);
  const activeDigest=(r:Work,e:Event|null)=>hash(['hoa-manager-live-reassignment-v1',offerDigest(r,e),r.state,r.revoked_at]);
  async function last(db:Query,tenant:string,id:string){
    const rows=await db.query<Event>(`
      SELECT ${eventFields} FROM hoa_vendor_offer_events WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC LIMIT 1
    `,[tenant,id]);
    return rows.rows[0]??null;
  }
  async function prior(db:Query,tenant:string,id:string,key:string){
    const rows=await db.query<Event>(`
      SELECT ${eventFields} FROM hoa_vendor_offer_events WHERE tenant_id=$1 AND job_id=$2 AND event_id=$3
    `,[tenant,id,key]);
    return rows.rows[0]??null;
  }
  async function append(db:Query,actor:PropertyActor,r:Work,key:string,revision:number,kind:Event['kind'],next:string|null,reason:string|null,inputDigest:string){
    const result=await db.query<Event>(`
      INSERT INTO hoa_vendor_offer_events(tenant_id,job_id,event_id,revision,kind,actor_key,vendor_key,next_vendor_key,reason,input_digest,receipt_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${eventFields}
    `,[actor.tenantId,r.job_id,key,revision,kind,actor.userId,r.vendor_id,next,reason,inputDigest,
      hash([r.job_id,key,revision,kind,r.vendor_id,next,inputDigest])]);
    return result.rows[0];
  }
  return{
    access(actor:PropertyActor,lane:'manager'|'vendor'){return asActor(actor,lane,async()=>({enabled:true as const}));},
    offers(actor:PropertyActor){
      return asActor(actor,'vendor',async db=>{
        const result=await db.query<Work>(`
          SELECT w.job_id,w.unit_id,w.vendor_id,w.instructions,w.state,w.dispatched_at,w.revoked_at,w.revoked_by
          FROM hoa_vendor_work w JOIN module_workflow_items u ON u.id=w.unit_id AND u.tenant_id=w.tenant_id
          AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.deleted_at IS NULL AND u.status='active'
          WHERE w.tenant_id=$1 AND w.vendor_id=$2 AND w.revoked_at IS NULL AND w.state='dispatched'
          ORDER BY w.dispatched_at DESC,w.job_id LIMIT 80
        `,[actor.tenantId,actor.userId]);
        const offers=[];
        for(const r of result.rows){
          const current=await last(db,actor.tenantId,r.job_id);
          if(current?.vendor_key===actor.userId&&current.kind==='acknowledged'){
            offers.push({id:r.job_id,instructions:r.instructions,canRespond:false,receipt:receipt(r,current)});
          }else if(!current||current.kind==='reassigned'&&current.next_vendor_key===actor.userId){
            offers.push({id:r.job_id,instructions:r.instructions,canRespond:true,revision:current?.revision??0,digest:offerDigest(r,current),...(await vendorProgressExists(db,actor.tenantId,r.job_id)?{progressObserved:true}:{})});
          }
        }
        return {offers};
      });
    },
    management(actor:PropertyActor){
      return asActor(actor,'manager',async db=>{
        const jobs=await db.query<Work & {offer_status:string}>(`
          SELECT w.job_id,w.unit_id,w.vendor_id,w.instructions,w.state,w.dispatched_at,w.revoked_at,w.revoked_by,
            CASE WHEN e.kind='declined' THEN 'declined' WHEN e.kind='acknowledged' THEN 'acknowledged'
              WHEN e.kind='reassigned' THEN 'reassigned' ELSE 'offered' END AS offer_status
          FROM hoa_vendor_work w LEFT JOIN LATERAL(SELECT kind FROM hoa_vendor_offer_events
            WHERE tenant_id=w.tenant_id AND job_id=w.job_id ORDER BY revision DESC LIMIT 1)e ON true
          WHERE w.tenant_id=$1 AND (w.state='dispatched' OR e.kind IS NOT NULL)
          ORDER BY (e.kind IS DISTINCT FROM 'declined'),w.dispatched_at DESC,w.job_id LIMIT 100
        `,[actor.tenantId]);
        const officers=await db.query<{id:string;name:string}>(`
          SELECT u.id,u.name FROM hoa_case_portal_principals p JOIN tenant_users m ON m.tenant_id=p.tenant_id AND m.user_id=p.user_id
          JOIN users u ON u.id=m.user_id AND u.status='active' AND u.deleted_at IS NULL
          WHERE p.tenant_id=$1 AND m.role='member' AND NOT EXISTS(SELECT 1 FROM hoa_case_residents r WHERE r.tenant_id=p.tenant_id AND r.user_id=u.id AND r.active)
          ORDER BY u.name,u.id LIMIT 100
        `,[actor.tenantId]);
        // Never offer a portal principal as a replacement based on the fence alone.
        // Use the canonical tenant grant decision (deny, seat caps, and licensing included).
        const vendors:typeof officers.rows=[];
        for(let start=0;start<officers.rows.length;start+=6){
          const batch=officers.rows.slice(start,start+6);
          const grants=await Promise.all(batch.map(({id})=>hasVendorWriteGrant(actor.tenantId,id)));
          vendors.push(...batch.filter((_,index)=>grants[index]));
        }
        const held=new Set(await heldVendorIds(db,actor.tenantId,vendors.map(v=>v.id)));
        return {jobs:jobs.rows.map(r=>({id:r.job_id,offerStatus:r.offer_status,state:r.state})),vendors:vendors.filter(v=>!held.has(v.id))};
      });
    },
    detail(actor:PropertyActor,id:string){
      return asActor(actor,'manager',async db=>{
        const r=await work(db,actor.tenantId,id);
        const history=await db.query<Event>(`
          SELECT ${eventFields} FROM hoa_vendor_offer_events WHERE tenant_id=$1 AND job_id=$2 ORDER BY revision DESC
        `,[actor.tenantId,id]);
        const current=history.rows[0]??null;
        const quoted=await hasQuote(db,actor.tenantId,id);
        const workObserved=await vendorProgressExists(db,actor.tenantId,id);
        const eligible=!quoted&&!workObserved&&(current?.revision??0)<100;
        return {id:r.job_id,vendorId:r.vendor_id,instructions:r.instructions,state:r.state,history:history.rows.map(e=>managedEvent(r,e)),
          canReassign:eligible&&wasDeclined(r,current),revision:current?.revision??0,declineHash:eligible&&wasDeclined(r,current)?current?.receipt_hash:null,
          activeReassignDigest:eligible&&activeOffer(r,current)?activeDigest(r,current):null,
          reassignmentBlockedByQuote:quoted&&r.state==='dispatched',...(workObserved?{reassignmentBlockedByProgress:true}:{})};
      });
    },
    respond(actor:PropertyActor,id:string,key:string,input:Response){
      return asActor(actor,'vendor',async db=>{
        const r=await work(db,actor.tenantId,id,true);
        const inputDigest=hash([input.revision,input.offerDigest,input.decision,input.reason]);
        if(r.vendor_id!==actor.userId)throw missing();
        await liveUnit(db,actor.tenantId,r.unit_id);
        const current=await last(db,actor.tenantId,id);
        const before=await prior(db,actor.tenantId,id,key);
        if(before){
          const stillCurrent=current?.event_id===before.event_id
            &&(before.kind==='declined'?wasDeclined(r,before):!r.revoked_at);
          if(!stillCurrent||before.actor_key!==actor.userId||before.kind!==input.decision||before.input_digest!==inputDigest)throw missing();
          return {created:false,receipt:receipt(r,before)};
        }
        if(r.revoked_at||r.state!=='dispatched')throw missing();
        if((current!==null&&(current.kind!=='reassigned'||current.next_vendor_key!==actor.userId))||
          input.revision!==(current?.revision??0)||input.offerDigest!==offerDigest(r,current)||input.revision>=100)throw conflict();
        if(input.decision==='declined'&&await vendorProgressExists(db,actor.tenantId,id))throw conflict();
        const event=await append(db,actor,r,key,input.revision+1,input.decision,null,input.reason,inputDigest);
        if(input.decision==='declined'){
          // Existing assignment/proof/portal visibility routes already treat revoked_at as inaccessible.
          await db.query(`
            UPDATE hoa_vendor_work SET revoked_at=now(),revoked_by=$3 WHERE tenant_id=$1 AND job_id=$2
          `,[actor.tenantId,id,actor.userId]);
        }
        return {created:true,receipt:receipt(r,event)};
      });
    },
    reassign(actor:PropertyActor,id:string,key:string,input:Reassign){
      return asActor(actor,'manager',async db=>{
        const r=await work(db,actor.tenantId,id,true);
        const inputDigest='declineHash' in input
          ?hash([input.revision,input.declineHash,input.nextVendorId,input.reason])
          :hash(['manager-live-reassignment-v1',input.revision,input.activeOfferDigest,input.nextVendorId,input.reason]);
        const before=await prior(db,actor.tenantId,id,key);
        if(before){
          if(before.actor_key!==actor.userId||before.kind!=='reassigned'||before.input_digest!==inputDigest)throw conflict();
          return {created:false,receipt:managedEvent(r,before)};
        }
        const current=await last(db,actor.tenantId,id);
        const matches='declineHash' in input
          ?!!current&&wasDeclined(r,current)&&current.receipt_hash===input.declineHash
          :activeOffer(r,current)&&activeDigest(r,current)===input.activeOfferDigest;
        if(!matches||(current?.revision??0)!==input.revision||input.revision>=100||input.nextVendorId===r.vendor_id
          ||await hasQuote(db,actor.tenantId,id)||await vendorProgressExists(db,actor.tenantId,id)||!await vendor(db,actor.tenantId,input.nextVendorId))throw conflict();
        await liveUnit(db,actor.tenantId,r.unit_id);
        await assertVendorRoutingOpen(db,actor.tenantId,input.nextVendorId);
        const event=await append(db,actor,r,key,input.revision+1,'reassigned',input.nextVendorId,input.reason,inputDigest);
        await db.query(`
          UPDATE hoa_vendor_work SET vendor_id=$3,revoked_at=NULL,revoked_by=NULL WHERE tenant_id=$1 AND job_id=$2
        `,[actor.tenantId,id,input.nextVendorId]);
        return {created:true,receipt:managedEvent(r,event)};
      });
    },
  };
}
