'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodOfflineIncidentDesk,type FoodOfflineIncidentInput,type FoodOfflineIncidentEntry,type FoodOfflineIncidentState} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const labels:Record<FoodOfflineIncidentState,string>={'locate-original-device':'Locate original device','device-unavailable':'Original device unavailable — retain hold',
 'awaiting-signed-reconciliation':'Await original signed reconciliation','review-native-result':'Review the native batch result'};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v),hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
type Marker={id:string;input:FoodOfflineIncidentInput};
const valid=(m:Marker)=>!!m?.input&&uuid(m.id)&&uuid(m.input.expectedActorId)&&uuid(m.input.grantId)&&hash(m.input.basis)&&
 (m.input.previousId===null||uuid(m.input.previousId))&&Object.hasOwn(labels,m.input.state)&&typeof m.input.note==='string'&&m.input.note.length>=5&&m.input.note.length<=240&&m.input.reviewed===true;
const same=(entry:FoodOfflineIncidentEntry,m:Marker,station:string,drawer:string)=>entry.id===m.id&&entry.stationId===station&&entry.drawerId===drawer&&
 entry.actorId===m.input.expectedActorId&&entry.grantId===m.input.grantId&&entry.basis===m.input.basis&&entry.previousId===m.input.previousId&&entry.state===m.input.state&&entry.note===m.input.note;
export default function FoodTruckOfflineIncident({tenant,station,drawer}:{tenant:string;station:string;drawer:string}){
 const key='food-offline-review-v1:'+tenant+':'+station+':'+drawer,lock=useRef(false),details=useRef<HTMLDetailsElement>(null);
 const [desk,setDesk]=useState<FoodOfflineIncidentDesk|null>(null),[pending,setPending]=useState<Marker|null>(null),[ready,setReady]=useState(false),
 [blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>{setReady(false);setPending(null);setBlocked(false);try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;if(!valid(m))throw Error();setPending(m);if(details.current)details.current.open=true;}}catch{setBlocked(true);}finally{setReady(true);}},[key]);
 const current=()=>getActiveTenantId()===tenant&&navigator.onLine;
 async function load(){const v=await api.offlineIncident(tenant,station,drawer);if(!current()||v.stationId!==station||v.drawerId!==drawer||!uuid(v.actorId)||!Array.isArray(v.entries)||v.entries.length>100||
  typeof v.canReview!=='boolean'||(v.grant?(!uuid(v.grant.grantId)||!hash(v.basis)||!Number.isFinite(Date.parse(v.grant.expiresAt))||
  !['pending','native-batch-recorded'].includes(v.grant.sourceState)||(v.grant.sourceState==='pending')!==(v.grant.reconciledAt===null)||
  v.entries.some((r,i)=>r.grantId!==v.grant!.grantId||r.stationId!==station||r.drawerId!==drawer||!uuid(r.id)||!uuid(r.actorId)||!Object.hasOwn(labels,r.state)||
  r.previousId!==(v.entries[i+1]?.id??null)||!Number.isFinite(Date.parse(r.recordedAt))||typeof r.note!=='string')):v.entries.length!==0||v.basis!==null||v.canReview))throw Error('Wrong recovery scope');
  setDesk(v);return v;
 }
 async function run(f:()=>Promise<void>){if(lock.current||!current()||blocked||!ready)return;lock.current=true;setBusy(true);setMessage('');try{await f();}catch{setMessage('Recovery review is unavailable or its original reference could not be confirmed. Do not clear local storage or accept cash again.');}finally{lock.current=false;setBusy(false);}}
 async function persist(m:Marker,readOnly=false){await run(async()=>{if(!valid(m)||sessionStorage.getItem(key)!==JSON.stringify(m))throw Error();const fresh=await load();
  if(fresh.actorId!==m.input.expectedActorId||fresh.grant?.grantId!==m.input.grantId)throw Error('Wrong manager or grant');
  let r=fresh.entries.find(e=>e.id===m.id);if(!r){if(readOnly){setMessage('No matching recovery note was recorded at this check. Retry the exact original note only.');return;}
   if(!fresh.canReview||fresh.basis!==m.input.basis||m.input.previousId!==(fresh.entries[0]?.id??null))throw Error('Changed incident');
   r=await api.recordOfflineIncident(tenant,station,drawer,m.id,m.input);}
  if(!current()||!same(r,m,station,drawer))throw Error('Unconfirmed result');
  const confirmed=await load();if(!confirmed.entries.some(e=>same(e,m,station,drawer)))throw Error('Original entry not found');
  sessionStorage.removeItem(key);setPending(null);setMessage('Immutable manager recovery action recorded. No cash posted, no signing authority restored, and no hold released.');
 });}
 function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!desk?.canReview||!desk.grant||!desk.basis||busy||pending||blocked)return;
  const f=new FormData(e.currentTarget),state=String(f.get('state')??'') as FoodOfflineIncidentState,note=String(f.get('note')??'').trim();
  if(!Object.hasOwn(labels,state)||note.length<5||note.length>240||(state==='review-native-result')!==(desk.grant.sourceState==='native-batch-recorded')||f.get('reviewed')!=='on')return;
  const m:Marker={id:crypto.randomUUID(),input:{expectedActorId:desk.actorId,grantId:desk.grant.grantId,basis:desk.basis,previousId:desk.entries[0]?.id??null,state,note,reviewed:true}};
  try{if(sessionStorage.getItem(key)!==null)throw Error();sessionStorage.setItem(key,JSON.stringify(m));setPending(m);void persist(m);}catch{setBlocked(true);}
 }
 return <details ref={details}><summary>Manager offline recovery review (test pilot)</summary><section aria-label="Manager offline recovery review" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0}}>
  <p>This records who is taking responsibility for recovery and the next action. The original signed device remains the only authority to reconcile captured cash. Never clear its journal or release a pending hold here.</p>
  {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Original recovery note storage is unavailable. Writes are blocked.</p>}
  <button type="button" style={button} disabled={!ready||busy||blocked||!!pending} onClick={()=>void run(async()=>{await load();})}>Check exact native offline grant</button>
  {pending&&<><button type="button" style={button} disabled={busy||blocked} onClick={()=>void persist(pending,true)}>Check original recovery note</button><button type="button" style={button} disabled={busy||blocked} onClick={()=>void persist(pending)}>Retry exact original recovery note</button></>}
  {desk&&!desk.grant&&<p>No native offline grant is recorded for this drawer.</p>}
  {desk?.grant&&<><strong>{desk.grant.sourceState==='pending'?'Pending native reconciliation — drawer hold remains':'Native batch recorded — assigned cashier must verify the original receipts'}</strong>
   <p>Grant {desk.grant.grantId} · Capture expiry {new Date(desk.grant.expiresAt).toLocaleString()}. Expiration never releases a hold.</p>
   {desk.entries[0]&&<p>Current recovery owner (reviewer reference): {desk.entries[0].actorId} · {labels[desk.entries[0].state]}</p>}
   {desk.canReview&&!pending&&<form key={desk.basis??'none'} onSubmit={submit} style={{display:'grid',gap:8}}>
    <label>Next recovery action<select name="state" disabled={busy}>{(desk.grant.sourceState==='pending'?['locate-original-device','device-unavailable','awaiting-signed-reconciliation']:['review-native-result']).map(s=><option key={s} value={s}>{labels[s as FoodOfflineIncidentState]}</option>)}</select></label>
    <label>Internal next action and supporting facts<textarea name="note" required minLength={5} maxLength={240} disabled={busy}/></label>
    <label><input type="checkbox" name="reviewed" required disabled={busy}/> I take responsibility for the selected recovery action and will not collect again or bypass reconciliation.</label>
    <button style={button} disabled={busy||blocked}>Record manager recovery action</button>
   </form>}
   {desk.entries.map(r=><article key={r.id}><strong>{labels[r.state]}</strong><p>{r.note}</p><small>{r.recordedAt} · Reviewer {r.actorId} · Reference {r.id}</small></article>)}
  </>}
 </section></details>;
}
