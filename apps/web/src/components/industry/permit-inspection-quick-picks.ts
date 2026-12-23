const validDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export function inspectionDateShortcuts(recordedDay:string):{nextWeekday:string;oneWeek:string}|null{
 if(!validDay(recordedDay))return null;
 const next=new Date(recordedDay+'T00:00:00Z'),week=new Date(next);
 do{next.setUTCDate(next.getUTCDate()+1);}while(next.getUTCDay()===0||next.getUTCDay()===6);
 week.setUTCDate(week.getUTCDate()+7);
 const nextWeekday=next.toISOString().slice(0,10),oneWeek=week.toISOString().slice(0,10);
 return validDay(nextWeekday)&&validDay(oneWeek)?{nextWeekday,oneWeek}:null;
}
export function inspectionReasonShortcut(existing:string,reason:string):string{return existing.trim()?existing:reason;}
