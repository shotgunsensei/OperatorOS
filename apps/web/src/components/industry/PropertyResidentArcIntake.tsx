'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyArcDisposition from './PropertyArcDisposition';
import {useAuth} from '@/components/AuthProvider';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space,semantic} from '@/lib/design-tokens';

const root='/api/modules/hoa-property-management/resident-architectural-intake';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>0;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
const card={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const input={minHeight:44,width:'100%',maxWidth:'100%',boxSizing:'border-box'} as const;
const primary={...buttonStyles.primary,minHeight:44},secondary={...buttonStyles.secondary,minHeight:44};
type Unit={id:string;version:number;label:string};
type Receipt={id:string;version:1|2;status:'received'|'forwarded'|'withdrawn';unitId:string;unitVersion:number;unitLabel:string;title:string;summary:string;submittedAt:string;digest?:string;canForward?:boolean;replacesRequestId?:string};
type Listing={tenantId:string;dispositionEnabled?:true;units?:Unit[];requests:Receipt[];truncated:boolean};
type ReplacementDraft={original:Receipt;title:string;summary:string};
type Pending={id:string;unitId:string;unitVersion:number;title:string;summary:string;confirmed:true};
function receipt(v:unknown,manager:boolean):v is Receipt {
 const x=v as Receipt|null;return !!x&&Object.keys(x).length===(manager?11:9)+(x.replacesRequestId===undefined?0:1)&&
  (x.replacesRequestId===undefined||uuid(x.replacesRequestId)&&x.replacesRequestId!==x.id)&&uuid(x.id)&&uuid(x.unitId)&&positive(x.unitVersion)&&
  (x.version===1&&x.status==='received'||x.version===2&&(x.status==='forwarded'||x.status==='withdrawn'))&&text(x.unitLabel,250)&&text(x.title,120)&&text(x.summary,1500)&&
  typeof x.submittedAt==='string'&&Number.isFinite(Date.parse(x.submittedAt))&&
  (manager?digest(x.digest)&&x.canForward===(x.status==='received'):x.digest===undefined&&x.canForward===undefined);
}
function listing(v:unknown,tenant:string,manager:boolean):v is Listing{
 const x=v as Listing|null;return !!x&&x.tenantId===tenant&&(x.dispositionEnabled===undefined||x.dispositionEnabled===true)&&typeof x.truncated==='boolean'&&Array.isArray(x.requests)&&x.requests.length<=100&&
  x.requests.every(r=>receipt(r,manager))&&new Set(x.requests.map(r=>r.id)).size===x.requests.length&&
  (manager?x.units===undefined:Array.isArray(x.units)&&x.units.length<=100&&x.units.every(u=>uuid(u.id)&&positive(u.version)&&text(u.label,250)));
}
function same(r:Receipt,on:Pick<Pending,'id'|'unitId'|'unitVersion'|'title'|'summary'>){
 return r.id===on.id&&r.unitId===on.unitId&&r.unitVersion===on.unitVersion&&r.title===on.title&&r.summary===on.summary;
}
class RequestError extends Error{constructor(readonly status:number){super('Could not verify this private architectural request.');}}
async function api(tenant:string,path:string,signal:AbortSignal,body?:object):Promise<unknown>{
 if(getActiveTenantId()!==tenant||signal.aborted)throw new RequestError(403);
 const res=await fetch(root+path,{method:body?'PUT':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 if(!res.ok||signal.aborted||getActiveTenantId()!==tenant||!res.headers.get('cache-control')?.includes('no-store'))throw new RequestError(res.status);
 const data=await res.json();
 if(signal.aborted||getActiveTenantId()!==tenant)throw new RequestError(403);
 return data;
}
const statusLabel=(r:Receipt)=>r.status==='received'?'Received - awaiting manager review':r.status==='withdrawn'?'Withdrawn before forwarding':'Forwarded for internal committee review';
export default function PropertyResidentArcIntake({tenantId,mode,onForwarded}:{tenantId:string;mode:'resident'|'manager';onForwarded?:()=>void}){
 return <Intake key={tenantId+':'+mode} tenantId={tenantId} mode={mode} onForwarded={onForwarded}/>;
}
function Intake({tenantId,mode,onForwarded}:{tenantId:string;mode:'resident'|'manager';onForwarded?:()=>void}){
 const manager=mode==='manager';const {user,captureIdentity}=useAuth();
 const [data,setData]=useState<Listing|null>(null),[selected,setSelected]=useState<Receipt|null>(null),[message,setMessage]=useState('');
 const [busy,setBusy]=useState(false),[unconfirmed,setUnconfirmed]=useState(false),[checked,setChecked]=useState(false);
 const [withdrawSelection,setWithdrawSelection]=useState<string|null>(null);
 const [resubmitSelection,setResubmitSelection]=useState<string|null>(null);
 const running=useRef<AbortController|null>(null),pending=useRef<Pending|null>(null),forwarding=useRef<Receipt|null>(null),withdrawing=useRef<Receipt|null>(null),resubmitting=useRef<ReplacementDraft|null>(null),form=useRef<HTMLFormElement|null>(null);
 const clear=useCallback(()=>{running.current?.abort();running.current=null;setData(null);setSelected(null);setChecked(false);setWithdrawSelection(null);setResubmitSelection(null);setBusy(false);setMessage('');},[]);
 const run=useCallback(async(fn:(c:AbortController,current:()=>boolean)=>Promise<void>)=>{
  if(running.current||!user||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!navigator.onLine)return;
  const c=new AbortController(),identity=captureIdentity(user);running.current=c;setBusy(true);setMessage('');
  const current=()=>!c.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&document.visibilityState==='visible'&&navigator.onLine;
  try{await fn(c,current);}catch(e){
   if(current()){setData(null);setSelected(null);setChecked(false);setMessage(e instanceof RequestError&&[401,403,404].includes(e.status)?'Current access could not be confirmed. Recheck your portal.':'Could not verify the exact operation. Refresh without submitting again.');}
  }finally{if(running.current===c){running.current=null;if(current())setBusy(false);}}
 },[tenantId,user,captureIdentity]);
 const load=useCallback(async(c:AbortController,current:()=>boolean)=>{
  const value=await api(tenantId,manager?'/queue':'/mine',c.signal);
  if(!current())return;if(!listing(value,tenantId,manager))throw Error('Invalid receipt list');
  setData(value);setSelected(prior=>prior&&value.requests.some(r=>r.id===prior.id&&r.version===prior.version&&r.digest===prior.digest)?prior:null);
 },[tenantId,manager]);
 const refresh=useCallback(()=>void run(load),[run,load]);
 useEffect(()=>{
  pending.current=null;forwarding.current=null;withdrawing.current=null;resubmitting.current=null;setUnconfirmed(false);clear();refresh();
  const conceal=()=>{if(document.visibilityState!=='visible'||!navigator.onLine)clear();else refresh();};
  const reset=()=>{pending.current=null;forwarding.current=null;withdrawing.current=null;resubmitting.current=null;setUnconfirmed(false);clear();};
  window.addEventListener('offline',conceal);window.addEventListener('online',conceal);window.addEventListener('storage',reset);
  document.addEventListener('visibilitychange',conceal);
  const timer=window.setInterval(()=>{if(document.visibilityState==='visible'&&!running.current&&!pending.current&&!forwarding.current&&!withdrawing.current&&!resubmitting.current)refresh();},20_000);
  return ()=>{window.clearInterval(timer);window.removeEventListener('offline',conceal);window.removeEventListener('online',conceal);window.removeEventListener('storage',reset);document.removeEventListener('visibilitychange',conceal);running.current?.abort();running.current=null;};
 },[clear,refresh]);
 async function checkResident(draft:Pending,c:AbortController,current:()=>boolean){
  const found=await api(tenantId,'/'+draft.id,c.signal);
  if(!current())return;
  if(!receipt(found,false)||!same(found,draft))throw Error('Mismatched request');
  pending.current=null;setUnconfirmed(false);form.current?.reset();setChecked(false);
  await load(c,current);if(current())setMessage('Exact architectural request received. Reference '+draft.id+'.');
 }
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(pending.current||withdrawing.current||resubmitting.current||busy||!checked||!data?.units)return;
  const f=new FormData(e.currentTarget);const unit=data.units.find(u=>u.id===f.get('unit'));
  if(!unit)return;const d:Pending={id:crypto.randomUUID(),unitId:unit.id,unitVersion:unit.version,title:String(f.get('title')??'').trim(),summary:String(f.get('summary')??'').trim(),confirmed:true};
  if(d.title.length<4||d.summary.length<10)return;
  pending.current=d;
  void run(async(c,current)=>{
   // The read is authoritative even when the write response is lost. Do not
   // repeat the mutation after an ambiguous or mismatched response.
   try{await api(tenantId,'/'+d.id,c.signal,{unitId:d.unitId,unitVersion:d.unitVersion,title:d.title,summary:d.summary,confirmed:true});}
   catch(e){if(e instanceof RequestError&&[400,401,403,404,409].includes(e.status)){pending.current=null;throw e;}}
   try{await checkResident(d,c,current);}catch{if(current()){setUnconfirmed(true);setMessage('Request not confirmed. Check this same reference before starting another request.');}}
  });
 }
 function select(id:string){
  setSelected(null);setChecked(false);if(!uuid(id))return;
  void run(async(c,current)=>{const r=await api(tenantId,'/'+id,c.signal);if(!current())return;if(!receipt(r,true)||r.id!==id)throw Error();setSelected(r);});
 }
 async function checkForward(r:Receipt,c:AbortController,current:()=>boolean){
  const found=await api(tenantId,'/'+r.id,c.signal);
  if(!current())return;
  if(!receipt(found,true)||!same(found,r)||found.digest!==r.digest||found.version!==2||found.status!=='forwarded')throw Error();
  forwarding.current=null;setUnconfirmed(false);setSelected(found);setChecked(false);await load(c,current);
  if(current()){setMessage('Exact request forwarded as an unassigned internal draft. No decision was made.');onForwarded?.();}
 }
 function forward(){
  if(!selected?.canForward||!selected.digest||!checked||busy||forwarding.current)return;
  const r=selected;forwarding.current=r;
  void run(async(c,current)=>{
   try{await api(tenantId,'/'+r.id+'/forward',c.signal,{expectedVersion:1,digest:r.digest,confirmed:true});}
   catch(e){if(e instanceof RequestError&&[400,401,403,404,409].includes(e.status)){forwarding.current=null;setSelected(null);throw e;}}
   try{await checkForward(r,c,current);}catch{if(current()){setUnconfirmed(true);setMessage('Forwarding was not confirmed. Check the exact request before another action.');}}
  });
 }
 async function checkWithdrawal(r:Receipt,c:AbortController,current:()=>boolean){
  const found=await api(tenantId,'/'+r.id,c.signal);
  if(!current())return;
  if(!receipt(found,false)||!same(found,r)||found.version!==2||found.status!=='withdrawn')throw Error('Withdrawal not confirmed');
  withdrawing.current=null;setWithdrawSelection(null);setUnconfirmed(false);
  await load(c,current);if(current())setMessage('Exact architectural request withdrawn before forwarding. Original receipt retained.');
 }
 function withdraw(r:Receipt){
  if(manager||r.status!=='received'||r.version!==1||withdrawSelection!==r.id||busy||unconfirmed||withdrawing.current)return;
  withdrawing.current=r;
  void run(async(c,current)=>{
   try{await api(tenantId,'/'+r.id+'/withdraw',c.signal,{expectedVersion:1,confirmed:true});}
   catch(e){if(e instanceof RequestError&&[400,401,403,404,409].includes(e.status)){withdrawing.current=null;setWithdrawSelection(null);throw e;}}
   try{await checkWithdrawal(r,c,current);}catch{if(current()){setUnconfirmed(true);setMessage('Withdrawal not confirmed. Check the exact original request without resubmitting.');}}
  });
 }
 async function checkReplacement(d:ReplacementDraft,c:AbortController,current:()=>boolean){
  const found=await api(tenantId,'/'+d.original.id+'/replacement',c.signal);
  if(!current())return;
  if(!receipt(found,false)||found.id===d.original.id||found.replacesRequestId!==d.original.id||
    found.unitId!==d.original.unitId||found.unitVersion!==d.original.unitVersion||found.title!==d.title||found.summary!==d.summary)
    throw Error('Replacement not confirmed');
  resubmitting.current=null;setResubmitSelection(null);setUnconfirmed(false);
  await load(c,current);if(current())setMessage('Exact revised architectural request received. New reference '+found.id+'. Original withdrawal retained.');
 }
 function resubmit(e:FormEvent<HTMLFormElement>,original:Receipt){
  e.preventDefault();
  if(manager||original.status!=='withdrawn'||original.version!==2||resubmitSelection!==original.id||busy||unconfirmed||resubmitting.current)return;
  const f=new FormData(e.currentTarget),title=String(f.get('revisedTitle')??'').trim(),summary=String(f.get('revisedSummary')??'').trim();
  if(f.get('confirmRevision')!=='on'||title.length<4||summary.length<10||(title===original.title&&summary===original.summary))return;
  const d={original,title,summary};resubmitting.current=d;
  void run(async(c,current)=>{
   try{await api(tenantId,'/'+original.id+'/resubmit',c.signal,{expectedVersion:2,title,summary,confirmed:true});}
   catch(e){if(e instanceof RequestError&&[400,401,403,404,409].includes(e.status)){resubmitting.current=null;setResubmitSelection(null);throw e;}}
   try{await checkReplacement(d,c,current);}catch{if(current()){setUnconfirmed(true);setMessage('Revised request not confirmed. Check the same original reference without resubmitting.');}}
  });
 }
 function recheck(){
  if(pending.current){const d=pending.current;void run(async(c,current)=>{try{await checkResident(d,c,current);}catch{if(current())setMessage('Still unconfirmed. Do not submit another request until the manager verifies this reference: '+d.id);}});}
  else if(resubmitting.current){const d=resubmitting.current;void run(async(c,current)=>{try{await checkReplacement(d,c,current);}catch{if(current())setMessage('Still unconfirmed. Ask the manager to verify the original reference: '+d.original.id);}});}
  else if(withdrawing.current){const r=withdrawing.current;void run(async(c,current)=>{try{await checkWithdrawal(r,c,current);}catch{if(current())setMessage('Still unconfirmed. Ask the manager to verify this original reference: '+r.id);}});}
  else if(forwarding.current){const r=forwarding.current;void run(async(c,current)=>{try{await checkForward(r,c,current);}catch{if(current())setMessage('Still unconfirmed. Recheck the same request before any further action.');}});}
 }
 return <section aria-label={manager?'Resident architectural intake queue':'Private architectural request intake'} style={card}>
  <h2 style={{margin:0}}>{manager?'Resident architectural intake':'Request a property change'}</h2>
  <p style={{margin:0}}>An internal request only; no guideline compliance, approval, permit, payment, or notice is created. Do not include access codes or other private details.</p>
  <button style={secondary} type="button" disabled={busy||unconfirmed} onClick={refresh}>Refresh architectural intake</button>
  {busy&&<p role="status">Checking current request…</p>}
  {message&&<p role="status">{message}</p>}
  {unconfirmed&&<button type="button" style={secondary} disabled={busy} onClick={recheck}>Check exact receipt without resubmitting</button>}
  {data?.truncated&&<p>Only the latest 100 request records are considered; ask the manager to verify an older reference.</p>}
  {!manager&&data&&<>
   {data.units?.length?<form ref={form} onSubmit={submit} style={card}>
    <label style={field}>Architectural request unit<select name="unit" required disabled={busy||unconfirmed} defaultValue="" style={input}><option value="">Choose your verified unit</option>
      {data.units.map(u=><option key={u.id} value={u.id}>{u.label}</option>)}</select></label>
    <label style={field}>Proposed change title<input required name="title" minLength={4} maxLength={120} disabled={busy||unconfirmed} style={input}/></label>
    <label style={field}>Proposed change details<textarea required name="summary" minLength={10} maxLength={1500} rows={4} disabled={busy||unconfirmed} style={input}/></label>
    <label><input type="checkbox" checked={checked} disabled={busy||unconfirmed} onChange={e=>setChecked(e.target.checked)}/> I confirm these facts describe the proposed change for my selected unit.</label>
    <button type="submit" style={primary} disabled={busy||unconfirmed||!checked}>Submit private architectural request</button>
   </form>:<p>No current verified unit is available for an architectural request.</p>}
   <section aria-label="My architectural request receipts" style={card}><h3 style={{margin:0}}>Your architectural requests</h3>
    {!data.requests.length&&<p>No current request receipts.</p>}
    {data.requests.map(r=><article key={r.id} style={card}><strong>{r.title}</strong><span>{r.unitLabel} · {statusLabel(r)}</span><p>{r.summary}</p><small>Reference {r.id}</small>{r.status==='received'&&<div style={field}>
      {withdrawSelection===r.id?<><p>Withdraw this exact request before it enters internal review? The original receipt stays in your history.</p>
        <button type="button" style={primary} disabled={busy||unconfirmed} onClick={()=>withdraw(r)}>Confirm withdrawal</button>
        <button type="button" style={secondary} disabled={busy||unconfirmed} onClick={()=>setWithdrawSelection(null)}>Keep request</button></>:
        <button type="button" style={secondary} disabled={busy||unconfirmed} onClick={()=>setWithdrawSelection(r.id)}>Withdraw this request</button>}
    </div>}{r.replacesRequestId&&<small>Revises withdrawn request {r.replacesRequestId}</small>}
    {r.status==='withdrawn'&&!data.requests.some(next=>next.replacesRequestId===r.id)&&<div style={field}>
      {resubmitSelection===r.id?<form style={field} onSubmit={e=>resubmit(e,r)}>
        <label style={field}>Revised proposed change title<input name="revisedTitle" style={input} required minLength={4} maxLength={120} defaultValue={r.title} disabled={busy||unconfirmed}/></label>
        <label style={field}>Revised proposed change details<textarea name="revisedSummary" style={input} required minLength={10} maxLength={1500} defaultValue={r.summary} disabled={busy||unconfirmed}/></label>
        <label><input name="confirmRevision" type="checkbox" required disabled={busy||unconfirmed}/> I confirm the revised facts and want a new internal request.</label>
        <button type="submit" style={primary} disabled={busy||unconfirmed}>Submit revised request</button>
        <button type="button" style={secondary} disabled={busy||unconfirmed} onClick={()=>setResubmitSelection(null)}>Cancel revision</button>
      </form>:<button type="button" style={secondary} disabled={busy||unconfirmed} onClick={()=>setResubmitSelection(r.id)}>Revise and resubmit</button>}
    </div>}{r.status==='forwarded'&&data.dispositionEnabled&&<PropertyArcDisposition tenantId={tenantId} requestId={r.id} manager={false}/>}</article>)}
   </section>
  </>}
  {manager&&data&&<>
   <label style={field}>Review resident architectural request<select style={input} value={selected?.id??''} disabled={busy||unconfirmed} onChange={e=>select(e.target.value)}>
    <option value="">Select a received or forwarded request</option>{data.requests.map(r=><option key={r.id} value={r.id}>{r.title} · {r.unitLabel} · {statusLabel(r)}</option>)}
   </select></label>
   {selected&&<section aria-label="Reviewed resident architectural submission" style={card}><h3 style={{margin:0}}>{selected.title}</h3>
    <div>{selected.unitLabel} · {statusLabel(selected)}</div><p>{selected.summary}</p><small>Reference {selected.id}</small>
    {selected.canForward&&<><label><input type="checkbox" checked={checked} disabled={busy||unconfirmed} onChange={e=>setChecked(e.target.checked)}/> I reviewed this exact resident submission and want an unassigned internal draft.</label>
     <button style={primary} disabled={busy||unconfirmed||!checked} type="button" onClick={forward}>Forward as internal draft</button></>}
    {selected.replacesRequestId&&<small>Revises withdrawn request {selected.replacesRequestId}</small>}
    {selected.status==='withdrawn'&&<p>The resident withdrew this request before forwarding. It cannot become a native review draft. Original receipt retained.</p>}
    {selected.status==='forwarded'&&<><p>Open this request in the architectural review queue. It is not approved.</p>{data.dispositionEnabled&&<PropertyArcDisposition key={selected.id} tenantId={tenantId} requestId={selected.id} manager onNativeChanged={onForwarded}/>}</>}
   </section>}
  </>}
  <small style={{color:semantic.textMuted}}>Changed unit or resident access will withhold the original request. This screen stores no request details offline.</small>
 </section>;
}
