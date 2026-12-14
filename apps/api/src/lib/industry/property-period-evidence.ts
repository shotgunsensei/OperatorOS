import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
type Query=Pick<PoolClient,'query'>;
type Pin={unitId:string;ownerAccountId:string;ownershipReceiptId:string};
type Source={date:string;cents:number;receipt:string;sourceDigest:string};
type Evidence={assessment:Source;vendor:Source};
type Packet={packet_id:string;period_start:string;period_end:string;assessment_id:string;vendor_id:string;
 sources:Evidence;proposal_hash:string;review_hash:string|null;authored_by:string;reviewed_by:string|null;authored_at:Date;reviewed_at:Date|null};
const fields='packet_id,period_start::text,period_end::text,assessment_id,vendor_id,sources,proposal_hash,review_hash,authored_by,reviewed_by,authored_at,reviewed_at';
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const missing=()=>new PropertyCaseError('HOA_CASE_NOT_FOUND');
const conflict=()=>new PropertyCaseError('HOA_CASE_CONFLICT');
const hash=(v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const evidenceKey=(e:Evidence)=>[e.assessment.date,e.assessment.cents,e.assessment.receipt,e.assessment.sourceDigest,
 e.vendor.date,e.vendor.cents,e.vendor.receipt,e.vendor.sourceDigest];
const view=(r:Packet)=>({id:r.packet_id,periodStart:r.period_start,periodEndBefore:r.period_end,
 evidence:r.sources,proposalHash:r.proposal_hash,reviewHash:r.review_hash,recordedAt:r.authored_at,reviewedAt:r.reviewed_at,
 onlySelectedEvidence:true as const,unverifiedCompleteBooks:true as const,noPostingOrBalances:true as const});
export function hoaEvidenceMonthBounds(month:string){
 if(!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month))return null;
 const [year,number]=month.split('-').map(Number);
 return {from:month+'-01',endBefore:new Date(Date.UTC(year,number,1)).toISOString().slice(0,10)};
}

export async function applyPropertyPeriodEvidenceSchema(db:Query){
 await db.query(`CREATE TABLE IF NOT EXISTS hoa_period_evidence_packets(
  tenant_id varchar(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,unit_key varchar(36) NOT NULL,packet_id uuid NOT NULL,
  period_start date NOT NULL,period_end date NOT NULL,assessment_id uuid NOT NULL,vendor_id uuid NOT NULL,
  sources jsonb NOT NULL CHECK(jsonb_typeof(sources)='object'),proposal_hash text NOT NULL CHECK(proposal_hash~'^[a-f0-9]{64}$'),
  authored_by varchar(36) NOT NULL,authored_at timestamptz NOT NULL DEFAULT now(),reviewed_by varchar(36),reviewed_at timestamptz,review_hash text,
  PRIMARY KEY(tenant_id,unit_key,packet_id),
  CONSTRAINT hoa_period_exact_sources_once UNIQUE(tenant_id,unit_key,period_start,assessment_id,vendor_id),
  CONSTRAINT hoa_period_assessment_fk FOREIGN KEY(tenant_id,assessment_id,unit_key)
    REFERENCES hoa_receivable_source_attestations(tenant_id,review_id,unit_key) ON DELETE CASCADE,
  CONSTRAINT hoa_period_vendor_fk FOREIGN KEY(tenant_id,vendor_id) REFERENCES hoa_vendor_historical_refs(tenant_id,evidence_id) ON DELETE CASCADE,
  CONSTRAINT hoa_period_month CHECK(period_start=date_trunc('month',period_start::timestamp)::date
    AND period_end=(period_start+interval '1 month')::date),
  CONSTRAINT hoa_period_review_shape CHECK((reviewed_by IS NULL AND reviewed_at IS NULL AND review_hash IS NULL) OR
    (reviewed_by IS NOT NULL AND reviewed_by<>authored_by AND reviewed_at IS NOT NULL AND review_hash IS NOT NULL AND review_hash~'^[a-f0-9]{64}$'))
 )`);
}
export async function verifyPropertyPeriodEvidenceSchema(db:Query){
 const r=await db.query<{n:number}>(`SELECT count(*)::int AS n FROM pg_constraint
  WHERE conrelid=to_regclass('hoa_period_evidence_packets') AND convalidated AND conname IN
  ('hoa_period_evidence_packets_pkey','hoa_period_exact_sources_once','hoa_period_assessment_fk',
    'hoa_period_vendor_fk','hoa_period_month','hoa_period_review_shape')`);
 if(r.rows[0]?.n!==6)throw new Error('HOA period evidence isolated schema unavailable');
}
export function propertyPeriodEvidenceService(pool:Pick<Pool,'connect'>){
  async function managed<T>(actor:PropertyActor,op:(db:PoolClient)=>Promise<T>){
    if(!actor.manager)throw noManager();
    const db=await pool.connect();
    try{
      await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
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
    }catch(error){await db.query('ROLLBACK');if((error as {code?:string}|null)?.code==='40001')throw conflict();throw error;}
    finally{db.release();}
  }

 type Assessment={owner_key:string;cents:number;effective_on:string;source_digest:string;receipt_hash:string;review_hash:string;
  reviewed_by:string;proposed_by:string;owner_receipt_id:string;inputs:Pin[];label:string;attestation_id:string;reference_token:string};
 type Vendor={review_id:string;source_digest:string;verify_hash:string;verification_note:string;amount_cents:number;occurred_on:string;
  invoice_cents:number;job_id:string;reference_code:string;quote_reference:string;quote_cents:number;invoice_reference:string;
  variance_reason:string|null;approved_at:Date;accepted_at:Date};
 async function assessmentSource(db:Query,actor:PropertyActor,unitId:string,assessmentId:string):Promise<Source>{
  const a=(await db.query<Assessment>(`
   SELECT a.owner_key,a.cents,a.effective_on::text,a.source_digest,a.receipt_hash,a.review_hash,a.reviewed_by,a.proposed_by,
    a.owner_receipt_id,a.attestation_id,a.reference_token,r.inputs,r.label
   FROM hoa_receivable_source_attestations a JOIN hoa_assessment_reviews r ON r.tenant_id=a.tenant_id AND r.review_id=a.review_id
   JOIN module_workflow_items u ON u.tenant_id=a.tenant_id AND u.id=a.unit_key AND u.module_slug='hoa-property-management'
     AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
   JOIN LATERAL(SELECT transfer_id,owner_user_id FROM hoa_unit_ownership_events
    WHERE tenant_id=a.tenant_id AND unit_key=a.unit_key AND effective_on<=a.effective_on ORDER BY effective_on DESC LIMIT 1) o
    ON o.transfer_id=a.owner_receipt_id AND o.owner_user_id=a.owner_key
   JOIN tenant_users through_member ON through_member.tenant_id=a.tenant_id AND through_member.user_id=a.owner_key
   JOIN users owner_user ON owner_user.id=a.owner_key AND owner_user.status='active' AND owner_user.deleted_at IS NULL
   WHERE a.tenant_id=$1 AND a.unit_key=$2 AND a.review_id=$3 AND a.review_hash IS NOT NULL AND a.reviewed_by IS NOT NULL
    AND a.reviewed_at IS NOT NULL AND r.state='approved' AND r.approved_at IS NOT NULL
    AND a.cents=r.cents_per_unit AND a.effective_on=r.effective_on
  `,[actor.tenantId,unitId,assessmentId])).rows[0];
  if(!a)throw missing();
  if(a.owner_key===actor.userId)throw noManager();
  const pins=a.inputs;
  if(!Array.isArray(pins)||!pins.length||pins.some(pin=>!pin||typeof pin.unitId!=='string'||typeof pin.ownerAccountId!=='string'||
    typeof pin.ownershipReceiptId!=='string')||!pins.some(pin=>pin.unitId===unitId&&pin.ownerAccountId===a.owner_key&&pin.ownershipReceiptId===a.owner_receipt_id))
    throw conflict();
  const sourceDigest=hash([assessmentId,a.effective_on,a.label,a.cents,pins.map(pin=>[pin.unitId,pin.ownerAccountId,pin.ownershipReceiptId])]);
  const baseReceipt=hash(['hoa-receivable-source-v1',actor.tenantId,assessmentId,unitId,a.attestation_id,sourceDigest,
   a.owner_receipt_id,a.owner_key,a.effective_on,a.cents,a.reference_token,a.proposed_by]);
  if(sourceDigest!==a.source_digest||baseReceipt!==a.receipt_hash||a.review_hash!==hash([
    'hoa-independent-receivable-review-v1',actor.tenantId,assessmentId,unitId,baseReceipt,a.reviewed_by]))throw conflict();
  return {date:a.effective_on,cents:a.cents,receipt:a.review_hash,sourceDigest};
 }
 async function vendorSource(db:Query,actor:PropertyActor,unitId:string,vendorId:string):Promise<Source>{
  const v=(await db.query<Vendor>(`
   SELECT h.review_id,h.source_digest,h.verification_hash AS verify_hash,h.verification_note,h.amount_cents,h.occurred_on::text,
     h.reference_code,r.job_id,r.quote_reference,r.quote_cents,r.invoice_reference,r.invoice_cents,r.variance_reason,r.approved_at,w.accepted_at
   FROM hoa_vendor_historical_refs h JOIN hoa_vendor_closeout_reviews r ON r.tenant_id=h.tenant_id AND r.review_id=h.review_id
   JOIN hoa_vendor_work w ON w.tenant_id=r.tenant_id AND w.job_id=r.job_id
   WHERE h.tenant_id=$1 AND w.unit_id=$2 AND h.evidence_id=$3 AND h.verified_at IS NOT NULL AND h.verification_hash IS NOT NULL
     AND h.verification_note IS NOT NULL AND h.verified_by IS NOT NULL AND r.approved_at IS NOT NULL
     AND r.invoice_reference IS NOT NULL AND r.invoice_at IS NOT NULL AND h.amount_cents=r.invoice_cents
     AND w.state='accepted' AND w.revoked_at IS NULL AND w.accepted_at IS NOT NULL AND w.proof IS NOT NULL AND w.vendor_id=r.vendor_key
  `,[actor.tenantId,unitId,vendorId])).rows[0];
  if(!v)throw missing();
  const vendorSource=hash([v.review_id,v.job_id,v.quote_reference,v.quote_cents,v.invoice_reference,v.invoice_cents,
    v.variance_reason,v.approved_at.toISOString(),v.accepted_at.toISOString()]);
  const vendorDigest=hash([vendorId,v.review_id,v.source_digest,v.reference_code,v.amount_cents,v.occurred_on]);
  if(v.source_digest!==vendorSource||v.verify_hash!==hash([vendorDigest,v.verification_note,'historical_evidence_verified']))throw conflict();
  return {date:v.occurred_on,cents:v.amount_cents,receipt:v.verify_hash,sourceDigest:vendorSource};
 }
 async function source(db:Query,actor:PropertyActor,unitId:string,assessmentId:string,vendorId:string):Promise<Evidence>{
  return {assessment:await assessmentSource(db,actor,unitId,assessmentId),vendor:await vendorSource(db,actor,unitId,vendorId)};
 }
 async function readPacket(db:Query,actor:PropertyActor,unitId:string,id:string,lock=false){
  return (await db.query<Packet>(`SELECT ${fields} FROM hoa_period_evidence_packets WHERE tenant_id=$1 AND unit_key=$2 AND packet_id=$3
    ${lock?'FOR UPDATE':''}`,[actor.tenantId,unitId,id])).rows[0];
 }
 function verifyPeriod(e:Evidence,from:string,endBefore:string){
  if([e.assessment.date,e.vendor.date].some(d=>d<from||d>=endBefore))throw conflict();
 }
 return {
  // Shared proof boundary for the isolated non-posting journal rehearsal.
  // Keep eligibility, both source checks, and the draft write in one transaction.
  withCurrentReviewedDraftBasis<T>(actor:PropertyActor,unitId:string,id:string,reviewHash:string,op:(db:PoolClient)=>Promise<T>){
   return managed(actor,async db=>{
    const r=await readPacket(db,actor,unitId,id,true);
    if(!r)throw missing();
    if(!r.review_hash||!r.reviewed_by||!r.reviewed_at||r.review_hash!==reviewHash||r.reviewed_by===r.authored_by)throw conflict();
    let current:Evidence;
    try{current=await source(db,actor,unitId,r.assessment_id,r.vendor_id);}
    catch(error){if(error instanceof PropertyCaseError&&error.code==='HOA_CASE_NOT_FOUND')throw conflict();throw error;}
    verifyPeriod(current,r.period_start,r.period_end);
    if(JSON.stringify(evidenceKey(current))!==JSON.stringify(evidenceKey(r.sources)))throw conflict();
    const proposal=hash(['hoa-period-evidence-v1',actor.tenantId,unitId,id,r.period_start,r.period_end,r.assessment_id,r.vendor_id,
     evidenceKey(current),r.authored_by]);
    if(proposal!==r.proposal_hash||r.review_hash!==hash(['hoa-period-evidence-independent-review-v1',actor.tenantId,unitId,id,proposal,r.reviewed_by]))
      throw conflict();
    return op(db);
   });
  },
  choices(actor:PropertyActor,unitId:string,assessmentId:string,month:string){
   return managed(actor,async db=>{
    const bounds=hoaEvidenceMonthBounds(month);
    if(!bounds)throw conflict();
    const clock=(await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0];
    if(!clock||bounds.endBefore>clock.today)throw conflict();
    // Authorize the exact reviewed owner designation first; never query vendor evidence before it.
    const assessment=await assessmentSource(db,actor,unitId,assessmentId);
    if(assessment.date<bounds.from||assessment.date>=bounds.endBefore)throw conflict();
    const viable=(await db.query<{id:string}>(`
      SELECT h.evidence_id AS id FROM hoa_vendor_historical_refs h
      JOIN hoa_vendor_closeout_reviews r ON r.tenant_id=h.tenant_id AND r.review_id=h.review_id
      JOIN hoa_vendor_work w ON w.tenant_id=r.tenant_id AND w.job_id=r.job_id
      WHERE h.tenant_id=$1 AND w.unit_id=$2 AND h.occurred_on >=$3::date AND h.occurred_on<$4::date
      AND h.verified_at IS NOT NULL AND h.verified_by IS NOT NULL AND h.verification_hash IS NOT NULL
      AND r.approved_at IS NOT NULL AND w.state='accepted' AND w.revoked_at IS NULL
      ORDER BY h.occurred_on,h.evidence_id LIMIT 26
    `,[actor.tenantId,unitId,bounds.from,bounds.endBefore])).rows;
    if(viable.length>25)throw conflict();
    const currentSources=new Map<string,Source>();
    const sources:Array<{id:string;date:string;cents:number;receipt:string}>=[];
    for(const item of viable){
      try{const v=await vendorSource(db,actor,unitId,item.id);currentSources.set(item.id,v);sources.push({id:item.id,date:v.date,cents:v.cents,receipt:v.receipt});}
      catch(error){if(!(error instanceof PropertyCaseError)||error.code==='HOA_MANAGER_REQUIRED')throw error;}
    }
    const packets=(await db.query<Packet>(`SELECT ${fields} FROM hoa_period_evidence_packets WHERE tenant_id=$1 AND unit_key=$2
       AND assessment_id=$3 AND period_start=$4::date ORDER BY authored_at DESC,packet_id LIMIT 26`,
      [actor.tenantId,unitId,assessmentId,bounds.from])).rows;
    if(packets.length>25)throw conflict();
    const unused=sources.filter(source=>!packets.some(packet=>packet.vendor_id===source.id));
    return {assessment,sources:unused,coverage:unused.length?'ready-to-record':sources.length?'already-in-packets':'no-current-verified-vendor',
      packets:packets.map(p=>{
        const vendor=currentSources.get(p.vendor_id);
        const current=vendor&&JSON.stringify(evidenceKey({assessment,vendor}))===JSON.stringify(evidenceKey(p.sources));
        return {id:p.packet_id,createdAt:p.authored_at,reviewedAt:p.reviewed_at,
          vendorDate:p.sources.vendor.date,vendorCents:p.sources.vendor.cents,
          reviewState:!current?'source-changed':p.review_hash?'reviewed':p.authored_by===actor.userId?'independent-manager-needed':'ready-for-review'};
      }),onlySelectedEvidence:true as const};
   });
  },
  read(actor:PropertyActor,unitId:string,id:string){
   return managed(actor,async db=>{
    const row=await readPacket(db,actor,unitId,id);
    if(!row)throw missing();
    // Deny the represented owner even after their formerly valid source becomes stale.
    const represented=(await db.query<{owner_key:string}>(`SELECT owner_key FROM hoa_receivable_source_attestations
      WHERE tenant_id=$1 AND unit_key=$2 AND review_id=$3`,[actor.tenantId,unitId,row.assessment_id])).rows[0];
    if(!represented)throw missing();
    if(represented.owner_key===actor.userId)throw noManager();
    let current=false;
    try{
      const pinned=await source(db,actor,unitId,row.assessment_id,row.vendor_id);
      current=JSON.stringify(evidenceKey(pinned))===JSON.stringify(evidenceKey(row.sources));
    }catch(error){if(!(error instanceof PropertyCaseError)||error.code==='HOA_MANAGER_REQUIRED')throw error;}
    return {...view(row),sourceCurrent:current,vendorSourceId:current?row.vendor_id:null,
      canReview:current&&!row.review_hash&&row.authored_by!==actor.userId};
   });
  },
  propose(actor:PropertyActor,unitId:string,id:string,month:string,assessmentId:string,vendorId:string,assessmentSeal:string,vendorSeal:string){
   return managed(actor,async db=>{
    const bounds=hoaEvidenceMonthBounds(month);
    if(!bounds)throw conflict();
    const clock=(await db.query<{today:string}>(`SELECT ((now() AT TIME ZONE 'UTC')::date)::text AS today`)).rows[0];
    if(!clock||bounds.endBefore>clock.today)throw conflict();
    const pinned=await source(db,actor,unitId,assessmentId,vendorId);
    verifyPeriod(pinned,bounds.from,bounds.endBefore);
    if(pinned.assessment.receipt!==assessmentSeal||pinned.vendor.receipt!==vendorSeal)throw conflict();
    const proposed=hash(['hoa-period-evidence-v1',actor.tenantId,unitId,id,bounds.from,bounds.endBefore,assessmentId,vendorId,
     evidenceKey(pinned),actor.userId]);
    const prior=await readPacket(db,actor,unitId,id);
    if(prior){
     if(prior.authored_by!==actor.userId||prior.proposal_hash!==proposed)throw conflict();
     return {created:false,packet:view(prior)};
    }
    const packet=(await db.query<Packet>(`INSERT INTO hoa_period_evidence_packets
      (tenant_id,unit_key,packet_id,period_start,period_end,assessment_id,vendor_id,sources,proposal_hash,authored_by)
      VALUES($1,$2,$3,$4::date,$5::date,$6,$7,$8::jsonb,$9,$10) ON CONFLICT DO NOTHING RETURNING ${fields}`,
     [actor.tenantId,unitId,id,bounds.from,bounds.endBefore,assessmentId,vendorId,JSON.stringify(pinned),proposed,actor.userId])).rows[0];
    if(!packet)throw conflict();
    return {created:true,packet:view(packet)};
   });
  },
  approve(actor:PropertyActor,unitId:string,id:string,proposalHash:string){
   return managed(actor,async db=>{
    const packet=await readPacket(db,actor,unitId,id,true);
    if(!packet)throw missing();
    if(packet.authored_by===actor.userId)throw noManager();
    if(packet.proposal_hash!==proposalHash)throw conflict();
    const pinned=await source(db,actor,unitId,packet.assessment_id,packet.vendor_id);
    verifyPeriod(pinned,packet.period_start,packet.period_end);
    if(JSON.stringify(evidenceKey(pinned))!==JSON.stringify(evidenceKey(packet.sources)))throw conflict();
    if(packet.review_hash){
     if(packet.reviewed_by!==actor.userId)throw conflict();
     return view(packet);
    }
    const receipt=hash(['hoa-period-evidence-independent-review-v1',actor.tenantId,unitId,id,proposalHash,actor.userId]);
    const signed=(await db.query<Packet>(`UPDATE hoa_period_evidence_packets SET reviewed_by=$4,reviewed_at=now(),review_hash=$5
      WHERE tenant_id=$1 AND unit_key=$2 AND packet_id=$3 AND reviewed_at IS NULL RETURNING ${fields}`,
      [actor.tenantId,unitId,id,actor.userId,receipt])).rows[0];
    if(!signed)throw conflict();
    return view(signed);
   });
  },
 };
}
