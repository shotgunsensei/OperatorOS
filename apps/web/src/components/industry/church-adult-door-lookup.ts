type Linked={accountId:string;rosterId:string;name:string};
const key=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase();
const idMatch=(row:Linked,value:string)=>value===key(row.rosterId)||value===key(row.rosterId.slice(0,8));
export function findDoorArrival(rows:Linked[],query:string):Linked[]{
 const value=key(query),words=value.split(/\s+/).filter(Boolean);
 return rows.filter(row=>idMatch(row,value)||words.every(word=>key(row.name).includes(word)));
}
type Review={state:'choose'|'ambiguous'|'inside'|'full'|'review';row?:Linked};
export function reviewDoorArrival(rows:Linked[],inside:string[],query:string,full:boolean):Review{
 if(full)return {state:'full'};
 const value=key(query);
 if(!value)return {state:'choose'};
 const exact=rows.filter(row=>idMatch(row,value)||key(row.name)===value);
 if(exact.length>1)return {state:'ambiguous'};
 if(exact.length!==1)return {state:'choose'};
 if(inside.includes(exact[0].rosterId))return {state:'inside'};
 return {state:'review',row:exact[0]};
}
