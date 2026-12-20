export type PreventiveBatchChoice={id:string;unitId:string|null;assetLabel:string;nextDue:string};
const normalize=(value:string)=>value.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase().trim();

export function matchingBatchPlans(plans:PreventiveBatchChoice[],query:string){
 const terms=normalize(query).split(/\s+/).filter(Boolean);
 return plans.filter(plan=>{
  const label=normalize(plan.assetLabel),ref=plan.id.toLowerCase(),unit=plan.unitId?.toLowerCase();
  return terms.every(term=>label.includes(term)||plan.nextDue.includes(term)||term===ref||term===unit);
 });
}

export function currentBatchSelection(plans:PreventiveBatchChoice[],picks:PreventiveBatchChoice[]){
 const current:PreventiveBatchChoice[]=[],stale:PreventiveBatchChoice[]=[];
 for(const pick of picks){
  const matches=plans.filter(plan=>plan.id===pick.id);
  const [row]=matches;
  if(matches.length===1&&row.nextDue===pick.nextDue&&row.unitId===pick.unitId&&row.assetLabel===pick.assetLabel)
   current.push(row);
  else stale.push(pick);
 }
 return {current,stale};
}
