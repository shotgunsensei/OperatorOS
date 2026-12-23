type Officer={id:string;name:string};
type BoardAction={sourceOwnerId:string;followthrough:{officerId:string|null}|null};
const normalized=(name:string)=>name.normalize('NFKC').trim().toLocaleLowerCase();

export function responsibleOfficerKey(action:BoardAction,officers:readonly Officer[]):string{
  const id=action.followthrough? action.followthrough.officerId:action.sourceOwnerId;
  return id&&officers.some(officer=>officer.id===id)?'officer:'+id:'unverified';
}
export function officerFilterOptions(officers:readonly Officer[]):{key:string;label:string}[]{
  return officers.map(officer=>{
    const same=officers.filter(other=>normalized(other.name)===normalized(officer.name));
    const suffix=officer.id.slice(-6);
    const detail=same.filter(other=>other.id.slice(-6)===suffix).length>1?officer.id:suffix;
    return {key:'officer:'+officer.id,label:same.length>1?officer.name+' · '+detail:officer.name};
  });
}
export function officerFilterMatches(action:BoardAction,officers:readonly Officer[],selection:string):boolean{
  return selection==='all'||responsibleOfficerKey(action,officers)===selection;
}
