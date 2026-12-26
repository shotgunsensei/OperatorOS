type ChecklistAction={meetingId:string;meetingTitle:string;revision:number;itemId:string;topic:string;sourceOwnerId:string;
 sourceDueOn:string;sourceDigest:string;timing:string;dueTiming?:string;followthrough:null|{id:string;meetingId:string;revision:number;itemId:string;sourceDigest:string;officerId:string|null;dueOn:string;acknowledgedAt:string|null};completion?:{status?:string;evidenceDigest?:string}};
type ChecklistQueue={current:readonly unknown[];officers:readonly {id:string;name:string}[];more?:boolean};
type ChecklistRow={meetingId:string;revision:number;itemId:string;sourceDigest:string;followId:string|null;officerId:string|null;acknowledgedAt:string|null;
 evidenceDigest:string|null;meeting:string;topic:string;officer:string;due:string;timing:string;stage:string};
type Checklist={rows:ChecklistRow[];partial:boolean};
const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
const date=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const digest=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const timingLabels:Record<string,string>={overdue:'Overdue',due:'Due today',upcoming:'Upcoming'};
export function boardOpenChecklist(queue:ChecklistQueue|null):Checklist|null{
 if(!queue||!Array.isArray(queue.current)||!Array.isArray(queue.officers)||queue.more!==undefined&&typeof queue.more!=='boolean')return null;
 const officials=new Map<string,string>();
 for(const officer of queue.officers){
  if(!officer||!text(officer.id)||!text(officer.name)||officials.has(officer.id))return null;
  officials.set(officer.id,officer.name);
 }
 const rows:ChecklistRow[]=[],seen=new Set<string>(),followIds=new Set<string>();
 for(const value of queue.current){
  if(!value||typeof value!=='object')return null;
  const row=value as ChecklistAction;
  if(!text(row.meetingId)||!text(row.meetingTitle)||!Number.isInteger(row.revision)||row.revision<1||!text(row.itemId)||!text(row.topic)||!date(row.sourceDueOn)||!digest(row.sourceDigest))return null;
  const key=JSON.stringify([row.meetingId,row.revision,row.itemId]);
  if(seen.has(key))return null;
  seen.add(key);
  const follow=row.followthrough;
  if(follow!==null){
   if(!follow||!text(follow.id)||followIds.has(follow.id)||follow.meetingId!==row.meetingId||follow.revision!==row.revision||follow.itemId!==row.itemId||follow.sourceDigest!==row.sourceDigest||!date(follow.dueOn)||follow.acknowledgedAt!==null&&(!text(follow.acknowledgedAt)||!Number.isFinite(Date.parse(follow.acknowledgedAt))))return null;
   followIds.add(follow.id);
  }
  const acknowledged=Boolean(follow?.acknowledgedAt),status=row.completion?.status;
  if(follow&&acknowledged&&status==='internally-reviewed')continue;
  const stage=!follow?'Needs follow-through assignment':!acknowledged?
   status==='submitted'||status==='returned'||status==='internally-reviewed'?'Evidence unavailable':'Acknowledgment pending':
   status==='none'?'Needs completion evidence':status==='submitted'?'Awaiting independent review':status==='returned'?'Correction required':'Evidence unavailable';
  const officerId=follow?follow.officerId:row.sourceOwnerId;
  const label=officerId&&officials.get(officerId);
  const sameNames=label?[...officials.values()].filter(name=>name.normalize('NFKC').trim().toLowerCase()===label.normalize('NFKC').trim().toLowerCase()).length:0;
  rows.push({meetingId:row.meetingId,revision:row.revision,itemId:row.itemId,sourceDigest:row.sourceDigest,followId:follow?.id??null,officerId:officerId??null,acknowledgedAt:follow?.acknowledgedAt??null,
   evidenceDigest:row.completion?.evidenceDigest??null,meeting:row.meetingTitle,topic:row.topic,
   officer:label?(sameNames>1?label+' · '+officerId:label):'Officer unavailable or not verified',due:follow?.dueOn??row.sourceDueOn,
   timing:timingLabels[row.dueTiming??row.timing]??'Date status unavailable',stage});
 }
 rows.sort((a,b)=>a.due.localeCompare(b.due)||a.meeting.localeCompare(b.meeting)||a.topic.localeCompare(b.topic)||a.meetingId.localeCompare(b.meetingId)||a.revision-b.revision||a.itemId.localeCompare(b.itemId));
 return {rows,partial:queue.more===true};
}
export function sameBoardChecklist(left:Checklist|null,right:Checklist|null):boolean{return !!left&&!!right&&JSON.stringify(left)===JSON.stringify(right);}
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function printBoardChecklist(report:Checklist):string{
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Open board actions</title><style>body{font:14px system-ui;margin:24px;color:#17202a}article{border:1px solid #777;padding:12px;margin:12px 0;break-inside:avoid}p{white-space:pre-wrap;overflow-wrap:anywhere}.line{border-bottom:1px solid #aaa;height:28px}@media print{body{margin:8mm}}</style></head><body><h1>Open board action checklist</h1><p>Internal working copy of loaded current signed actions only. Contains board topics and officer names; keep restricted. Not signed minutes, approval, evidence of completion or a complete ledger. Record action updates in OperatorOS. No notices sent.</p>'+
 (report.partial?'<p><strong>Partial queue: additional actions may exist. Refresh OperatorOS for current status.</strong></p>':'')+
 report.rows.map(row=>'<article><h2>'+esc(row.topic)+'</h2><p>'+esc(row.meeting)+' · Signed version '+row.revision+'</p><p>'+esc(row.officer)+' · Due '+esc(row.due)+' · '+esc(row.timing)+'</p><p>'+esc(row.stage)+'</p><strong>Next discussion / follow-up</strong><div class="line"></div><div class="line"></div></article>').join('')+'</body></html>';
}
