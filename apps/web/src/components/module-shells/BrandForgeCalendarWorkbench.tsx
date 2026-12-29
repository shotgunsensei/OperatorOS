'use client';
import {useState,useRef,useEffect,type CSSProperties} from 'react';
import {CalendarDays,Clock3} from 'lucide-react';
import {getActiveTenantId,type BrandForgeCalendarItem,type BrandForgeCampaign,type BrandForgeCopyAsset} from '@/lib/auth';
type Row=BrandForgeCalendarItem;
type Draft={title:string;description:string;channel:string;time:string;status:Row['status']};
const panel:CSSProperties={display:'grid',gap:10,minWidth:0,maxWidth:'100%',boxSizing:'border-box',overflowWrap:'anywhere',padding:12,border:'1px solid #8976b1',borderRadius:10,background:'#171427',color:'#f5f3ff'};
const button:CSSProperties={minHeight:44,minWidth:0,maxWidth:'100%',boxSizing:'border-box',whiteSpace:'normal',padding:9,border:'1px solid #bea4ff',borderRadius:7,background:'#342750',color:'#fff'};
const field:CSSProperties={width:'100%',minWidth:0,maxWidth:'100%',boxSizing:'border-box',minHeight:44,padding:8,border:'1px solid #9589b0',borderRadius:7,background:'#0b0a13',color:'#fff'};
const statuses:Record<Row['status'],Row['status'][]>={
 idea:['idea','draft','cancelled'],draft:['draft','review','scheduled','cancelled'],review:['review','draft','scheduled','cancelled'],scheduled:['scheduled','review','cancelled'],published:['published'],cancelled:['cancelled','draft'],
};
function localInput(iso:string){const d=new Date(iso);const local=new Date(d.getTime()-d.getTimezoneOffset()*60000);return local.toISOString().slice(0,16);}
const fields=(r:Row):Draft=>({title:r.title,description:r.description??'',channel:r.channel??'',time:localInput(r.scheduledAt),status:r.status});
function normalizedText(s:string){return s.trim()||null;}
export default function BrandForgeCalendarWorkbench({tenantId,rows,campaigns,assets,canWrite,disabled,onChanged}:{tenantId:string;rows:Row[];campaigns:BrandForgeCampaign[];assets:BrandForgeCopyAsset[];canWrite:boolean;disabled:boolean;onChanged:(r:Row)=>void}){
 const [row,setRow]=useState<Row|null>(null),[draft,setDraft]=useState<Draft|null>(null),[selected,setSelected]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[uncertain,setUncertain]=useState(false);
 const active=useRef<AbortController|null>(null);useEffect(()=>()=>active.current?.abort(),[]);
 async function request(id:string,signal:AbortSignal,patch?:Record<string,unknown>){
  if(getActiveTenantId()!==tenantId)throw Error('Scope changed');
  const r=await fetch('/api/modules/brandforgeos/calendar-items/'+encodeURIComponent(id),{method:patch?'PATCH':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{'X-Tenant-Id':tenantId,...(patch?{'Content-Type':'application/json'}:{})},...(patch?{body:JSON.stringify(patch)}:{})});
  if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||getActiveTenantId()!==tenantId)throw Error('Unconfirmed');
  const data=await r.json() as Row;
  if(data.id!==id||!Number.isSafeInteger(data.version)||typeof data.title!=='string'||!Number.isFinite(Date.parse(data.scheduledAt))||!Object.hasOwn(statuses,data.status))throw Error('Invalid response');
  return data;
 }
 function run(fn:(signal:AbortSignal)=>Promise<void>){if(active.current||disabled)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');void fn(c.signal).catch(()=>{if(!c.signal.aborted){setError('Calendar revision could not be confirmed. Reload the exact saved item before another change.');setUncertain(true);}}).finally(()=>{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}});}
 function load(id:string){setSelected(id);if(row?.id!==id){setRow(null);setDraft(null);}if(!id)return;run(async signal=>{const r=await request(id,signal);if(!signal.aborted){setRow(r);setDraft(fields(r));setUncertain(false);onChanged(r);}});}
 function save(){if(!row||!draft||!canWrite||uncertain||row.status==='published')return;const prior=row,edit=draft;const title=edit.title.trim();if(!title)return;let scheduledAt=prior.scheduledAt;
  if(edit.time!==localInput(prior.scheduledAt)){const date=new Date(edit.time);if(!Number.isFinite(date.getTime())||localInput(date.toISOString())!==edit.time){setError('Choose a valid local calendar time.');return;}scheduledAt=date.toISOString();}
  const patch={expectedVersion:prior.version,title,description:normalizedText(edit.description),channel:normalizedText(edit.channel),scheduledAt,status:edit.status};
  run(async signal=>{const r=await request(prior.id,signal,patch);if(r.version!==prior.version+1||r.title!==patch.title||r.description!==patch.description||r.channel!==patch.channel||Date.parse(r.scheduledAt)!==Date.parse(scheduledAt)||r.status!==patch.status||r.brandId!==prior.brandId||r.campaignId!==prior.campaignId||r.copyAssetId!==prior.copyAssetId||r.itemType!==prior.itemType)throw Error('Unconfirmed');if(!signal.aborted){setRow(r);setDraft(fields(r));setNotice('Native content plan revision saved. No publication or external schedule was created.');onChanged(r);}});
 }
 const editable=canWrite&&!disabled&&!busy&&!uncertain&&row?.status!=='published';
 const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
 return <section aria-label="Content planning workbench" style={panel}>
 <header style={{...panel,background:'linear-gradient(105deg,#161025ed,#2b1b4599),url(/app-brand/brandforgeos-hero.webp) center/cover #25183d'}}><small>BRANDFORGE / CONTENT PRODUCTION</small><h3 style={{margin:0}}><CalendarDays size={18}/> Revise the actual content plan</h3><p style={{margin:0}}>Edit a native scheduled deliverable, production notes and review status without sending or publishing anything.</p></header>
 <label>Open saved calendar deliverable<select style={field} value={selected} disabled={busy||disabled} onChange={e=>load(e.target.value)}><option value="">Select a deliverable</option>{rows.map(r=><option key={r.id} value={r.id}>{r.title} ({r.status})</option>)}</select></label>
 {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}{selected&&<button type="button" style={button} disabled={busy||disabled} onClick={()=>load(selected)}>Reload saved calendar deliverable</button>}
 {row&&draft&&<><article aria-label="Private content production preview" style={{...panel,borderTop:'4px solid #c4a7ef'}}><small>INTERNAL PRODUCTION PLAN / NATIVE REVISION {row.version}</small><h3 style={{margin:0,fontSize:23}}>{draft.title}</h3><p style={{margin:0}}><Clock3 size={17}/> {draft.time.replace('T',' ')} ({zone})</p><strong>{draft.channel||'Channel not selected'} / {draft.status}</strong><p style={{whiteSpace:'pre-wrap'}}>{draft.description||'No production notes'}</p><small>Campaign: {campaigns.find(c=>c.id===row.campaignId)?.name??(row.campaignId?'Linked campaign':'Not linked')} / Copy: {assets.find(c=>c.id===row.copyAssetId)?.title??(row.copyAssetId?'Linked copy asset':'Not linked')}</small></article>
 {row.status==='published'?<p>Recorded external publication cannot be revised from the planning editor.</p>:<form style={panel} onSubmit={e=>{e.preventDefault();save();}}>
 <label>Deliverable name<input style={field} required maxLength={200} value={draft.title} disabled={!editable} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
 <label>Production notes<textarea style={field} rows={4} maxLength={6000} value={draft.description} disabled={!editable} onChange={e=>setDraft({...draft,description:e.target.value})}/></label>
 <label>Planned channel<input style={field} maxLength={60} value={draft.channel} disabled={!editable} onChange={e=>setDraft({...draft,channel:e.target.value})}/></label>
 <label>Planned local time ({zone})<input style={field} required type="datetime-local" value={draft.time} disabled={!editable} onChange={e=>setDraft({...draft,time:e.target.value})}/></label>
 <label>Internal planning status<select style={field} value={draft.status} disabled={!editable} onChange={e=>setDraft({...draft,status:e.target.value as Row['status']})}>{statuses[row.status].map(s=><option key={s}>{s}</option>)}</select></label>
 <button style={button} disabled={!editable||!draft.title.trim()}>Save native content plan revision</button></form>}</>}
 </section>;
}
