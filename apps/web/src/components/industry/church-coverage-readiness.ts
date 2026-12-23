type RecordRow={id:string;tenantId:string;kind:string;status:string;data:Record<string,unknown>};
type Window={from:string;through:string};
const date=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export function rosterReview(slot:RecordRow,records:readonly RecordRow[],tenantId:string):string|null{
 if(slot.status==='open')return null;
 const id=slot.data.volunteerId;
 const matches=records.filter(row=>row.tenantId===tenantId&&row.kind==='volunteer'&&row.id===id);
 if(slot.tenantId!==tenantId||typeof id!=='string'||!id||matches.length!==1||matches[0].status!=='active')
  return 'Current active roster assignment could not be verified.';
 return null;
}
export function qualificationReview(id:string,code:unknown,records:readonly RecordRow[],tenantId:string,window:Window|null,canManage:boolean):string|null{
 if(typeof code!=='string'||!code.trim())return null;
 if(!canManage)return 'Manager qualification review required; proof is not visible in this role.';
 if(!window||!date(window.from)||!date(window.through)||window.through<window.from)return 'Service staffing window could not be verified for the required qualification.';
 const qualified=records.some(row=>row.tenantId===tenantId&&row.kind==='volunteer_qualification'&&row.status==='verified'&&row.data.volunteerId===id&&row.data.code===code&&
  date(row.data.from)&&date(row.data.through)&&row.data.from<=window.from&&row.data.through>=window.through);
 return qualified?null:'This existing assignment needs qualification review.';
}
export type CoverageWorklist='all'|'attention'|'confirmed';
export function coverageWorklistMatches(status:string,review:boolean,mode:CoverageWorklist):boolean{
 return mode==='all'||(mode==='attention'?(status!=='confirmed'||review):status==='confirmed');
}
