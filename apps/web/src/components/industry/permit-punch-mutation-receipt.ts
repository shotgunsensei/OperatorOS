type PunchBasis={id:string;title:string;status:string;version:number;data:Record<string,unknown>};
type PunchEdit=Record<string,string|number>;
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const nonEmpty=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const timestamp=(value:unknown)=>nonEmpty(value)&&Number.isFinite(Date.parse(value));
export function exactPunchChange(before:PunchBasis,edit:PunchEdit,records:unknown,projectId:string):boolean{
 if(!Array.isArray(records)||!Number.isSafeInteger(before.version)||before.version<1||edit.expectedVersion!==before.version||before.data.projectId!==projectId)return false;
 const found=records.filter(row=>record(row)&&row.id===before.id);
 if(found.length!==1)return false;
 const current=found[0] as PunchBasis&{reviewHistory?:unknown;handoffs?:unknown};
 if(current.title!==before.title||current.version!==before.version+1||!record(current.data)||current.data.projectId!==projectId)return false;
 const d=current.data,p=before.data;
 if(!['location','trade','instructions','beforeEvidenceId','beforeReference','beforeObserved'].every(key=>d[key]===p[key]))return false;
 const oldWorker=p.assigneeId;
 if(!nonEmpty(oldWorker)||edit.action!=='reassign'&&d.assigneeId!==oldWorker)return false;
 const reviews=Array.isArray(current.reviewHistory)?current.reviewHistory:[];
 const decisions=(status:string,note:unknown)=>reviews.filter(item=>record(item)&&item.status===status&&item.reviewedVersion===before.version&&item.reviewNote===note&&
   item.afterEvidenceId===p.afterEvidenceId&&item.afterReference===p.afterReference&&item.assigneeId===oldWorker);
 const proofPreserved=()=>['afterEvidenceId','afterReference','afterObserved','submittedBy','submittedAt'].every(key=>d[key]===p[key]);
 const proofCleared=()=>!d.afterEvidenceId&&!d.afterReference&&!d.afterObserved&&!d.submittedBy&&!d.submittedAt;
 if(edit.action==='reassign'){
  const handoffs=Array.isArray(current.handoffs)?current.handoffs:[];
  return ['open','rework'].includes(before.status)&&current.status===before.status&&edit.expectedAssigneeId===oldWorker&&nonEmpty(edit.assigneeId)&&edit.assigneeId!==oldWorker&&d.assigneeId===edit.assigneeId&&
   nonEmpty(d.lastHandoffId)&&handoffs.filter(item=>record(item)&&item.id===d.lastHandoffId&&item.oldAssigneeId===oldWorker&&item.newAssigneeId===edit.assigneeId&&item.reason===edit.reason).length===1;
 }
 if(edit.action==='report_blocker')return ['open','rework'].includes(before.status)&&current.status===before.status&&!p.openBlockerId&&
  nonEmpty(d.openBlockerId)&&d.blockerReason===edit.reason&&d.blockerReportedBy===oldWorker&&timestamp(d.blockerReportedAt)&&proofPreserved();
 if(edit.action==='resolve_blocker')return ['open','rework'].includes(before.status)&&current.status===before.status&&p.openBlockerId===edit.expectedBlockerId&&
  !d.openBlockerId&&d.blockerReason===p.blockerReason&&d.blockerResolution===edit.reason&&nonEmpty(d.lastBlockerResolutionId)&&
  nonEmpty(d.blockerResolvedBy)&&d.blockerResolvedBy!==oldWorker&&d.blockerResolvedBy!==p.blockerReportedBy&&timestamp(d.blockerResolvedAt)&&proofPreserved();
 if(edit.action==='submit')return ['open','rework'].includes(before.status)&&current.status==='ready'&&nonEmpty(edit.afterEvidenceId)&&d.afterEvidenceId===edit.afterEvidenceId&&
  edit.afterEvidenceId!==p.beforeEvidenceId&&nonEmpty(d.afterReference)&&nonEmpty(d.afterObserved)&&String(d.afterObserved)>=String(p.beforeObserved)&&d.submittedBy===oldWorker&&timestamp(d.submittedAt);
 if(edit.action==='accept')return before.status==='ready'&&current.status==='accepted'&&nonEmpty(p.afterEvidenceId)&&proofPreserved()&&
  d.acceptance===edit.acceptance&&nonEmpty(d.acceptedBy)&&d.acceptedBy!==oldWorker&&timestamp(d.acceptedAt)&&decisions('accepted',edit.acceptance).filter(item=>item.reviewedBy===d.acceptedBy).length===1;
 if(edit.action==='return')return before.status==='ready'&&current.status==='rework'&&nonEmpty(p.afterEvidenceId)&&proofCleared()&&
  d.lastReturnedEvidenceId===p.afterEvidenceId&&d.reviewNote===edit.reason&&nonEmpty(d.lastReviewedBy)&&d.lastReviewedBy!==oldWorker&&decisions('returned',edit.reason).filter(item=>item.reviewedBy===d.lastReviewedBy).length===1;
 if(edit.action==='reopen')return before.status==='accepted'&&current.status==='rework'&&nonEmpty(p.afterEvidenceId)&&proofCleared()&&!d.acceptance&&
  d.lastReturnedEvidenceId===p.afterEvidenceId&&d.reviewNote===edit.reason&&nonEmpty(d.lastReopenId)&&
  decisions('reopened',edit.reason).filter(item=>item.id===d.lastReopenId&&item.acceptanceId===edit.expectedAcceptanceId&&nonEmpty(item.reviewedBy)&&item.reviewedBy!==oldWorker).length===1;
 return false;
}
