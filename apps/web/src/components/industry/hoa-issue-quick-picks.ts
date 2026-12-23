export function issueStarter(title:string,category:string,categoryChosen:boolean,suggestedTitle:string,suggestedCategory:string){
  return {title:title.trim()?title:suggestedTitle,category:categoryChosen||category!=='other'?category:suggestedCategory};
}
export function issueDueDay(day:string,offset:number):string|null {
  const date=new Date(day+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(date.valueOf())||date.toISOString().slice(0,10)!==day||!Number.isInteger(offset))return null;
  date.setUTCDate(date.getUTCDate()+offset);
  if(!Number.isFinite(date.valueOf()))return null;
  const result=date.toISOString().slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(result)?result:null;
}
export function matchesWorkQueue(filter:string,status:string,priority:unknown,due:boolean):boolean{
  return status!=='accepted'&&(filter==='all'||(filter==='urgent'?priority==='urgent':filter==='due'?due:status===filter));
}
export function activeIssueUnit(record:{tenantId:string;kind:string;status:string},tenantId:string):boolean{
  return record.tenantId===tenantId&&record.kind==='unit'&&record.status==='active';
}
