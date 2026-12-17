export function churchReviewedOpenObligation(rows:readonly unknown[],id:string,version:number){
  if(!id||!Number.isSafeInteger(version)||version<1)return false;
  const exact=rows.filter((row):row is Record<string,unknown>=>!!row&&typeof row==='object'&&'id' in row&&row.id===id);
  if(exact.length!==1)return false;
  const [row]=exact;
  return row.version===version&&row.coverageStatus==='open'&&row.volunteer===null&&Array.isArray(row.flags)&&row.flags.includes('open');
}
