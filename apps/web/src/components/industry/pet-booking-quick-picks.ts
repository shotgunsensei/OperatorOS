export function quickServiceTitle(current:string, label:string):string {
  return current.trim() ? current : label;
}
export function bookingDayOffset(day:string, offset:number):string|null {
  const date=new Date(day+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(date.valueOf())||date.toISOString().slice(0,10)!==day||!Number.isInteger(offset))return null;
  date.setUTCDate(date.getUTCDate()+offset);
  if(!Number.isFinite(date.valueOf()))return null;
  const result=date.toISOString().slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(result)?result:null;
}
export function plannedVisitEnd(start:string,duration:number):{time:string;nextDay:boolean}|null {
  if(!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start)||!Number.isInteger(duration)||duration<5||duration>480)return null;
  const [hour,minute]=start.split(':').map(Number);
  const total=hour*60+minute+duration;
  return {time:[Math.floor(total/60)%24,total%60].map(value=>String(value).padStart(2,'0')).join(':'),nextDay:total>=1440};
}

type BookingDirectoryRow={id:string;title:string;kind:string;status:string;tenantId:string;data:Record<string,unknown>};
export type BookingPetChoice={id:string;label:string;householdId:string;household:string;species:string};
export function bookingPetChoices(rows:readonly BookingDirectoryRow[],tenantId:string):BookingPetChoice[]{
  const scope=rows.filter(row=>row.tenantId===tenantId);
  const counts=new Map<string,number>();
  for(const row of scope)counts.set(row.id,(counts.get(row.id)??0)+1);
  const households=new Map(scope.filter(row=>row.kind==='household'&&row.status==='active'&&counts.get(row.id)===1).map(row=>[row.id,row.title]));
  const choices=scope.flatMap(row=>{
    const householdId=String(row.data.householdId??'');
    const household=households.get(householdId);
    if(row.kind!=='pet_profile'||row.status!=='active'||!household||counts.get(row.id)!==1)return [];
    const species=String(row.data.species??'');
    return [{id:row.id,householdId,household,species,label:[row.title,household,species].filter(Boolean).join(' · ')}];
  }).sort((a,b)=>a.label.localeCompare(b.label)||a.id.localeCompare(b.id));
  const labels=new Map<string,number>();
  for(const choice of choices)labels.set(choice.label,(labels.get(choice.label)??0)+1);
  return choices.map(choice=>labels.get(choice.label)===1?choice:{...choice,label:choice.label+' · ID '+choice.id});
}
export function defaultBookingPet(choices:readonly BookingPetChoice[],explicit:string):string{
  if(explicit)return choices.some(choice=>choice.id===explicit)?explicit:'';
  return choices.length===1?choices[0].id:'';
}
export function searchBookingPets(choices:readonly BookingPetChoice[],query:string,selected:string):BookingPetChoice[]{
  const words=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return choices.filter(choice=>choice.id===selected||words.every(word=>choice.label.toLocaleLowerCase().includes(word)));
}

export function exactBookingPet(choices:readonly BookingPetChoice[],id:string,householdId:string):BookingPetChoice|undefined{
  return choices.find(choice=>choice.id===id&&choice.householdId===householdId);
}
