'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCateringDispatchDesk,type FoodCateringDispatchInput,type FoodCateringDispatchReceipt} from '@/lib/auth';
import FoodTruckPhysicalCountPad,{isPhysicalPortionCount} from './FoodTruckPhysicalCountPad';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
type Marker={id:string;input:FoodCateringDispatchInput};
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const},field={width:'100%',minHeight:44,boxSizing:'border-box' as const,background:semantic.bg,color:semantic.text};
const labels={'eligible':'Available to independently dispatch','recorded':'Disposition recorded','readiness-changed':'Readiness changed after handoff; manager review required','different-manager-required':'A different manager must record dispatch'};
function download(r:FoodCateringDispatchReceipt){
  const url=URL.createObjectURL(new Blob([JSON.stringify({format:'operatoros-food-catering-internal-dispatch-v1',...r},null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='catering-internal-dispatch-'+r.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export default function FoodTruckCateringDispatch({tenant,inquiry,quote,disabled}:{tenant:string;inquiry:string;quote:string;disabled:boolean}){
  const [desk,setDesk]=useState<FoodCateringDispatchDesk|null>(null),[station,setStation]=useState(''),[selected,setSelected]=useState<Record<number,boolean>>({}),
    [pending,setPending]=useState<Marker|null>(null),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [counts,setCounts]=useState<Record<number,string>>({}),[reviewed,setReviewed]=useState(false),countInputs=useRef(new Map<number,HTMLInputElement>());
  const lock=useRef(false),storage='food-catering-dispatch-v1:'+tenant+':'+inquiry+':'+quote;
  useEffect(()=>{try{const raw=sessionStorage.getItem(storage);if(raw){const m=JSON.parse(raw) as Marker;if(!/^[a-f0-9-]{36}$/i.test(m.id)||!m.input||!m.input.physicallyChecked||!Array.isArray(m.input.lines)||!m.input.lines.length)throw Error('Invalid marker');setPending(m);}}catch{setBlocked(true);}},[storage]);
  const lines=desk?.lines.filter(l=>l.stationId===station)??[],stations=Array.from(new Map((desk?.lines??[]).map(l=>[l.stationId,l.stationLabel])).entries());
  const chosen=lines.filter(l=>selected[l.lineNo]&&l.canDispatch),countable=chosen.every(l=>isPhysicalPortionCount(counts[l.lineNo]??'',l.receivedUnits));
  const changeCount=(line:number,value:string)=>{setCounts(old=>({...old,[line]:value}));setReviewed(false);};
  function clearCounts(){setSelected({});setCounts({});setReviewed(false);}
  async function run(work:()=>Promise<void>){if(lock.current||disabled||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setBusy(true);setMessage('');
    try{await work();}catch{setMessage('Could not confirm the exact internal dispatch; retry the saved reference when present.');}finally{lock.current=false;setBusy(false);}}
  async function load(){const r=await api.cateringDispatch(tenant,inquiry,quote);if(getActiveTenantId()!==tenant||r.inquiryId!==inquiry||r.quoteId!==quote)throw Error('Wrong approved quote');setDesk(r);clearCounts();}
  async function persist(m:Marker){
    const r=await api.recordCateringDispatch(tenant,inquiry,quote,m.id,m.input);
    if(getActiveTenantId()!==tenant||r.id!==m.id||r.inquiryId!==inquiry||r.quoteId!==quote||r.stationId!==m.input.stationId||r.reference!==m.input.reference||r.lines.length!==m.input.lines.length||
      !m.input.lines.every(l=>r.lines.some(x=>x.lineNo===l.lineNo&&x.basis===l.basis&&x.dispatchedUnits===l.dispatchedUnits&&x.reason===l.reason&&x.undispatchedUnits===x.receivedUnits-l.dispatchedUnits)))throw Error('Wrong dispatch receipt');
    sessionStorage.removeItem(storage);setPending(null);await load();setMessage('Original internal dispatch disposition recorded. No external delivery, payment or stock movement recorded.');
  }
  function submit(e:FormEvent<HTMLFormElement>){e.preventDefault();if(!station||pending||blocked||busy||disabled)return;
    const f=new FormData(e.currentTarget),reference=String(f.get('reference')??'').trim().toUpperCase(),chosen=lines.filter(l=>selected[l.lineNo]&&l.canDispatch);
    if(!chosen.length||!(/^[A-Z0-9][A-Z0-9-]{5,39}$/).test(reference)||f.get('checked')!=='on')return;
    const elements:FoodCateringDispatchInput['lines']=[];
    for(const l of chosen){const raw=String(f.get('units-'+l.lineNo)??''),reason=String(f.get('reason-'+l.lineNo)??'').trim(),n=Number(raw);
      if(!/^\d{1,4}$/.test(raw)||!Number.isInteger(n)||n<0||n>l.receivedUnits||n<l.receivedUnits&&reason.length<5){setMessage('Enter physically dispatched counts and reasons for any portions retained.');return;}
      elements.push({lineNo:l.lineNo,basis:l.basis,dispatchedUnits:n,reason});}
    const m={id:crypto.randomUUID(),input:{stationId:station,reference,lines:elements,physicallyChecked:true as const}};
    try{sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);}catch{setBlocked(true);return;}void run(()=>persist(m));
  }
  return <details><summary>Internal catering dispatch disposition</summary><section aria-label="Internal catering dispatch disposition" style={{...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'}}>
    <p>An independent manager records actual portions released from the receiving station to the internal service crew. Record only a final disposition for each selected received line. Any retained portions need an explicit reason; this is not external delivery, payment, invoicing or stock consumption.</p>
    <button type="button" style={button} disabled={busy||disabled||!!pending} onClick={()=>void run(load)}>Review received catering portions</button>
    {blocked&&<p role="alert">Original dispatch storage is unavailable. Do not repeat an uncertain handoff.</p>}{message&&<p role="status">{message}</p>}
    {pending&&<button type="button" style={button} disabled={busy||blocked||disabled} onClick={()=>void run(()=>persist(pending))}>Retry original internal dispatch</button>}
    {desk&&<><label>Dispatch receiving station<select style={field} value={station} disabled={busy||disabled||!!pending} onChange={e=>{setStation(e.target.value);clearCounts();}}>
      <option value="">Choose receiving station</option>{stations.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      {station&&<form onSubmit={submit} style={{display:'grid',gap:8,minWidth:0}}><p>After physically counting each selected line, enter the actual released portions or use the touch controls. Unselected lines remain untouched.</p><button type="button" style={button} disabled={busy||blocked||disabled||!!pending||countable} onClick={()=>{const next=chosen.find(l=>!isPhysicalPortionCount(counts[l.lineNo]??'',l.receivedUnits));if(next)countInputs.current.get(next.lineNo)?.focus();}}>Go to next uncounted dispatch line</button>
        {lines.map(l=><article key={l.lineNo} style={{...cardStyle,padding:8}}><p><strong>Line {l.lineNo}: {l.item}</strong> - {l.receivedUnits} received; {l.originalShortfall} original shortage</p><p>{labels[l.status]}</p>
          {l.canDispatch&&<><label><input type="checkbox" checked={!!selected[l.lineNo]} disabled={busy||blocked||disabled||!!pending} onChange={e=>{const checked=e.target.checked;setSelected(v=>({...v,[l.lineNo]:checked}));changeCount(l.lineNo,'');}}/> Include line {l.lineNo} in final dispatch</label>
            {selected[l.lineNo]&&<><label>Actually dispatched portions for line {l.lineNo}<input name={'units-'+l.lineNo} ref={el=>{if(el)countInputs.current.set(l.lineNo,el);else countInputs.current.delete(l.lineNo);}} inputMode="numeric" required style={field} value={counts[l.lineNo]??''} onChange={e=>changeCount(l.lineNo,e.target.value)} disabled={busy||blocked||disabled||!!pending}/></label><FoodTruckPhysicalCountPad context="dispatched" line={l.lineNo} planned={l.receivedUnits} value={counts[l.lineNo]??''} change={v=>changeCount(l.lineNo,v)} disabled={busy||blocked||disabled||!!pending}/>{isPhysicalPortionCount(counts[l.lineNo]??'',l.receivedUnits)&&<p>{l.receivedUnits-Number(counts[l.lineNo])} received portions retained. {Number(counts[l.lineNo])<l.receivedUnits?'Enter the actual reason below.':'All physically released.'}</p>}
              <label>Retained portions reason for line {l.lineNo}<textarea name={'reason-'+l.lineNo} onChange={()=>setReviewed(false)} maxLength={240} style={field} disabled={busy||blocked||disabled||!!pending}/></label></>}
          </>}</article>)}
        <label>Internal dispatch or crew reference<input name="reference" onChange={()=>setReviewed(false)} required minLength={6} maxLength={40} style={field} disabled={busy||blocked||disabled||!!pending}/></label>
        <label><input type="checkbox" name="checked" checked={reviewed} onChange={e=>setReviewed(e.target.checked)} required disabled={busy||blocked||disabled||!!pending}/> I physically checked the selected portion counts and their final internal dispatch disposition.</label>
        <button style={button} disabled={busy||blocked||disabled||!!pending||!chosen.length||!countable||!reviewed}>Record reviewed internal dispatch</button>
      </form>}
      {desk.history.map(r=><article key={r.id}><strong>Internal dispatch {r.reference}</strong><p>{r.lines.reduce((n,l)=>n+l.dispatchedUnits,0)} physically dispatched; {r.lines.reduce((n,l)=>n+l.undispatchedUnits,0)} retained from received portions.</p>
        {r.lines.map(l=><p key={l.lineNo}>{l.item}: {l.dispatchedUnits} of {l.receivedUnits} dispatched. {l.reason}</p>)}
        <button type="button" style={button} onClick={()=>download(r)}>Download original dispatch disposition</button></article>)}
    </>}
  </section></details>;
}
