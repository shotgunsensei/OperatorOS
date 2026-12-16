export type PetTimeOffConflict={date:string;time:string;title:string;kind?:'class'};
export function boundedPetTimeOffPreview(visits:PetTimeOffConflict[],classes:PetTimeOffConflict[]){
  const ordered=[...visits,...classes.map(row=>({...row,kind:'class' as const}))]
    .sort((a,b)=>a.date.localeCompare(b.date)||String(a.time??'').localeCompare(String(b.time??''))||a.title.localeCompare(b.title));
  const visible:PetTimeOffConflict[]=[];
  for(const row of ordered.slice(0,25)){
    if(JSON.stringify([...visible,row]).length>1900)break;
    visible.push({...row,time:row.time??'Unverified time'});
  }
  return {count:Math.min(26,ordered.length),json:JSON.stringify(visible)};
}
