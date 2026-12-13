import type {Pool} from 'pg';
import {PropertyCaseError,type PropertyActor} from './property-cases.js';
import {propertyPolicyRecordsService} from './property-policy-records.js';
import {propertyReceivableReviewService} from './property-receivable-review.js';
type Policy={digest:string;revision:number;cutoffDays:number};
type Evidence={effectiveOn:string;cents:number;reviewHash:string;reviewedOn:string};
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
 const policies=propertyPolicyRecordsService(pool);
 const receivables=propertyReceivableReviewService(pool);
 return {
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
