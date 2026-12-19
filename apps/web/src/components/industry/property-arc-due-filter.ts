export const inspectionWindows = ['overdue','today','upcoming'] as const;
export type InspectionWindow = typeof inspectionWindows[number];
type QueueRow = {title:string; unitId:string; window:InspectionWindow};
const searchText=(value:string)=>value.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase();

export function filterAssignedArcInspections<T extends QueueRow>(rows:readonly T[],input:string,window:InspectionWindow|'all'):T[]{
  const terms=searchText(input).trim().split(/\s+/u).filter(Boolean);
  return rows.filter(row=>{
    if(window!=='all'&&row.window!==window)return false;
    const fields=[searchText(row.title),searchText(row.unitId)];
    return terms.every(term=>fields.some(field=>field.includes(term)));
  });
}
