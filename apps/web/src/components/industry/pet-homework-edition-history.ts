type EditionRow={id:string;tenantId:string;kind:string;status:string;data:{topic?:unknown;revision?:unknown}};
export function olderPetHomeworkEditions<T extends EditionRow>(current:T,rows:readonly T[]):T[]{
  const currentRevision=current.data.revision,topic=current.data.topic;
  if(typeof currentRevision!=='number'||!Number.isSafeInteger(currentRevision)||typeof topic!=='string'||!topic)return [];
  const byRevision=new Map<number,T|null>();
  for(const row of rows){
    const revision=row.data.revision;
    if(row.kind!=='homework_edition'||row.tenantId!==current.tenantId||row.data.topic!==topic||
      typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<1||revision>=currentRevision)continue;
    byRevision.set(revision,byRevision.has(revision)||!['approved','retired'].includes(row.status)?null:row);
  }
  return [...byRevision.entries()].sort(([a],[b])=>b-a).flatMap(([,row])=>row?[row]:[]);
}
