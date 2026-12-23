type Visit={id:string;tenantId:string;kind:string;title:string;version:number;status:string;data:Record<string,unknown>};
const visitFields=['petId','date','startTime','duration','staff','location','roomId','workerQualificationId','packageId','serviceType','visitSeriesId','seriesOriginalDate'] as const;
const matchFields=(a:Record<string,unknown>,b:Record<string,unknown>)=>visitFields.every(key=>(a[key]??null)===(b[key]??null));
export function exactBookedVisit(before:Visit,current:Visit|undefined,tenantId:string):current is Visit{
 return Boolean(current&&current.data&&before.kind==='service_booking'&&before.status==='booked'&&before.tenantId===tenantId&&
 current.id===before.id&&current.tenantId===tenantId&&current.kind===before.kind&&current.title===before.title&&
 current.version===before.version&&current.status==='booked'&&matchFields(before.data,current.data));
}
export function confirmsPetVisitTransition(before:Visit,status:'booked'|'arrived'|'no_show',changes:Record<string,unknown>,saved:Visit):boolean{
 return Boolean(saved&&saved.data&&before.kind==='service_booking'&&before.status==='booked'&&saved.id===before.id&&
 saved.tenantId===before.tenantId&&saved.kind===before.kind&&saved.title===before.title&&
 saved.version===before.version+1&&saved.status===status&&matchFields({...before.data,...changes},saved.data));
}
