type AssignmentFilterRow={date:string;status:string;location:string};
type AssignmentWitness={coverageId:string;coverageVersion:number;serviceVersion:number};
function validDay(value:string):boolean{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===value;
}
export function assignmentDates(rows:readonly AssignmentFilterRow[]):string[]{
  return [...new Set(rows.map(row=>row.date).filter(validDay))].sort();
}
export function assignmentMatches(row:AssignmentFilterRow,status:string,location:string,date:string):boolean{
  return (status==='all'||row.status===status)&&(!location||row.location===location)&&(!date||row.date===date);
}
export function exactReviewAssignment(row:AssignmentWitness,pending:AssignmentWitness|null):boolean{
  return !!pending&&row.coverageId===pending.coverageId&&row.coverageVersion===pending.coverageVersion&&row.serviceVersion===pending.serviceVersion;
}
