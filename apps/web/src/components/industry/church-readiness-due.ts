export type ChurchReadinessRange='current'|'overdue'|'today'|'week'|'undated';
export function churchReadinessDueDay(value:unknown){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return NaN;
  const n=Date.parse(value+'T00:00:00.000Z');
  return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===value?n:NaN;
}
export function churchReadinessInRange(value:unknown,anchor:number,range:ChurchReadinessRange){
  const due=churchReadinessDueDay(value);
  if(range==='undated')return !Number.isFinite(due);
  if(!Number.isFinite(due)||!Number.isFinite(anchor))return false;
  switch(range){
    case 'overdue':return due<anchor;
    case 'today':return due===anchor;
    case 'week':return due>anchor&&due<=anchor+7*86_400_000;
    case 'current':return due<=anchor;
  }
}
