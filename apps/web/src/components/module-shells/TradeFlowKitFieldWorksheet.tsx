'use client';

import {useEffect,useRef,useState} from 'react';
import {Download,ClipboardList} from 'lucide-react';
import {getActiveTenantId,type TradeFlowKitJob} from '@/lib/auth';

type Task={id:string;version:number;title:string;description:string|null;status:string;dueAt:string|null};
type Worksheet={id:string;customerId:string;customerName:string;number:number|null;title:string;description:string|null;status:string;priority:string;version:number;scheduledStart:string|null;scheduledEnd:string|null;capturedAt:string;tasks:Task[]};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const date=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const optionalDate=(v:unknown)=>v===null||date(v);
const optionalText=(v:unknown)=>v===null||typeof v==='string';
const escape=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const local=(s:string|null)=>s?new Date(s).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'Not recorded';
const statuses=['todo','in_progress','blocked','completed','canceled'];
const panel={display:'grid',gap:8,minWidth:0,border:'1px solid var(--tfk-border,#8795a8)',borderRadius:12,padding:12};

function documentHtml(w:Worksheet){
 const job=w.number===null?'Unnumbered job':'Job #'+w.number;
 const tasks=w.tasks.map((t,i)=>`<tr><td>${i+1}</td><td><strong>${escape(t.title)}</strong><div class="desc">${escape(t.description)}</div><small>Revision ${t.version} · Due ${escape(local(t.dueAt))}</small></td><td>${escape(t.status.replaceAll('_',' '))}</td><td class="notes">□ Done &nbsp; □ Blocked &nbsp; □ Not performed<br><br>Actual observation: ________________________</td></tr>`).join('');
 const facts=[['Customer',w.customerName],['Job',job+' · '+w.title],['Recorded status',w.status.replaceAll('_',' ')+' · '+w.priority],['Appointment start',local(w.scheduledStart)],['Appointment end',local(w.scheduledEnd)],['Snapshot',local(w.capturedAt)+' ('+Intl.DateTimeFormat().resolvedOptions().timeZone+') · revision '+w.version],['Reference',w.id]];
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>TradeFlowKit field worksheet · ${escape(job)}</title><style>body{font:14px system-ui,sans-serif;color:#172834;max-width:920px;margin:24px auto;padding:0 16px}header{border-bottom:3px solid #236c64}h1{margin:12px 0}h2{font-size:18px}small{color:#42545b}dl{display:grid;grid-template-columns:1fr 2fr;gap:6px;margin:12px 0}dt{font-weight:bold}dd{margin:0;overflow-wrap:anywhere}.desc{white-space:pre-wrap;overflow-wrap:anywhere}table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid #8d9ba2;padding:8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}thead{display:table-header-group}tr{break-inside:avoid}th:first-child{width:5%}th:nth-child(2){width:35%}th:nth-child(3){width:15%}.notes{min-height:54px}.blank{border-bottom:1px solid #8d9ba2;height:36px}.notice{background:#eef6f3;padding:10px;border:1px solid #9abdb5}@media print{body{margin:0;padding:0;max-width:none;font-size:11pt}.screen{display:none}header{break-after:avoid}}</style></head><body><header><small>TRADEFLOWKIT · INTERNAL FIELD OPERATIONS</small><h1>Field work worksheet</h1></header><p class="notice"><strong>Offline work aid, not a completion receipt.</strong> This captured snapshot excludes quote follow-up tasks, customer contact data and billing information. Confirm the actual service location and current dispatch separately. Handwritten observations must be reviewed against the current native job before recording work. No data is synced by this file.</p><p class="screen">Use your browser's Print command to print or save a PDF. Keep this private worksheet within your approved business storage.</p><dl>${facts.map(([k,v])=>`<dt>${escape(k)}</dt><dd>${escape(v)}</dd>`).join('')}</dl><h2>Recorded scope</h2><div class="desc">${escape(w.description||'No scope description recorded.')}</div><h2>Service work steps (${w.tasks.length})</h2>${tasks?'<table><thead><tr><th>#</th><th>Work step</th><th>Recorded state</th><th>Actual field notes</th></tr></thead><tbody>'+tasks+'</tbody></table>':'<p>No service work steps were recorded in this snapshot. Confirm actual scope before work.</p>'}<h2>Actual outcome / items still outstanding</h2><div class="blank"></div><div class="blank"></div><div class="blank"></div><h2>Technician / actual visit date</h2><div class="blank"></div><p><small>This is not a signature, customer acceptance, invoice, payment, or recorded job status change.</small></p></body></html>`;
}

export default function TradeFlowKitFieldWorksheet({tenantKey,job,pending}:{tenantKey:string;job:TradeFlowKitJob;pending:boolean}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const alive=useRef(true),running=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const current=()=>alive.current&&getActiveTenantId()===tenantKey;
 async function download(){
  if(!current()||pending||running.current)return;
  running.current=true;setBusy(true);setError('');setNotice('');
  try{
   const response=await fetch('/api/modules/tradeflowkit/jobs/'+encodeURIComponent(job.id)+'/field-worksheet?version='+job.version,{credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenantKey}});
   if(!current())return;
   const w:Worksheet=await response.json();
   if(!current())return;
   if(!response.ok||w.id!==job.id||w.customerId!==job.customerId||w.version!==job.version||w.title!==job.title||w.status!==job.status||w.priority!==job.priority||typeof w.customerName!=='string'||!w.customerName.trim()||!optionalText(w.description)||!(w.number===null||Number.isSafeInteger(w.number))||!optionalDate(w.scheduledStart)||!optionalDate(w.scheduledEnd)||!date(w.capturedAt)||!Array.isArray(w.tasks)||w.tasks.length>100||new Set(w.tasks.map(t=>t.id)).size!==w.tasks.length||!w.tasks.every(t=>uuid.test(t.id)&&Number.isSafeInteger(t.version)&&t.version>0&&typeof t.title==='string'&&optionalText(t.description)&&statuses.includes(t.status)&&optionalDate(t.dueAt)))throw Error('A complete current worksheet could not be confirmed. Refresh the job and review its current work steps.');
   const url=URL.createObjectURL(new Blob([documentHtml(w)],{type:'text/html;charset=utf-8'}));
   try{const a=document.createElement('a');a.href=url;a.download='tradeflowkit-field-'+job.id+'-r'+job.version+'.html';a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setNotice('Current private worksheet downloaded. Open the file and print or save as PDF. Record actual outcomes in the native job after reviewing current work.');
  }catch(e){if(current())setError(e instanceof Error?e.message:'Worksheet unavailable.');}finally{running.current=false;if(current())setBusy(false);}
 }
 if(!['quoted','scheduled','in_progress'].includes(job.status))return null;
 return <section style={panel} aria-label="Field work worksheet" data-testid="tradeflowkit-field-worksheet"><div style={{display:'flex',alignItems:'center',gap:8}}><ClipboardList size={20} aria-hidden="true"/><strong>Take this work order into the field</strong></div><small>Download a printable, offline checklist with the exact current job scope and native service tasks. No status is changed; notes stay on paper until you review and record them here.</small><button type="button" className="secondary" style={{minHeight:44}} disabled={pending||busy} onClick={()=>void download()}><Download size={16}/>{busy?'Verifying current worksheet…':'Download private field worksheet'}</button>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}</section>;
}
