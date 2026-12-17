import { churchCivilClock } from '@operatoros/sdk/church-campus-civil';

export type ChurchFollowupDueState='overdue'|'due-today'|'upcoming'|'clock-unverified'|'date-unverified';
function date(value:unknown):value is string {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;
}
export function churchFollowupDue(due:unknown,campusClock:unknown,now:number):{
  state:ChurchFollowupDueState;dueDate:string|null;localToday:string|null;timeZone:string|null;
}{
  if(!date(due))return {state:'date-unverified',dueDate:null,localToday:null,timeZone:null};
  if(typeof campusClock!=='string'||!Number.isFinite(now))return {state:'clock-unverified',dueDate:due,localToday:null,timeZone:null};
  try{
    const localToday=churchCivilClock(now,campusClock).date;
    if(!date(localToday))throw new Error('unknown campus date');
    return {state:due<localToday?'overdue':due===localToday?'due-today':'upcoming',dueDate:due,localToday,timeZone:campusClock};
  }catch{return {state:'clock-unverified',dueDate:due,localToday:null,timeZone:null};}
}
const rank:Record<ChurchFollowupDueState,number>={overdue:0,'due-today':1,upcoming:2,'clock-unverified':3,'date-unverified':4};
export function compareChurchFollowupDue(
  a:{id:string;due:ReturnType<typeof churchFollowupDue>},b:{id:string;due:ReturnType<typeof churchFollowupDue>},
){
  return rank[a.due.state]-rank[b.due.state]||(a.due.dueDate??'').localeCompare(b.due.dueDate??'')||a.id.localeCompare(b.id);
}
