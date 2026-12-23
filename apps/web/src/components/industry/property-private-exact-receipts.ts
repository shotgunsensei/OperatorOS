function record(value:unknown):Record<string,unknown>|null{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}
const nullableText=(value:unknown)=>value===null||typeof value==='string';
export function exactPrivateReport(value:unknown,id:string):boolean{
 const row=record(value);
 return !!row&&typeof id==='string'&&!!id&&row.id===id&&['received','under_review','closed'].includes(String(row.status))&&
  typeof row.version==='number'&&Number.isSafeInteger(row.version)&&row.version>0&&nullableText(row.update);
}
export function exactPrivateFollowup(value:unknown,id:string,note:string):boolean{
 const row=record(value);
 return !!row&&!!id&&row.id===id&&row.note===note&&typeof row.receivedAt==='string'&&Number.isFinite(Date.parse(row.receivedAt));
}
export function exactPrivateReview(value:unknown,id:string):boolean{
 const row=record(value);
 return !!row&&exactPrivateReport(row,id)&&typeof row.description==='string'&&nullableText(row.internalNote);
}
