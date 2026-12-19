export type SampleBusinessAppointment={
 sample:boolean;source:'pet-service-manager';reference:string;revision:number;state:'booked'|'canceled';
 startsAt:string;channel:'sms';contactLabel:string;permission:'allowed'|'denied'|'unknown';
};
const validInstant=(value:string)=>Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const validSample=(value:SampleBusinessAppointment)=>value.sample===true&&value.source==='pet-service-manager'&&
 /^demo-appointment-[0-9]{2}$/.test(value.reference)&&Number.isSafeInteger(value.revision)&&value.revision>0&&
 value.state==='booked'&&value.channel==='sms'&&/^Demo contact ••[0-9]{2}$/.test(value.contactLabel)&&validInstant(value.startsAt);

export function appointmentReminderPreview(reviewed:SampleBusinessAppointment,current:SampleBusinessAppointment){
 if(!validSample(reviewed)||!validSample(current))return {state:'unavailable'} as const;
 if(reviewed.permission!=='allowed'||current.permission!=='allowed')return {state:'not-permitted'} as const;
 if(reviewed.reference!==current.reference||reviewed.revision!==current.revision||reviewed.startsAt!==current.startsAt||
   reviewed.contactLabel!==current.contactLabel||reviewed.channel!==current.channel)return {state:'stale'} as const;
 return {state:'preview',source:'Pet Service Manager',reference:current.reference,revision:current.revision,channel:'SMS',
   contactLabel:current.contactLabel,wording:`Reminder: your grooming appointment is on ${current.startsAt.slice(0,10)} at ${current.startsAt.slice(11,16)} UTC.`} as const;
}
