import {createHash} from 'node:crypto';
import {assertWorkerProof,type CorrectionEvidence} from './construction-correction-rules.js';

type Head={tenantId:string;projectId:string;inspectionId:string;inspectionVersion:number;permitId:string;permitVersion:number};
export type ReadinessRow=CorrectionEvidence&{status:string;version:number;createdAt:string};
type Signal={id:string;version:number;reference:string;date:string;detail:string};
type State='no_failure'|'authority_outcome_recorded'|'assignment_required'|'assignment_inactive'|'proof_required'|'independent_reviewer_required'|'reviewable';
const compare=(a:string,b:string)=>a===b?0:a>b?1:-1;
const present=(r:ReadinessRow,key:string)=>String(r.data[key]??'');
const stamp=(r:ReadinessRow)=>({id:r.id,version:r.version,status:r.status,createdAt:r.createdAt});
const evidence=(r:ReadinessRow,key:string):Signal=>({id:r.id,version:r.version,reference:present(r,'reference'),date:present(r,key),detail:present(r,key==='occurred'?'findings':'observation')});
export function createReadinessPreview(head:Head,reviewerId:string,rows:ReadinessRow[],eligible:boolean){
  const results=rows.filter(r=>r.kind==='inspection_attempt'&&r.data.inspectionId===head.inspectionId&&
    ['passed','corrections_required'].includes(present(r,'outcome'))).sort((a,b)=>compare(present(b,'occurred'),present(a,'occurred'))||
      compare(b.createdAt,a.createdAt)||compare(b.id,a.id));
  const latest=results[0];
  const none=(state:State)=>({state,sha256:null,failure:null,assignment:null,proof:null});
  if(!latest)return none('no_failure');
  if(latest.data.outcome==='passed')return none('authority_outcome_recorded');
  const f=evidence(latest,'occurred');
  const corrections=rows.filter(r=>r.kind==='correction'&&r.data.failureId===latest.id);
  const c=corrections[0],worker=c?present(c,'assigneeId'):'';
  const stage=(state:State,proof:Signal|null=null)=>({state,sha256:null,failure:f,assignment:c&&worker?{...stamp(c),worker,instructions:present(c,'instructions')}:null,proof});
  if(corrections.length!==1||!worker)return stage('assignment_required');
  if(!eligible)return stage('assignment_inactive');
  if(c.status!=='submitted'||c.data.submittedBy!==worker)return stage('proof_required');
  const proof=rows.find(r=>r.id===c.data.evidenceId);
  if(!proof||compare(proof.createdAt,latest.createdAt)<=0)return stage('proof_required');
  try{assertWorkerProof(latest,proof,worker);}catch{return stage('proof_required');}
  const proofSignal=evidence(proof,'observed');
  const seed={head,latest:{...stamp(latest),outcome:f,date:f.date,findings:present(latest,'findings')},
    correction:{...stamp(c),worker,instructions:present(c,'instructions')},proof:{...stamp(proof),...proofSignal,
      category:present(proof,'category'),observation:present(proof,'observation')}};
  const sha256=createHash('sha256').update(JSON.stringify(seed)).digest('hex');
  // The candidate hash remains available for matching a historic receipt, but proof authors may not sign.
  return {...stage(reviewerId===worker?'independent_reviewer_required':'reviewable',proofSignal),sha256};
}
