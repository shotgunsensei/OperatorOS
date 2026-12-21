type Source={id:string;tenantId:string;kind:string;status:string;version:number};

/** The list is for exact review. Conflicting rows must be refreshed, not picked by array order. */
export function churchReadinessSourceIndex<T extends Source>(records:readonly T[],tenantId:string,kind:string,status:string){
 const index=new Map<string,T>(),seen=new Set<string>();
 for(const row of records){
  if(row.tenantId!==tenantId||row.kind!==kind||!row.id)continue;
  if(seen.has(row.id)){index.delete(row.id);continue;}
  seen.add(row.id);
  if(row.status===status&&Number.isSafeInteger(row.version)&&row.version>0)index.set(row.id,row);
 }
 return index;
}
