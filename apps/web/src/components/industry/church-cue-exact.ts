type Data=Record<string,unknown>;
type RecordBasis={id:string;tenantId:string;kind:string;title:string;version:number;status:string;data:Data};
const cueFields=['serviceId','time','owner','instruction'] as const;
const sameCueData=(a:Data,b:Data)=>cueFields.every(key=>a[key]===b[key]);
function scoped(service:RecordBasis,cue:RecordBasis,tenant:string){
 return service.kind==='service'&&service.status==='planned'&&service.tenantId===tenant&&
  cue.kind==='service_cue'&&cue.tenantId===tenant&&cue.data?.serviceId===service.id&&
  ['waiting','done'].includes(cue.status);
}
export function currentChurchCue(service:RecordBasis,before:RecordBasis,current:RecordBasis|undefined,tenant:string):boolean{
 return !!current&&scoped(service,before,tenant)&&scoped(service,current,tenant)&&before.id===current.id&&
   before.title===current.title&&before.version===current.version&&before.status===current.status&&sameCueData(before.data,current.data);
}
export function confirmsChurchCue(service:RecordBasis,before:RecordBasis,status:'waiting'|'done',saved:RecordBasis):boolean{
 return !!saved&&scoped(service,before,service.tenantId)&&scoped(service,saved,service.tenantId)&&
   saved.id===before.id&&saved.title===before.title&&saved.version===before.version+1&&
   status!==before.status&&saved.status===status&&sameCueData(before.data,saved.data);
}
export function confirmsNewChurchCue(service:RecordBasis,title:string,data:Data,existingIds:string[],saved:RecordBasis):boolean{
 return !!saved&&scoped(service,saved,service.tenantId)&&!!saved.id&&!existingIds.includes(saved.id)&&
  saved.title===title&&saved.version===1&&saved.status==='waiting'&&sameCueData(data,saved.data);
}
