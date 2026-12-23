type Fields=Record<string,unknown>;
type Visit={
  id:string;status:string;version:number;reviewActorId?:string|null;canAccept:boolean;data:Fields;
};
const obj=(value:unknown):value is Fields=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const nonempty=(value:unknown):value is string=>typeof value==='string'&&value.trim().length>0;
const timestamp=(value:unknown):value is string=>nonempty(value)&&Number.isFinite(Date.parse(value));
export function confirmsWarrantyAcceptance(rows:unknown,original:Visit,attempt:Fields,projectId:string,claimId:string){
  const proof=original.data,actor=original.reviewActorId;
  if(!Array.isArray(rows)||!obj(proof)||original.status!=='proof_submitted'||!original.canAccept||
    !nonempty(actor)||!nonempty(proof.assigneeId)||actor===proof.assigneeId||actor===proof.proofSubmittedBy||
    proof.projectId!==projectId||proof.claimId!==claimId||proof.proofSubmittedBy!==proof.assigneeId||
    proof.arrivedBy!==proof.assigneeId||!timestamp(proof.arrivedAt)||!timestamp(proof.proofSubmittedAt)||
    !nonempty(proof.proofReference)||!nonempty(proof.repairSummary)||
    !timestamp(proof.startsAt)||!timestamp(proof.endsAt)||
    proof.acceptedBy!=null||proof.acceptedAt!=null||proof.ackReference!=null||proof.ackDate!=null||
    !Number.isSafeInteger(original.version)||original.version<1||attempt.action!=='accept'||
    attempt.expectedVersion!==original.version||!nonempty(attempt.ackReference)||!nonempty(attempt.ackDate)||
    !/^\d{4}-\d{2}-\d{2}$/.test(attempt.ackDate))return false;
  const matches=rows.filter(row=>obj(row)&&row.id===original.id);
  if(matches.length!==1)return false;
  const row=matches[0],saved=row.data;
  if(!obj(saved)||row.status!=='accepted'||row.version!==original.version+1||row.reviewActorId!==actor||
    row.canAccept!==false||saved.acceptedBy!==actor||!timestamp(saved.acceptedAt)||
    Date.parse(saved.acceptedAt)<Date.parse(proof.proofSubmittedAt)||
    saved.ackReference!==attempt.ackReference||saved.ackDate!==attempt.ackDate)return false;
  return ['projectId','claimId','assigneeId','startsAt','endsAt','arrivedAt','arrivedBy','repairSummary',
    'proofReference','proofSubmittedAt','proofSubmittedBy'].every(key=>saved[key]===proof[key]);
}
