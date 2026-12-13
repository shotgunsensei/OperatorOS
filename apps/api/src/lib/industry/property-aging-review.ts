import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {isPropertyPortalOnly} from './property-case-fence.js';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyPolicyRecordsService} from './property-policy-records.js';
import {propertyReceivableReviewService} from './property-receivable-review.js';
type Policy={digest:string;revision:number;cutoffDays:number};
type Evidence={effectiveOn:string;cents:number;reviewHash:string;reviewedOn:string};
const noManager=()=>new PropertyCaseError('HOA_MANAGER_REQUIRED');
const dayMs=86400000;
const utc=(d:string)=>Date.parse(d+'T00:00:00Z');
export function propertyPolicyCutoff(note:string):number|null{
 const match=/^aging-review-cutoff-days=([1-9]\d{0,2})$/.exec(note);
 if(!match)return null;
 const days=Number(match[1]);
 return days<=365?days:null;
}
export function agingEvidenceView(asOf:string,policy:Policy,evidence:Evidence|null){
 const eligible=evidence&&evidence.effectiveOn<=asOf&&evidence.reviewedOn<=asOf;
 const age=eligible?(utc(asOf)-utc(evidence.effectiveOn))/dayMs:null;
 return {asOf,policy,reviewOnly:true as const,
   position:'unresolved' as const,
   assessmentEvidence:eligible?{effectiveOn:evidence.effectiveOn,sourceCents:evidence.cents,reviewHash:evidence.reviewHash,
      ageDays:age,cutoffBand:age!==null&&age>=policy.cutoffDays?'at-or-beyond-reference-cutoff' as const:'before-reference-cutoff' as const}:null,
   evidenceCoverage:{unresolved:'No certified opening or complete period history',partial:'No verified partial paid evidence',
     returned:'No signed return/reversal coverage',waived:'No authorized waiver evidence'},
   noBalanceOrRecipientDetermined:true as const};
}

export function propertyAgingReviewService(pool:Pick<Pool,'connect'>){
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
 const policies=propertyPolicyRecordsService(pool);
 const receivables=propertyReceivableReviewService(pool);
 return {
  assessmentChoices(actor:PropertyActor){
   return managed(actor,async db=>{
    const result=await db.query<{id:string;label:string;effectiveOn:string}>(`
     SELECT r.review_id AS id,r.label,r.effective_on::text AS "effectiveOn" FROM hoa_assessment_reviews r
     WHERE r.tenant_id=$1 AND r.state='approved' AND r.approved_at IS NOT NULL AND EXISTS(
       SELECT 1 FROM hoa_receivable_source_attestations a
       JOIN module_workflow_items u ON u.id=a.unit_key AND u.tenant_id=a.tenant_id
        AND u.module_slug='hoa-property-management' AND u.item_type='industry_v1:unit' AND u.status='active' AND u.deleted_at IS NULL
       JOIN LATERAL(SELECT owner_user_id,transfer_id FROM hoa_unit_ownership_events
         WHERE tenant_id=a.tenant_id AND unit_key=a.unit_key AND effective_on<=r.effective_on
         ORDER BY effective_on DESC LIMIT 1) pin
        ON pin.transfer_id=a.owner_receipt_id AND pin.owner_user_id=a.owner_key
       JOIN users owner_user ON owner_user.id=a.owner_key AND owner_user.status='active' AND owner_user.deleted_at IS NULL
       JOIN tenant_users owner_member ON owner_member.tenant_id=a.tenant_id AND owner_member.user_id=a.owner_key
       WHERE a.tenant_id=r.tenant_id AND a.review_id=r.review_id AND a.owner_key<>$2
        AND a.review_hash IS NOT NULL AND a.reviewed_at IS NOT NULL AND a.cents=r.cents_per_unit AND a.effective_on=r.effective_on
     ) ORDER BY r.effective_on DESC,r.review_id LIMIT 51
    `,[actor.tenantId,actor.userId]);
    return {reviews:result.rows.slice(0,50),more:result.rows.length>50};
   });
  },
  async choices(actor:PropertyActor,reviewId:string,unitId:string){
   const evidence=await receivables.read(actor,reviewId,unitId);
   if(!evidence.sourceCurrent||!evidence.attestation?.reviewHash)return {policies:[],currentEvidence:false as const};
   const indexed=await managed(actor,async db=>{
    const result=await db.query<{id:string;title:string;revision:number;version_id:string;source_ref:string;note:string;created_at:Date}>(`
     SELECT d.document_id AS id,d.title,v.revision,v.version_id,v.source_ref,v.note,v.created_at
     FROM hoa_policy_index d JOIN LATERAL(
       SELECT revision,version_id,source_ref,note,created_at FROM hoa_policy_versions
       WHERE tenant_id=d.tenant_id AND document_id=d.document_id ORDER BY revision DESC LIMIT 1
     )v ON true WHERE d.tenant_id=$1 AND v.note ~ '^aging-review-cutoff-days=[1-9][0-9]{0,2}
   return {currentEvidence:true as const,policies:indexed.flatMap(item=>{
     const cutoffDays=propertyPolicyCutoff(item.note);
     return cutoffDays===null?[]:[{id:item.id,title:item.title,revision:item.revision,digest:item.digest,
       cutoffDays,indexedOn:item.created_at.toISOString().slice(0,10)}];
   })};
  },
  async worksheet(actor:PropertyActor,reviewId:string,unitId:string,asOf:string,policyDocumentId:string,policyDigest:string){
   // Reuse owner denial and exact signed source, not amount or ownership from client.
   const evidence=await receivables.read(actor,reviewId,unitId);
   const policy=(await policies.document(actor,policyDocumentId)).versions[0];
   if(!policy||policy.digest!==policyDigest)throw new PropertyCaseError('HOA_CASE_CONFLICT');
   const cutoffDays=propertyPolicyCutoff(policy.note);
   if(cutoffDays===null||policy.createdAt.toISOString().slice(0,10)>asOf||new Date().toISOString().slice(0,10)<asOf)
    throw new PropertyCaseError('HOA_CASE_CONFLICT');
   const receipt=evidence.sourceCurrent?evidence.attestation:null;
   return agingEvidenceView(asOf,{digest:policy.digest,revision:policy.revision,cutoffDays},
     receipt?.reviewHash&&receipt.reviewedAt?{effectiveOn:receipt.effectiveOn,cents:receipt.cents,reviewHash:receipt.reviewHash,
       reviewedOn:receipt.reviewedAt.toISOString().slice(0,10)}:null);
  },
 };
}

     ORDER BY d.title,d.document_id LIMIT 151
    `,[actor.tenantId]);
    if(result.rows.length>150)throw new PropertyCaseError('HOA_CASE_CONFLICT');
    return result.rows.map(item=>({...item,digest:createHash('sha256').update(JSON.stringify(
      [item.id,item.title,item.revision,item.version_id,item.source_ref,item.note])).digest('hex')}));
   });
   return {currentEvidence:true as const,policies:indexed.flatMap(item=>{
     const cutoffDays=propertyPolicyCutoff(item.note);
     return cutoffDays===null?[]:[{id:item.id,title:item.title,revision:item.revision,digest:item.digest,
       cutoffDays,indexedOn:item.created_at.toISOString().slice(0,10)}];
   })};
  },
  async worksheet(actor:PropertyActor,reviewId:string,unitId:string,asOf:string,policyDocumentId:string,policyDigest:string){
   // Reuse owner denial and exact signed source, not amount or ownership from client.
   const evidence=await receivables.read(actor,reviewId,unitId);
   const policy=(await policies.document(actor,policyDocumentId)).versions[0];
   if(!policy||policy.digest!==policyDigest)throw new PropertyCaseError('HOA_CASE_CONFLICT');
   const cutoffDays=propertyPolicyCutoff(policy.note);
   if(cutoffDays===null||policy.createdAt.toISOString().slice(0,10)>asOf||new Date().toISOString().slice(0,10)<asOf)
    throw new PropertyCaseError('HOA_CASE_CONFLICT');
   const receipt=evidence.sourceCurrent?evidence.attestation:null;
   return agingEvidenceView(asOf,{digest:policy.digest,revision:policy.revision,cutoffDays},
     receipt?.reviewHash&&receipt.reviewedAt?{effectiveOn:receipt.effectiveOn,cents:receipt.cents,reviewHash:receipt.reviewHash,
       reviewedOn:receipt.reviewedAt.toISOString().slice(0,10)}:null);
  },
 };
}
