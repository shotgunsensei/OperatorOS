type Row={id:string;tenantId:string;kind:string;status:string;version:number;data:Record<string,unknown>};
type Decision='excluded_not_booked'|'excluded_opt_out'|'excluded_no_preference'|'reviewed_no_send';
export type ReminderBasis={tenantId:string;visitId:string;visitVersion:number;visitDate:string;visitTime:string;
  templateId:string;templateRevision:number;channel:'email'|'sms';preferenceId:string|null;decision:Decision};
const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
function latest(rows:Row[],revision:string):Row|null{
  if(rows.length===0||rows.some(row=>!positive(row.data[revision])))return null;
  const sorted=[...rows].sort((a,b)=>Number(b.data[revision])-Number(a.data[revision]));
  return sorted.length>1&&sorted[0].data[revision]===sorted[1].data[revision]?null:sorted[0];
}
export function reminderBasis(visit:Row,wording:Row,records:readonly Row[]):ReminderBasis|null{
  const channel=wording.data.channel,revision=wording.data.revision,visitDate=visit.data.date,visitTime=visit.data.startTime;
  if(!visit.id||!wording.id||visit.kind!=='service_booking'||wording.kind!=='reminder_template'||wording.status!=='approved'||
    visit.tenantId!==wording.tenantId||(channel!=='email'&&channel!=='sms')||!positive(revision)||!positive(visit.version)||
    typeof visitDate!=='string'||typeof visitTime!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(visitDate)||!/^\d{2}:\d{2}$/.test(visitTime))return null;
  const tenant=records.filter(row=>row.tenantId===visit.tenantId);
  const current=latest(tenant.filter(row=>row.kind==='reminder_template'&&row.data.channel===channel),'revision');
  if(current?.id!==wording.id)return null;
  const pet=tenant.find(row=>row.kind==='pet_profile'&&row.id===visit.data.petId);
  const house=pet&&tenant.find(row=>row.kind==='household'&&row.id===pet.data.householdId);
  if(!house)return null;
  const matches=tenant.filter(row=>row.kind==='reminder_preference'&&row.data.householdId===house.id&&row.data.channel===channel);
  const preference=latest(matches,'preferenceRevision');
  if(matches.length&&(!preference||preference.status!=='recorded'||!['allowed','declined','unknown'].includes(String(preference.data.preference))))return null;
  const decision:Decision=visit.status!=='booked'?'excluded_not_booked':preference?.data.preference==='declined'?'excluded_opt_out':
    preference?.data.preference==='allowed'?'reviewed_no_send':'excluded_no_preference';
  return {tenantId:visit.tenantId,visitId:visit.id,visitVersion:visit.version,visitDate,visitTime,templateId:wording.id,
    templateRevision:revision,channel,preferenceId:preference?.id??null,decision};
}
export function exactReminderReview(saved:Row,basis:ReminderBasis):boolean{
  const data=saved.data;
  return saved.kind==='reminder_review'&&saved.status==='recorded'&&saved.tenantId===basis.tenantId&&
    data.visitId===basis.visitId&&data.visitVersion===basis.visitVersion&&data.visitDate===basis.visitDate&&data.visitTime===basis.visitTime&&
    data.templateId===basis.templateId&&data.templateRevision===basis.templateRevision&&data.channel===basis.channel&&
    data.preferenceId===basis.preferenceId&&data.decision===basis.decision&&typeof data.preview==='string'&&
    (basis.decision==='reviewed_no_send'?data.preview.trim().length>0&&data.preview.length<=(basis.channel==='sms'?320:1500):data.preview==='');
}
