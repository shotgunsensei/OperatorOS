type AppointmentRecord = {id:string; customerId:string; version:number; scheduledStart?:string|null; scheduledEnd?:string|null};
type AppointmentUpdate = {scheduledStart:string|null; scheduledEnd:string|null; changed:boolean};
const pad = (n:number) => String(n).padStart(2,'0');

export function jobAppointmentLocal(value:string|null|undefined):string {
  if (!value) return '';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function localInstant(value:string, previous:string|null|undefined):string|null {
  if (!value) return null;
  if (previous && value === jobAppointmentLocal(previous)) return previous;
  const d = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) || !Number.isFinite(d.getTime()) || jobAppointmentLocal(d.toISOString()) !== value) {
    throw new Error('Enter a valid local appointment date and time.');
  }
  return d.toISOString();
}
function sameInstant(left:unknown,right:string|null):boolean {
  if (right === null) return left === null;
  return typeof left === 'string' && Number.isFinite(Date.parse(left)) && Date.parse(left) === Date.parse(right);
}
export function jobAppointmentUpdate(original:AppointmentRecord,start:string,end:string):AppointmentUpdate {
  const scheduledStart=localInstant(start,original.scheduledStart);
  const scheduledEnd=localInstant(end,original.scheduledEnd);
  if (scheduledEnd && (!scheduledStart || Date.parse(scheduledEnd)<=Date.parse(scheduledStart))) {
    throw new Error('Appointment end must follow its start.');
  }
  return {scheduledStart,scheduledEnd,
    changed:!sameInstant(original.scheduledStart??null,scheduledStart)||!sameInstant(original.scheduledEnd??null,scheduledEnd)};
}
export function exactJobAppointmentReceipt(original:AppointmentRecord,update:AppointmentUpdate,receipt:Partial<AppointmentRecord>|null|undefined):boolean {
  return !!receipt && receipt.id===original.id && receipt.customerId===original.customerId &&
    Number.isSafeInteger(original.version) && receipt.version===original.version+1 &&
    sameInstant(receipt.scheduledStart,update.scheduledStart) && sameInstant(receipt.scheduledEnd,update.scheduledEnd);
}
