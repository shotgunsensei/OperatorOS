export type ChurchStaffingVerificationBasis={
 taskId:string;expectedVersion:number;expectedCompletedAt:unknown;archiveId:unknown;closeoutId:unknown;requestId:string;
};

type VerificationReceipt={id:string};

export function matchesChurchStaffingVerification(value:unknown,expected:ChurchStaffingVerificationBasis):value is VerificationReceipt{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const receipt=value as Record<string,unknown>;
 return typeof receipt.id==='string'&&receipt.id.trim()!==''&&receipt.taskId===expected.taskId&&
  receipt.completionVersion===expected.expectedVersion&&typeof expected.expectedCompletedAt==='string'&&
  receipt.completedAt===expected.expectedCompletedAt&&typeof expected.archiveId==='string'&&
  receipt.archiveId===expected.archiveId&&typeof expected.closeoutId==='string'&&
  receipt.closeoutId===expected.closeoutId&&receipt.requestId===expected.requestId;
}
