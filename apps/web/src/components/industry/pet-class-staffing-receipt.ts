type Slot = {classId:string;classVersion:number;localDate:unknown;localTime:unknown;timeZone:unknown};
type Intent =
  | {action:'read'}
  | {action:'confirm';qualificationId?:string}
  | {action:'replace';qualificationId?:string;priorStaffingId?:string|null}
  | {action:'release'};

export function matchesPetClassStaffingReceipt(receipt:unknown,slot:Slot,intent:Intent):boolean {
  if(!receipt||typeof receipt!=='object')return false;
  const r=receipt as Record<string,unknown>;
  if(r.classId!==slot.classId||r.classVersion!==slot.classVersion)return false;
  if(r.state==='unverified_time')return intent.action==='read'&&!r.staffingId&&!r.qualificationId;
  if(typeof slot.localDate!=='string'||typeof slot.localTime!=='string'||typeof slot.timeZone!=='string'||
    r.localDate!==slot.localDate||r.localTime!==slot.localTime||r.timeZone!==slot.timeZone)return false;
  const activeId=typeof r.staffingId==='string'&&r.staffingId.length>0;
  const hasQualification=typeof r.qualificationId==='string'&&r.qualificationId.length>0;
  const unstaffed=r.staffingId===null&&r.qualificationId===null;
  if(intent.action==='release')return r.state==='unconfirmed'&&unstaffed;
  if(intent.action==='confirm'||intent.action==='replace')return r.state==='confirmed'&&activeId&&hasQualification&&
    r.qualificationId===intent.qualificationId&&(intent.action==='confirm'||Boolean(intent.priorStaffingId)&&r.staffingId!==intent.priorStaffingId);
  return ['confirmed','needs_review'].includes(String(r.state))?activeId&&hasQualification:
    ['unconfirmed','past_unconfirmed'].includes(String(r.state))&&unstaffed;
}
