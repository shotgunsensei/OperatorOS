type Data=Record<string,unknown>;
type Order={tenantId:string;id:string;kind:string;title:string;status:string;version:number;data:Data};
const fields=['unitId','dueDate','scheduledDate','assignee','priority','category','description','resolution','reviewNote','assetId','assetVersion','assetReviewConfirmed'] as const;
const same=(a:Data,b:Data)=>fields.every(k=>(a[k]??null)===(b[k]??null));
export function currentMaintenanceOrder(before:Order,current:Order|undefined,tenantId:string):boolean{
 return !!current&&before.kind==='maintenance'&&before.tenantId===tenantId&&current.kind===before.kind&&
 current.tenantId===tenantId&&current.id===before.id&&current.title===before.title&&current.status===before.status&&
 current.version===before.version&&same(current.data,before.data);
}
export function confirmsMaintenanceChange(before:Order,status:string,changes:Data,saved:Order):boolean{
 return !!saved&&before.kind==='maintenance'&&saved.kind===before.kind&&saved.tenantId===before.tenantId&&saved.id===before.id&&
 saved.title===before.title&&saved.status===status&&saved.version===before.version+1&&same({...before.data,...changes},saved.data);
}
export function confirmsNewMaintenanceOrder(tenantId:string,title:string,data:Data,existingIds:string[],saved:Order):boolean{
 return !!saved&&saved.tenantId===tenantId&&saved.kind==='maintenance'&&saved.status==='reported'&&saved.version===1&&
 !!saved.id&&!existingIds.includes(saved.id)&&saved.title===title&&same(data,saved.data);
}
