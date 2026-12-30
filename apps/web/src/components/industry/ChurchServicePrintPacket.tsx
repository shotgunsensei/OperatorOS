'use client';
import {useEffect,useRef,useState} from 'react';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId,industryOperationsApi,type IndustryRecord} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
type Cue={id:string;version:number;time:string;title:string;status:string;duration:string;instruction:string};
type Slot={id:string;version:number;title:string;status:string};
type Blocker={id:string;version:number;due:string;status:string};
type Plan={serviceId:string;serviceVersion:number;title:string;date:string;time:string;location:string;cues:Cue[];roles:Slot[];blockers:Blocker[]};
const val=(r:IndustryRecord,k:string)=>String(r.data[k]??'');
const compare=(a:{id:string},b:{id:string})=>a.id.localeCompare(b.id);
const time=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const date=/^\d{4}-\d{2}-\d{2}$/;
const stage=(s:string)=>s.replaceAll('_',' ');
function plan(service:IndustryRecord,rows:readonly IndustryRecord[],instructions:boolean):Plan|null{
 if(service.kind!=='service'||service.status!=='planned'||!date.test(val(service,'date'))||!time.test(val(service,'time'))||!Number.isSafeInteger(service.version)||service.version<1)return null;
 const linked=rows.filter(r=>r.data.serviceId===service.id&&['service_cue','coverage','service_blocker'].includes(r.kind));
 if(linked.length>1000||linked.some(r=>r.tenantId!==service.tenantId||!Number.isSafeInteger(r.version)||r.version<1)||new Set(linked.map(r=>r.id)).size!==linked.length)return null;
 const cues=linked.filter(r=>r.kind==='service_cue').map(r=>({id:r.id,version:r.version,time:val(r,'time'),title:r.title,status:r.status,duration:val(r,'durationMinutes'),instruction:instructions?val(r,'instruction'):''})).sort((a,b)=>a.time.localeCompare(b.time)||compare(a,b));
 const roles=linked.filter(r=>r.kind==='coverage').map(r=>({id:r.id,version:r.version,title:r.title,status:r.status})).sort((a,b)=>a.title.localeCompare(b.title)||compare(a,b));
 const blockers=linked.filter(r=>r.kind==='service_blocker').map(r=>({id:r.id,version:r.version,due:val(r,'due'),status:r.status})).sort((a,b)=>a.due.localeCompare(b.due)||compare(a,b));
 if(cues.some(c=>!time.test(c.time)||!(c.duration===''||/^[1-9]\d{0,2}$/.test(c.duration)&&Number(c.duration)<=180)||!['waiting','live','done','skipped'].includes(c.status))||
    roles.some(r=>!['open','assigned','confirmed'].includes(r.status))||blockers.some(b=>!date.test(b.due)||!['open','resolved','exception'].includes(b.status)))return null;
 return {serviceId:service.id,serviceVersion:service.version,title:service.title,date:val(service,'date'),time:val(service,'time'),location:val(service,'location'),cues,roles,blockers};
}
const entities:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>entities[c]);
function html(p:Plan,instructions:boolean){
 const table=(headers:string[],body:string)=>'<table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table>';
 const cells=(cols:string[])=>'<tr>'+cols.map(c=>'<td>'+esc(c)+'</td>').join('')+'</tr>';
 const cues=p.cues.length?table(['Local time','Cue','Planned minutes','Recorded state',...(instructions?['Operational instructions']:[])],p.cues.map(c=>cells([c.time,c.title,c.duration||'Not recorded',stage(c.status),...(instructions?[c.instruction||'Not recorded']:[])])).join('')):'<p>No cues recorded in this plan.</p>';
 const roles=p.roles.length?table(['Role title','Recorded state'],p.roles.map(r=>cells([r.title,stage(r.status)])).join('')):'<p>No roles recorded; coverage is unknown.</p>';
 const blockers=p.blockers.length?table(['Internal due date','Recorded state'],p.blockers.map(b=>cells([b.due,b.status==='exception'?'Manager exception — not resolved':stage(b.status)])).join('')):'<p>No blockers recorded in this copy; this is not readiness clearance.</p>';
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Service run sheet</title><style>body{margin:0 auto;max-width:1000px;padding:22px;font:15px/1.5 system-ui,sans-serif;color:#132b3d;background:white}header{background:#183b4c;color:#fff;padding:26px;border-radius:12px}h1{margin:4px 0;font-size:29px}h2{border-bottom:2px solid #76b9ad}table{border-collapse:collapse;width:100%;margin-bottom:18px}th,td{text-align:left;vertical-align:top;padding:9px;border-bottom:1px solid #beced4;overflow-wrap:anywhere}th{background:#edf5f4}aside{border:2px solid #76b9ad;padding:16px;margin:16px 0}tr{break-inside:avoid}thead{display:table-header-group}@media print{body{padding:0}header{background:white;color:#183b4c;border:2px solid #183b4c}h2{break-after:avoid}}</style><header><small>OPERATOROS / CHURCH OPS</small><h1>'+esc(p.title)+'</h1><p>'+esc(p.date+' · '+p.time+' local · '+p.location)+'</p><small>Planned service v'+p.serviceVersion+' · Prepared '+esc(new Date().toISOString())+'</small></header><aside>Internal operational snapshot. Not a current authorization, attendance record, staffing or safety clearance. Confirm changes in OperatorOS. No volunteer names, private care, contacts or credentials are included intentionally; review local copies before distributing.</aside><h2>Run of show</h2>'+cues+'<h2>Coverage roles</h2>'+roles+'<h2>Readiness blockers</h2>'+blockers+'</html>';
}
export default function ChurchServicePrintPacket({service,records,disabled}:{service:IndustryRecord;records:IndustryRecord[];disabled:boolean}){
 const {user,captureIdentity}=useAuth(),tenant=service.tenantId,scope=JSON.stringify([tenant,service.id,service.version,user?.id]),currentScope=useRef(scope);currentScope.current=scope;
 const active=useRef<AbortController|null>(null),[busy,setBusy]=useState(false),[instructions,setInstructions]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{setBusy(false);setInstructions(false);setMessage('');return()=>{active.current?.abort();active.current=null;};},[scope]);
 async function print(){
  if(disabled||!user||active.current||!navigator.onLine||getActiveTenantId()!==tenant)return;
  const loaded=plan(service,records,instructions);if(!loaded){setMessage('The exact planned service or its recorded rows need a refresh.');return;}
  const controller=new AbortController(),identity=captureIdentity(user),current=()=>identity()&&currentScope.current===scope&&!controller.signal.aborted&&getActiveTenantId()===tenant&&document.visibilityState==='visible';
  active.current=controller;setBusy(true);setMessage('');
  try{
   let cursor:string|undefined;const cursors=new Set<string>(),all=new Map<string,IndustryRecord>();
   do{
    const page=await industryOperationsApi.list('church-ops',tenant,cursor,controller.signal);
    if(!current())return;
    if(page.capabilities?.manager!==true||!Array.isArray(page.records)||page.records.some(r=>r.tenantId!==tenant||all.has(r.id)))throw Error('Current manager record review unavailable.');
    for(const r of page.records)all.set(r.id,r);
    if(all.size>15000||cursors.size>75)throw Error('The workspace exceeds this bounded print review.');
    if(page.nextCursor!==null&&(typeof page.nextCursor!=='string'||!page.nextCursor||cursors.has(page.nextCursor)))throw Error('Could not finish the current record review.');
    cursor=page.nextCursor??undefined;if(cursor)cursors.add(cursor);
   }while(cursor);
   const exact=all.get(service.id),fresh=exact&&plan(exact,[...all.values()],instructions);
   if(!fresh||JSON.stringify(fresh)!==JSON.stringify(loaded))throw Error('The service plan changed. Refresh the workspace before printing.');
   if(!current())return;
   const url=URL.createObjectURL(new Blob([html(fresh,instructions)],{type:'text/html;charset=utf-8'}));try{const a=document.createElement('a');a.href=url;a.download='church-service-run-sheet.html';document.body.appendChild(a);a.click();a.remove();}finally{setTimeout(()=>URL.revokeObjectURL(url),30_000);}
   setMessage('Printable internal run sheet downloaded. This is a dated copy, not a current clearance.');
  }catch(e){if(current())setMessage(e instanceof Error?e.message:'Could not verify the currently recorded service.');}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 return <details><summary>Print the current service run sheet</summary><section aria-label="Print current manager service run sheet" style={{...cardStyle,display:'grid',gap:8,minWidth:0}}>
  <p>Download a clean internal printable schedule, recorded coverage roles and blocker statuses from freshly checked records. No participant roster or private care information. Use the live workspace for current status.</p>
  <label><input type="checkbox" checked={instructions} disabled={busy||disabled} onChange={e=>setInstructions(e.target.checked)}/> Include reviewed operational cue instructions (internal use only).</label>
  <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={disabled||busy||!user||service.status!=='planned'} onClick={()=>void print()}>Download reviewed printable run sheet</button>
  {message&&<p role="status">{message}</p>}
 </section></details>;
}
