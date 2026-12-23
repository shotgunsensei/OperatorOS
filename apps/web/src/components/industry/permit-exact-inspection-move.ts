type Authority={id:string;version:number;date:string;reference:string;outcome:string};
type Scope={tenantId:string;projectId:string;inspectionId:string};
type State={id:string;version:number;permitVersion:number;date:string;status:string;canMove:boolean;authorityRecord:Authority|null};
type Input={expectedVersion:number;expectedPermitVersion:number;expectedDate:string;expectedAuthorityAttemptId:string|null;newDate:string;reason:string;requestId:string};
export type PendingInspectionMove={scope:Scope;input:Input;authority:Authority|null};
const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
const validDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&
  new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export function inspectionMoveScopeMatches(pending:PendingInspectionMove,scope:Scope):boolean{
  return pending.scope.tenantId===scope.tenantId&&pending.scope.projectId===scope.projectId&&pending.scope.inspectionId===scope.inspectionId;
}
export function makePendingInspectionMove(scope:Scope,state:State,newDate:string,reason:string,requestId:string):PendingInspectionMove|null{
  reason=reason.trim();
  if(state.id!==scope.inspectionId||state.status!=='scheduled'||!state.canMove||!positive(state.version)||!positive(state.permitVersion)||
    !validDay(state.date)||!validDay(newDate)||newDate===state.date||reason.length<6||reason.length>750||!requestId)return null;
  return {scope:{...scope},authority:state.authorityRecord?{...state.authorityRecord}:null,input:{
    expectedVersion:state.version,expectedPermitVersion:state.permitVersion,expectedDate:state.date,
    expectedAuthorityAttemptId:state.authorityRecord?.id??null,newDate,reason,requestId}};
}
export function exactInspectionMoveResult(receipt:unknown,pending:PendingInspectionMove):boolean{
  if(!receipt||typeof receipt!=='object')return false;
  const r=receipt as Record<string,unknown>,i=pending.input;
  const authority=r.authorityRecord;
  const same=pending.authority===null?authority===null:
    !!authority&&typeof authority==='object'&&(['id','version','date','reference','outcome'] as const)
      .every(key=>(authority as Authority)[key]===pending.authority?.[key]);
  return same&&typeof r.id==='string'&&!!r.id.trim()&&typeof r.sha256==='string'&&/^[a-f0-9]{64}$/.test(r.sha256)&&
    r.projectId===pending.scope.projectId&&r.inspectionId===pending.scope.inspectionId&&r.permitVersion===i.expectedPermitVersion&&
    r.inspectionVersionBefore===i.expectedVersion&&r.inspectionVersionAfter===i.expectedVersion+1&&r.originalDate===i.expectedDate&&
    r.newDate===i.newDate&&r.reason===i.reason&&r.authorityBookingRecorded===false&&typeof r.movedAt==='string'&&Number.isFinite(Date.parse(r.movedAt));
}
