'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId} from '@/lib/auth';
import type {FoodShiftHandoffReceipt,FoodShiftHandoffFollowupDesk,FoodShiftHandoffFollowupInput} from '@/lib/food-shift-journal';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;input:FoodShiftHandoffFollowupInput};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const label=(s:FoodShiftHandoffFollowupInput['outcome'])=>s==='investigation-open'?'Investigation open':'Explanation documented (original amount unchanged)';
export default function FoodTruckShiftHandoffFollowup({tenant,station,drawer,receipt}:{tenant:string;station:string;drawer:string;receipt:FoodShiftHandoffReceipt}){
  const key='food-custody-followup-v1:'+tenant+':'+station+':'+drawer+':'+receipt.id;
  const [desk,setDesk]=useState<FoodShiftHandoffFollowupDesk|null>(null),[pending,setPending]=useState<Marker|null>(null),[storageBlocked,setStorageBlocked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const lock=useRef(false);
  useEffect(()=>{try{const raw=sessionStorage.getItem(key);if(raw){const m=JSON.parse(raw) as Marker;
    if(!m.input||m.input.handoffId!==receipt.id||m.input.reviewed!==true||!(/^[a-f0-9]{64}$/).test(m.input.basis)||!(/^[a-f0-9-]{36}$/i).test(m.id))throw Error('Invalid follow-up marker');setPending(m);}}
    catch{setStorageBlocked(true);}},[key,receipt.id]);
  async function load(older=false){
    const v=await api.shiftDrawerHandoffFollowups(tenant,station,drawer,older?desk?.nextCursor??undefined:undefined);
    if(getActiveTenantId()!==tenant||v.handoffId!==receipt.id||v.reviews.some(r=>r.drawerId!==drawer||r.stationId!==station||r.handoffId!==receipt.id||r.differenceCents!==receipt.differenceCents))throw Error('Wrong custody follow-up scope.');
    if(older&&desk){if(v.basis!==desk.basis)throw Error('Refresh the custody investigation.');setDesk({...v,reviews:[...desk.reviews,...v.reviews]});}else setDesk(v);
  }
  async function run(fn:()=>Promise<void>){
    if(lock.current||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{await fn();}catch{setMessage('Could not confirm the requested custody investigation. Retry only the saved reference when present.');}finally{lock.current=false;setBusy(false);}
  }
  async function persist(m:Marker){
    const v=await api.recordShiftDrawerHandoffFollowup(tenant,station,drawer,m.id,m.input);
    if(getActiveTenantId()!==tenant||v.id!==m.id||v.handoffId!==receipt.id||v.stationId!==station||v.drawerId!==drawer||v.basis!==m.input.basis||
      v.previousId!==m.input.previousId||v.outcome!==m.input.outcome||v.reference!==m.input.reference||v.note!==m.input.note||
      v.differenceCents!==receipt.differenceCents)throw Error('Unconfirmed investigation');
    try{sessionStorage.removeItem(key);setPending(null);}catch{setStorageBlocked(true);}
    await load();setMessage('Immutable custody investigation entry saved. No original amount or ledger changed.');
  }
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!desk?.canReview||pending||storageBlocked||busy)return;const data=new FormData(e.currentTarget),reference=String(data.get('reference')??'').trim().toUpperCase(),note=String(data.get('note')??'').trim();
    if(note.length<5||!(/^[A-Z0-9][A-Z0-9-]{5,39}$/).test(reference)||data.get('reviewed')!=='on')return;
    const input:FoodShiftHandoffFollowupInput={handoffId:receipt.id,basis:desk.basis,previousId:desk.reviews[0]?.id??null,
      outcome:data.get('outcome')==='explanation-documented'?'explanation-documented':'investigation-open',reference,note,reviewed:true};
    const m={id:crypto.randomUUID(),input};try{sessionStorage.setItem(key,JSON.stringify(m));setPending(m);}catch{setStorageBlocked(true);return;}
    void run(()=>persist(m));
  }
  return <section aria-label="Custody discrepancy investigation" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <strong>Custody discrepancy investigation</strong><p>Document the evidence, next action or explanation separately from the original cashier variance. It does not erase the custody difference, release cash or correct the ledger.</p>
    {message&&<p role="status">{message}</p>}{storageBlocked&&<p role="alert">Saved follow-up storage is unavailable; writes blocked.</p>}
    <button type="button" style={button} disabled={busy} onClick={()=>void run(()=>load())}>Review custody investigation</button>
    {pending&&<button type="button" style={button} disabled={busy||storageBlocked} onClick={()=>void run(()=>persist(pending))}>Retry original custody investigation entry</button>}
    {desk&&<><p>Current disposition: {desk.reviews[0]?label(desk.reviews[0].outcome):'Investigation not yet documented'}</p>
      {desk.canReview&&<form key={desk.reviews[0]?.id??'first'} onSubmit={submit} style={{display:'grid',gap:8}}>
        <label>Investigation disposition<select name="outcome" disabled={busy||!!pending||storageBlocked} style={{width:'100%',minHeight:44,background:semantic.bg,color:semantic.text}}><option value="investigation-open">Investigation open</option><option value="explanation-documented">Explanation documented</option></select></label>
        <label>Internal evidence or incident reference<input name="reference" required minLength={6} maxLength={40} disabled={busy||!!pending||storageBlocked} style={{width:'100%',minHeight:44,boxSizing:'border-box'}}/></label>
        <label>Investigation note or next action<textarea name="note" required minLength={5} maxLength={240} disabled={busy||!!pending||storageBlocked} style={{width:'100%',minHeight:60,boxSizing:'border-box'}}/></label>
        <label><input name="reviewed" type="checkbox" required disabled={busy||!!pending||storageBlocked}/> I reviewed this exact custody receipt and documented the evidence without changing the original amounts.</label>
        <button style={button} disabled={busy||!!pending||storageBlocked}>Record custody investigation entry</button>
      </form>}
      {desk.reviews.map(r=><article key={r.id}><strong>{label(r.outcome)}</strong><p>{r.note}</p><p>{r.reference}; {new Date(r.reviewedAt).toLocaleString()}; review {r.id}</p></article>)}
      {desk.nextCursor&&<button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(()=>load(true))}>Older custody investigation entries</button>}
    </>}
  </section>;
}
