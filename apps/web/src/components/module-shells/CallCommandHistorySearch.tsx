'use client';
import {useState,useRef,useEffect,useCallback,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {buttonStyles,semantic} from '@/lib/design-tokens';
import {aiHistoryOutcome,carrierHistoryOutcome,safeHistoryLineMask,transferHistoryOutcome} from './callcommand-live-history';
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
type Rows=Record<string,unknown>[];
type Filter={line:string;direction:string;outcome:string;search:string;fromDay:string;throughDay:string;association:string;associationRevision:string;callerConfirmation:string};
const initial={line:'',direction:'',outcome:'',search:'',fromDay:'',throughDay:'',association:'',associationRevision:'',callerConfirmation:''};
const localDay=(d:Date)=>[String(d.getFullYear()).padStart(4,'0'),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
function localBoundary(value:string,next=false){if(!value)return '';if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw Error('Invalid date');const d=new Date(value+'T00:00:00');if(!Number.isFinite(d.getTime())||localDay(d)!==value)throw Error('Invalid date');if(next)d.setDate(d.getDate()+1);return d.toISOString();}
const callerConfirmationLabels:Record<string,string>={'matched-current':'Code matched — current association (routing only)',guest:'Guest — no current identity asserted','association-changed':'Prior match — current association changed or revoked',pending:'Confirmation pending',unconfirmed:'Confirmation evidence unverified','not-recorded':'No recorded confirmation result'};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
export default function CallCommandHistorySearch({numbers,onChoose,onReviewHere,canAdmin=false}:{numbers:Rows;onChoose:(id:string)=>void;onReviewHere?:(id:string)=>void;canAdmin?:boolean}){
 const tenant=getActiveTenantId()??'',{user,captureIdentity}=useAuth(),[draft,setDraft]=useState<Filter>(initial),[basis,setBasis]=useState<Filter|null>(null),[items,setItems]=useState<Rows>([]),[next,setNext]=useState<string|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const ctl=useRef<AbortController|null>(null),initialLink=useRef<string|null>(null),details=useRef<HTMLDetailsElement|null>(null);useEffect(()=>()=>{ctl.current?.abort();ctl.current=null;initialLink.current=null;},[tenant,user]);
 const currentLines=numbers.filter(n=>uuid(n.id));
 function update(values:Partial<Filter>){ctl.current?.abort();ctl.current=null;setBusy(false);setDraft(f=>({...f,...values}));setBasis(null);setItems([]);setNext(null);setMessage('');}
 function change(k:keyof Filter,v:string){update({[k]:v});}
 function preset(days:number,yesterday=false){const end=new Date();if(yesterday)end.setDate(end.getDate()-1);const start=new Date(end);start.setDate(start.getDate()-(days-1));update({fromDay:localDay(start),throughDay:localDay(end)});}
 const read=useCallback(async(f:Filter,after?:string)=>{if(ctl.current||!tenant||!user||getActiveTenantId()!==tenant||!navigator.onLine||document.hidden)return;
  const c=new AbortController(),identity=captureIdentity(user);ctl.current=c;setBusy(true);setMessage('');if(!after){setItems([]);setNext(null);setBasis(null);}
  const current=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenant&&navigator.onLine&&!document.hidden;
  try{const {fromDay,throughDay,...filters}=f;const from=localBoundary(fromDay),before=localBoundary(throughDay,true);if(from&&before&&Date.parse(from)>=Date.parse(before))throw Error('Invalid dates');const query=new URLSearchParams(Object.entries({...filters,from,before}).filter(([,v])=>v!==''));if(after)query.set('after',after);
   const r=await fetch('/api/modules/callcommand-ai/product/call-history?'+query,{credentials:'same-origin',signal:c.signal,cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant}});
   if(!r.ok||!r.headers.get('cache-control')?.includes('no-store'))throw Error();
   const d=await r.json();if(!current())return;
   if(f.association&&(d.associationScope?.id!==f.association||d.associationScope?.revision!==Number(f.associationRevision)))throw Error();
   if(!Array.isArray(d.calls)||d.calls.length>50||d.calls.some((x:Record<string,unknown>)=>!uuid(x.id)||!uuid(x.channelId)||typeof x.createdAt!=='string'||!Number.isFinite(Date.parse(x.createdAt))||!['inbound','outbound'].includes(String(x.direction))||f.line&&x.channelId!==f.line||f.direction&&x.direction!==f.direction||x.callerConfirmation!==undefined&&(typeof x.callerConfirmation!=='string'||!Object.hasOwn(callerConfirmationLabels,x.callerConfirmation))||f.callerConfirmation&&x.callerConfirmation!==f.callerConfirmation||from&&Date.parse(x.createdAt)<Date.parse(from)||before&&Date.parse(x.createdAt)>=Date.parse(before))||d.nextCursor!==null&&(!uuid(d.nextCursor)||d.nextCursor===after||d.calls.at(-1)?.id!==d.nextCursor))throw Error();
   const incoming=d.calls as Rows;setItems(prev=>after?[...new Map<unknown,Record<string,unknown>>([...prev,...incoming].map(x=>[x.id,x] as const)).values()]:incoming);setNext(d.nextCursor);setBasis(f);
   if(!d.calls.length)setMessage(after?'No more matching calls.':'No recorded live calls match these filters.');
  }catch{if(current()){setMessage('Could not verify recorded history. Search again.');setItems([]);setBasis(null);setNext(null);}}
  finally{if(ctl.current===c){ctl.current=null;if(current())setBusy(false);}}
 },[tenant,user,captureIdentity]);
 useEffect(()=>{
  if(!tenant||!user)return;const query=new URLSearchParams(window.location.search);if(!query.has('line')&&!query.has('association'))return;
  const line=query.get('line')??'',association=query.get('association')??'',associationRevision=query.get('associationRevision')??'',key=tenant+':'+line+':'+association+':'+associationRevision;if(initialLink.current===key)return;initialLink.current=key;
  if(details.current)details.current.open=true;
  if(query.has('line')&&!uuid(line)){setMessage('Requested business line reference is invalid. Choose a current line before searching.');return;}
  if(query.has('association')&&(!canAdmin||!uuid(association)||!/^\d{1,10}$/.test(associationRevision)||Number(associationRevision)<1||Number(associationRevision)>2147483646)){setMessage('Requested active caller association cannot be reviewed. Return to Security Confirmation or explicitly search ordinary history.');return;}
  const first={...initial,line,association,associationRevision,direction:association?'inbound':''};setDraft(first);void read(first);
 },[tenant,user,read,canAdmin]);
 // These are exact signed history queries, not simulated calls and not dispatch.
 function operationalSearch(outcome:string,days:number,callerConfirmation=''){
   if(ctl.current||!tenant||!user)return;
   const end=new Date(),start=new Date(end);start.setDate(start.getDate()-(days-1));
   const f={...draft,fromDay:localDay(start),throughDay:localDay(end),outcome,callerConfirmation,search:''};
   setDraft(f);void read(f);
 }
 useEffect(()=>{const clear=()=>{ctl.current?.abort();ctl.current=null;setBusy(false);setItems([]);setNext(null);setBasis(null);setMessage('');setDraft(initial);};
  const hide=()=>{if(document.hidden)clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hide);
  return()=>{window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hide);};
 },[tenant,user]);
 function submit(e:FormEvent){e.preventDefault();if(draft.fromDay&&draft.throughDay&&draft.fromDay>draft.throughDay){setMessage('Choose an end date on or after the start date.');return;}void read({...draft,search:draft.search.trim()});}
 return <details ref={details}><summary>Search full recorded call history</summary><section aria-label="Full recorded call history" style={{display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'}}>
  <p>Find older saved live calls across the authorized business lines, including failed and unfinished calls. This does not contact the provider or place a call.</p>
  <nav aria-label="Quick recorded call investigations" style={{display:'flex',gap:7,flexWrap:'wrap'}}>
   <button type="button" style={button} disabled={busy} onClick={()=>operationalSearch('failed',1)}>Today's failed calls</button>
   <button type="button" style={button} disabled={busy} onClick={()=>operationalSearch('unfinished',7)}>Unfinished calls this week</button>
   <button type="button" style={button} disabled={busy||!!draft.association} onClick={()=>operationalSearch('',7,'guest')}>Guest callers this week</button>
  </nav><small>Quick investigation queries retain the selected business line or caller-association scope.</small>
  <form onSubmit={submit} style={{display:'grid',gap:8}}>{draft.association&&<div style={{display:'grid',gap:6}}><strong>Current caller code-match history</strong><small>Only calls matched to this exact current active directory revision are searched; no phone/name matching or previous revoked/rotated identity records are inferred.</small><button type="button" style={button} onClick={()=>update({association:'',associationRevision:'',direction:''})}>Clear caller association filter</button></div>}<label>Business line<select style={field} value={draft.line} onChange={e=>change('line',e.target.value)}><option value="">All authorized general lines</option>{draft.line&&!currentLines.some(n=>n.id===draft.line)&&<option value={draft.line}>Requested historical or unavailable line</option>}{currentLines.map(n=><option key={String(n.id)} value={String(n.id)}>{String(n.name??n.friendlyName??'Business line')} {safeHistoryLineMask(n.phoneMasked)??''}</option>)}</select></label>
   <label>Call direction<select style={field} disabled={!!draft.association} value={draft.direction} onChange={e=>change('direction',e.target.value)}><option value="">All directions</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option></select></label>
   <label>Recorded outcome<select style={field} value={draft.outcome} onChange={e=>change('outcome',e.target.value)}><option value="">All outcomes</option><option value="failed">Call, AI or human transfer failure</option><option value="completed">Saved completed state</option><option value="unfinished">Saved unfinished state</option></select></label>
   <label>Recorded caller confirmation<select style={field} value={draft.callerConfirmation} onChange={e=>change('callerConfirmation',e.target.value)}><option value="">All confirmation outcomes</option>{Object.entries(callerConfirmationLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><div style={{display:'flex',flexWrap:'wrap',gap:7}}><button type="button" style={button} onClick={()=>preset(1)}>Today</button><button type="button" style={button} onClick={()=>preset(1,true)}>Yesterday</button><button type="button" style={button} onClick={()=>preset(7)}>Last seven days</button><button type="button" style={button} onClick={()=>update({fromDay:'',throughDay:''})}>Any date</button></div>
   <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,140px),1fr))',gap:8}}><label>From date<input type="date" style={field} value={draft.fromDay} onChange={e=>change('fromDay',e.target.value)}/></label><label>Through date (inclusive)<input type="date" style={field} value={draft.throughDay} min={draft.fromDay||undefined} onChange={e=>change('throughDay',e.target.value)}/></label></div><small>Dates follow this device's local time zone. Choose a shift or incident's calendar dates, then search.</small>
   <label>Caller, masked digits, summary or saved status<input type="search" style={field} maxLength={100} value={draft.search} onChange={e=>change('search',e.target.value)}/></label>
   <button style={button} disabled={busy}>Search recorded calls</button>
  </form>{message&&<p role="status">{message}</p>}
  {items.map(r=><article key={String(r.id)} style={{display:'grid',gap:5,border:'1px solid '+semantic.border,padding:10,borderRadius:8}}>
   <strong>{String(r.subjectName??safeHistoryLineMask(r.phoneMasked)??'Caller')}</strong><time dateTime={String(r.createdAt)}>{new Date(String(r.createdAt)).toLocaleString()}</time>
   <small>{String(r.direction)} - {carrierHistoryOutcome(r)} - {aiHistoryOutcome(r)}{transferHistoryOutcome(r)?' - '+transferHistoryOutcome(r):''}</small>{typeof r.callerConfirmation==='string'&&Object.hasOwn(callerConfirmationLabels,r.callerConfirmation)&&<small>Security Confirmation: {callerConfirmationLabels[r.callerConfirmation]}</small>}{typeof r.historicalLineName==='string'&&<small>{r.historicalLineRetired===true?'Historical retired line: ':'Business line: '}{r.historicalLineName}</small>}{typeof r.summary==='string'&&<p>{r.summary}</p>}
   {onReviewHere&&<button type="button" style={button} disabled={busy} onClick={()=>{if(getActiveTenantId()===tenant&&navigator.onLine&&!document.hidden&&uuid(r.id))onReviewHere(r.id);}}>Review here, keep search results</button>}
   <button type="button" style={button} disabled={busy} onClick={()=>onChoose(String(r.id))}>Review saved call {String(r.id).slice(-6).toUpperCase()}</button>
  </article>)}{next&&basis&&<button type="button" style={button} disabled={busy} onClick={()=>void read(basis,next)}>Load older matching calls</button>}
 </section></details>;
}
