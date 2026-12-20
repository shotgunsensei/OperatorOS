type TaskIdentity={id:string;version:number;due:string;projectId:string;correctionId:string;
 correctionVersion:number;instruction:string;workerNote:string|null};
type ResolvedTask=TaskIdentity&{status:'resolved';current:true;managerNote:string};
type Witness={asOf:string;through:string;sha256:string;reviewId:string};

function record(value:unknown):Record<string,unknown>|undefined{
 return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
}

export function matchesDeadlineResolutionReceipt(value:unknown,task:TaskIdentity,note:string):value is ResolvedTask{
 const row=record(value);
 return !!row&&row.id===task.id&&row.version===task.version+1&&row.current===true&&row.status==='resolved'&&
  row.due===task.due&&row.projectId===task.projectId&&row.correctionId===task.correctionId&&
  row.correctionVersion===task.correctionVersion&&row.instruction===task.instruction&&
  row.workerNote===task.workerNote&&row.managerNote===note;
}

export function findDeadlineResolutionReceipt(value:unknown,witness:Witness,task:TaskIdentity,note:string):ResolvedTask|undefined{
 const desk=record(value);
 if(!desk||desk.asOf!==witness.asOf||desk.through!==witness.through||!Array.isArray(desk.groups))return;
 const groups=desk.groups.map(record).filter(group=>group?.due===task.due);
 if(groups.length!==1)return;
 const group=groups[0];
 if(!group||group.sha256!==witness.sha256||record(group.current)?.id!==witness.reviewId||!Array.isArray(group.followThrough))return;
 const rows=group.followThrough.map(record).filter(row=>row?.id===task.id);
 return rows.length===1&&matchesDeadlineResolutionReceipt(rows[0],task,note)?rows[0]:undefined;
}
