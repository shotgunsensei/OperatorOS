export function crewAssigneeKey(worker:string|null):string{
  return worker?.trim()?'label:'+worker:'unverified';
}
export function crewAssigneeOptions(workers:readonly (string|null)[]):{key:string;label:string}[]{
  return [...new Set(workers.filter((worker):worker is string=>typeof worker==='string'&&!!worker.trim()))]
    .sort((a,b)=>a.localeCompare(b)|| (a<b?-1:a>b?1:0))
    .map(label=>({key:crewAssigneeKey(label),label}));
}
export function crewAssigneeMatches(worker:string|null,selection:string):boolean{
  return selection==='all'||crewAssigneeKey(worker)===selection;
}
