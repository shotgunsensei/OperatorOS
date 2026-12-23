import type {TechDeckDocument} from '@/lib/auth';

export function exactOpenedDocument(area:string,id:string,value:unknown):value is TechDeckDocument{
  if(!value||typeof value!=='object')return false;
  const doc=value as Partial<TechDeckDocument>;
  return doc.id===id&&typeof doc.title==='string'&&typeof doc.content==='string'&&
    typeof doc.pageType==='string'&&(area!=='runbooks'||doc.pageType==='runbook')&&
    Number.isSafeInteger(doc.version)&&Number(doc.version)>0&&
    ['draft','in_review','approved','published','archived'].includes(String(doc.status))&&
    Array.isArray(doc.tags)&&doc.tags.every(tag=>typeof tag==='string')&&
    (doc.revisions===undefined||(Array.isArray(doc.revisions)&&doc.revisions.every(rev=>rev&&typeof rev.id==='string'&&typeof rev.status==='string'&&typeof rev.content==='string')))&&
    (doc.resolutionSources===undefined||(Array.isArray(doc.resolutionSources)&&doc.resolutionSources.every(source=>source&&typeof source.incidentId==='string')));
}
export function replaceRequestedDocument<T extends {id:string}>(rows:T[],id:string,detail:T|null):T[]{
  const rest=rows.filter(row=>row.id!==id);
  return detail?[detail,...rest]:rest;
}
export async function readClientDirectory<T>(read:()=>Promise<{organizations:T[]}>):Promise<{organizations:T[];ready:boolean}>{
  try {
    const result=await read();
    return Array.isArray(result.organizations)?{organizations:result.organizations,ready:true}:{organizations:[],ready:false};
  } catch {return {organizations:[],ready:false};}
}
