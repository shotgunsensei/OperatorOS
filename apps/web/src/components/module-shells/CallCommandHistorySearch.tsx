'use client';
import {useState,useRef,useEffect,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {buttonStyles,semantic} from '@/lib/design-tokens';
import {aiHistoryOutcome,carrierHistoryOutcome,safeHistoryLineMask,transferHistoryOutcome} from './callcommand-live-history';
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
type Rows=Record<string,unknown>[];
type Filter={line:string;direction:string;outcome:string;search:string};
const initial={line:'',direction:'',outcome:'',search:''};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export default function CallCommandHistorySearch({numbers,onChoose}:{numbers:Rows;onChoose:(id:string)=>void}){
 const tenant=getActiveTenantId()??'',{user,captureIdentity}=useAuth(),[draft,setDraft]=useState<Filter>(initial),[basis,setBasis]=useState<Filter|null>(null),[items,setItems]=useState<Rows>([]),[next,setNext]=useState<string|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const ctl=useRef<AbortController|null>(null);useEffect(()=>()=>ctl.current?.abort(),[tenant,user]);
 const currentLines=numbers.filter(n=>uuid(n.id));
 function change(k:keyof Filter,v:string){ctl.current?.abort();ctl.current=null;setBusy(false);setDraft(f=>({...f,[k]:v}));setBasis(null);setItems([]);setNext(null);setMessage('');}
 async function read(f:Filter,after?:string){if(ctl.current||!tenant||!user||getActiveTenantId()!==tenant)return;
  const c=new AbortController(),identity=captureIdentity(user);ctl.current=c;setBusy(true);setMessage('');if(!after){setItems([]);setNext(null);setBasis(null);}
  const current=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenant;
  try{const query=new URLSearchParams(Object.entries(f).filter(([,v])=>v!==''));if(after)query.set('after',after);
   const r=await fetch('/api/modules/callcommand-ai/product/call-history?'+query,{credentials:'same-origin',signal:c.signal,cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant}});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error();
   const d=await r.json();if(!current())return;
   if(!Array.isArray(d.calls)||d.calls.length>50||d.calls.some((x:Record<string,unknown>)=>!uuid(x.id)||!uuid(x.channelId)||typeof x.createdAt!=='string'||!Number.isFinite(Date.parse(x.createdAt))||!['inbound','outbound'].includes(String(x.direction))||f.line&&x.channelId!==f.line||f.direction&&x.direction!==f.direction)||d.nextCursor!==null&&(!uuid(d.nextCursor)||d.nextCursor===after||d.calls.at(-1)?.id!==d.nextCursor))throw Error();
   const incoming=d.calls as Rows;setItems(prev=>after?[...new Map<unknown,Record<string,unknown>>([...prev,...incoming].map(x=>[x.id,x] as const)).values()]:incoming);setNext(d.nextCursor);setBasis(f);
   if(!d.calls.length)setMessage(after?'No more matching calls.':'No recorded live calls match these filters.');
  }catch{if(current()){setMessage('Could not verify recorded history. Search again.');setItems([]);setBasis(null);setNext(null);}}
  finally{if(ctl.current===c){ctl.current=null;if(current())setBusy(false);}}
 }
 function submit(e:FormEvent){e.preventDefault();void read({...draft,search:draft.search.trim()});}
 return <details><summary>Search full recorded call history</summary><section aria-label="Full recorded call history" style={{display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Find older saved live calls across the authorized business lines, including failed and unfinished calls. This does not contact the provider or place a call.</p>
  <form onSubmit={submit} style={{display:'grid',gap:8}}><label>Business line<select style={field} value={draft.line} onChange={e=>change('line',e.target.value)}><option value="">All authorized general lines</option>{currentLines.map(n=><option key={String(n.id)} value={String(n.id)}>{String(n.name??n.friendlyName??'Business line')} {safeHistoryLineMask(n.phoneMasked)??''}</option>)}</select></label>
   <label>Call direction<select style={field} value={draft.direction} onChange={e=>change('direction',e.target.value)}><option value="">All directions</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option></select></label>
   <label>Recorded outcome<select style={field} value={draft.outcome} onChange={e=>change('outcome',e.target.value)}><option value="">All outcomes</option><option value="failed">Call, AI or human transfer failure</option><option value="completed">Saved completed state</option><option value="unfinished">Saved unfinished state</option></select></label>
   <label>Caller, masked digits, summary or saved status<input type="search" style={field} maxLength={100} value={draft.search} onChange={e=>change('search',e.target.value)}/></label>
   <button style={button} disabled={busy}>Search recorded calls</button>
  </form>{message&&<p role="status">{message}</p>}
  {items.map(r=><article key={String(r.id)} style={{display:'grid',gap:5,border:'1px solid '+semantic.border,padding:10,borderRadius:8}}>
   <strong>{String(r.subjectName??safeHistoryLineMask(r.phoneMasked)??'Caller')}</strong><time dateTime={String(r.createdAt)}>{new Date(String(r.createdAt)).toLocaleString()}</time>
   <small>{String(r.direction)} - {carrierHistoryOutcome(r)} - {aiHistoryOutcome(r)}{transferHistoryOutcome(r)?' - '+transferHistoryOutcome(r):''}</small>{r.historicalLineRetired===true&&<small>Historical retired line: {String(r.historicalLineName??'Business number')}</small>}{typeof r.summary==='string'&&<p>{r.summary}</p>}
   <button type="button" style={button} disabled={busy} onClick={()=>onChoose(String(r.id))}>Review saved call {String(r.id).slice(-6).toUpperCase()}</button>
  </article>)}{next&&basis&&<button type="button" style={button} disabled={busy} onClick={()=>void read(basis,next)}>Load older matching calls</button>}
 </section></details>;
}
