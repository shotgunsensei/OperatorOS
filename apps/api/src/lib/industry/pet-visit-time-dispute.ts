import {z} from 'zod';
import type {moduleWorkflowItems as items} from '../../schema.js';
const id=z.string().uuid(),ver=z.number().int().positive().max(2147483646),stamp=z.string().refine(s=>Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s);
export const petTimeDisputeKind='industry_v1:private_visit_time_dispute',petTimeDecisionKind='industry_v1:private_visit_time_dispute_decision';
export const disputeReason=z.enum(['arrival_clock_question','completion_clock_question','service_interval_question']);
export const disputeDecision=z.enum(['retain_original_evidence','exclude_unverified_interval']);
export const disputeBasis=z.object({visitId:id,visitVersion:ver,workerId:id,qualificationId:id,membershipId:id,opened:stamp,closed:stamp}).strict();
export const disputeData=disputeBasis.extend({commandId:id,reason:disputeReason,recordedAt:stamp}).strict();
export const timeDecisionData=disputeBasis.extend({commandId:id,disputeId:id,decision:disputeDecision,recordedAt:stamp}).strict();
type Row=typeof items.$inferSelect;
export type ExactVisitTime={visitId:string;visitVersion:number;workerId:string;qualificationId:string;opened:string;closed:string};
export function verifiedVisitTimeDispute(rows:Row[],source:ExactVisitTime,asOf?:string){
 if(!rows.length)return {valid:true,excluded:false,dispute:null,decision:null} as const;
 const invalid={valid:false,excluded:true,dispute:null,decision:null} as const;
 const disputes=rows.filter(r=>r.itemType===petTimeDisputeKind),decisions=rows.filter(r=>r.itemType===petTimeDecisionKind);
 if(disputes.length!==1||decisions.length>1||disputes.length+decisions.length!==rows.length||rows.some(r=>r.deletedAt||r.version!==1||r.status!=='recorded'||!id.safeParse(r.createdByUserId).success))return invalid;
 const dr=disputes[0],d=disputeData.safeParse(dr.data);if(!d.success||dr.createdByUserId!==source.workerId||Object.entries(source).some(([k,v])=>d.data[k as keyof ExactVisitTime]!==v)||d.data.recordedAt<source.closed||asOf&&d.data.recordedAt>asOf)return invalid;
 const rr=decisions[0];if(!rr)return {valid:true,excluded:true,dispute:{row:dr,data:d.data},decision:null} as const;
 const r=timeDecisionData.safeParse(rr.data);
 if(!r.success||rr.createdByUserId===source.workerId||Object.entries(source).some(([k,v])=>r.data[k as keyof ExactVisitTime]!==v)||r.data.membershipId!==d.data.membershipId||r.data.disputeId!==dr.id||r.data.commandId===d.data.commandId||r.data.recordedAt<d.data.recordedAt||asOf&&r.data.recordedAt>asOf)return invalid;
 return {valid:true,excluded:r.data.decision!=='retain_original_evidence',dispute:{row:dr,data:d.data},decision:{row:rr,data:r.data}} as const;
}
