'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodCateringHandoffBatchInput,type FoodCateringHandoffBatchReceipt,type FoodCateringReadiness,type FoodRegisterStation} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

type Marker={tenant:string;inquiry:string;quote:string;batchId:string;input:FoodCateringHandoffBatchInput};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validRef=/^[A-Z0-9][A-Z0-9-]{5,39}$/;
const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} as const;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box'} as const;
const exact=(r:FoodCateringHandoffBatchReceipt,m:Marker)=>r?.inquiryId===m.inquiry&&r.quoteId===m.quote&&r.batchId===m.batchId&&
  Array.isArray(r.lines)&&r.lines.length===m.input.lines.length&&new Set(r.lines.map(l=>l.recordedAt)).size===1&&
  m.input.lines.every((l,i)=>{const row=r.lines[i];return row&&row.lineNo===l.lineNo&&row.reviewRevision===l.reviewRevision&&
    row.readyUnits===l.readyUnits&&row.shortfall===l.shortfall&&row.stationId===m.input.stationId&&row.reference===m.input.reference&&
    typeof row.stationLabel==='string'&&row.stationLabel.length>0&&Number.isFinite(Date.parse(row.recordedAt));});
export default function FoodTruckCateringHandoffBatch({tenant,inquiry,quote,report,eligible,stations,disabled,onBlocked,onRecorded}:{
  tenant:string;inquiry:string;quote:string;report:FoodCateringReadiness|null;eligible:number[];stations:FoodRegisterStation[];
  disabled:boolean;onBlocked:(value:boolean)=>void;onRecorded:()=>Promise<void>;
}){
  const key='operatoros:food-catering-handoff-batch:'+JSON.stringify([tenant,inquiry,quote]);
  const [marker,setMarker]=useState<Marker|null>(null),[unreadable,setUnreadable]=useState(false),[chosen,setChosen]=useState<number[]>([]),
    [busy,setBusy]=useState(false),[fault,setFault]=useState(''),[receipt,setReceipt]=useState<FoodCateringHandoffBatchReceipt|null>(null);
  const locked=useRef(false);
  const read=()=>{
    const raw=sessionStorage.getItem(key);if(raw===null)return null;
    const m=JSON.parse(raw) as Marker, x=m?.input;
    if(!m||m.tenant!==tenant||m.inquiry!==inquiry||m.quote!==quote||!uuid.test(m.batchId)||!x||!uuid.test(x.stationId)||
      !validRef.test(x.reference)||x.internalOnly!==true||!Array.isArray(x.lines)||x.lines.length<2||x.lines.length>20||
      x.lines.some(l=>!l||!integer(l.lineNo,1,20)||!integer(l.reviewRevision,1,2147483647)||!integer(l.readyUnits,1,5000)||
        !integer(l.shortfall,0,4999)||l.readyUnits+l.shortfall>5000)||new Set(x.lines.map(l=>l.lineNo)).size!==x.lines.length)
      throw Error('The original receiving batch cannot be verified.');
    return m;
  };
  useEffect(()=>{try{const saved=read();setMarker(saved);onBlocked(!!saved);}
    catch{setUnreadable(true);onBlocked(true);}},[key]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines=(report?.lines??[]).filter(l=>eligible.includes(l.lineNo)&&l.review&&
    (l.review.state==='ready'||l.review.state==='shortage'&&(l.review.shortfall??l.quantity)<l.quantity));
  const selected=lines.filter(l=>chosen.includes(l.lineNo));
  const submit=async(m:Marker)=>{
    if(locked.current||disabled||getActiveTenantId()!==tenant)return;locked.current=true;setBusy(true);setFault('');onBlocked(true);
    try{
      if(JSON.stringify(read())!==JSON.stringify(m))throw Error('Original receiving batch not verified. No write sent.');
      const result=await api.recordCateringHandoffBatch(tenant,inquiry,quote,m.batchId,m.input);
      if(getActiveTenantId()!==tenant)return;
      if(!exact(result,m)||JSON.stringify(read())!==JSON.stringify(m))throw Error('The exact handoff receipt was not confirmed. Retry the saved batch only.');
      sessionStorage.removeItem(key);setMarker(null);setReceipt(result);setChosen([]);onBlocked(false);
      try{await onRecorded();}catch{setFault('Original handoff recorded. Reload private handoff receipts to see current evidence.');}
    }catch(e){
      if(getActiveTenantId()!==tenant)return;
      const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
      if(['HANDOFF_CHANGED','HANDOFF_INDEPENDENT','HANDOFF_NOT_FOUND'].includes(code)){
        sessionStorage.removeItem(key);setMarker(null);setChosen([]);onBlocked(false);
        setFault('The receiving evidence is no longer eligible. No new handoff was recorded. Reload and review.');
        try{await onRecorded();}catch{}
      }else setFault(e instanceof Error?e.message:'Original receiving result unconfirmed. Retry only the saved batch.');
    }finally{locked.current=false;setBusy(false);}
  };
  function begin(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(disabled||busy||marker||unreadable||selected.length<2||getActiveTenantId()!==tenant)return;
    const data=new FormData(e.currentTarget),stationId=String(data.get('station')),reference=String(data.get('reference')).trim().toUpperCase();
    if(!stations.some(s=>s.id===stationId)||!validRef.test(reference)||data.get('confirm')!=='yes')return;
    const m:Marker={tenant,inquiry,quote,batchId:crypto.randomUUID(),input:{stationId,reference,internalOnly:true,
      lines:selected.map(l=>({lineNo:l.lineNo,reviewRevision:l.review!.revision,readyUnits:l.quantity-(l.review!.shortfall??0),
        shortfall:l.review!.shortfall??0})).sort((a,b)=>a.lineNo-b.lineNo)}};
    try{sessionStorage.setItem(key,JSON.stringify(m));if(JSON.stringify(read())!==JSON.stringify(m))throw Error();
      setMarker(m);setReceipt(null);onBlocked(true);void submit(m);}
    catch{setUnreadable(true);onBlocked(true);setFault('Could not preserve the receiving reference. No request sent.');}
  }
  if(!marker&&!unreadable&&!receipt&&(!report?.internalHandoffEnabled||lines.length<2))return null;
  return <section aria-label="Batch catering receiving handoff" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <h4 style={{margin:0}}>Receive multiple catering lines</h4>
    {fault&&<p role="alert">{fault}</p>}
    {unreadable?<p role="alert">Original receiving reference cannot be verified. Ask a manager to reconcile the original handoff.</p>:
      marker?<><p role="status">Original receiving handoff unconfirmed. Do not receive the portions again.</p>
      {marker.input.lines.map(l=><p key={l.lineNo}>Line #{l.lineNo}: {l.readyUnits} received, {l.shortfall} missing</p>)}
      <button type="button" style={button} disabled={disabled||busy} onClick={()=>void submit(marker)}>Retry original receiving batch</button></>:
      <>{receipt&&<article aria-label="Verified receiving batch receipt"><p role="status">Selected internal handoffs recorded together. Nothing dispatched.</p>
        {receipt.lines.map(l=><p key={l.lineNo}>Line #{l.lineNo}: {l.readyUnits} received, {l.shortfall} missing at {l.stationLabel} | {l.reference}</p>)}</article>}
      {lines.length>=2&&<form onSubmit={begin} aria-label="Record multiple internal handoffs" style={{display:'grid',gap:10}}>
        <p>Select lines physically received at one station. A different manager must have counted each line. Missing quantities stay missing.</p>
        {lines.map(l=><label key={l.lineNo}><input type="checkbox" checked={chosen.includes(l.lineNo)} disabled={disabled||busy}
          onChange={e=>setChosen(v=>e.target.checked?[...v,l.lineNo]:v.filter(n=>n!==l.lineNo))}/> Line #{l.lineNo}: {l.item} | {l.quantity-(l.review!.shortfall??0)} ready, {l.review!.shortfall??0} missing</label>)}
        <label>Batch receiving station<select name="station" style={field} required defaultValue=""><option value="">Select station</option>
          {stations.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
        <label>Batch internal reference<input name="reference" style={field} minLength={6} maxLength={40} required autoComplete="off"/></label>
        <label><input name="confirm" type="checkbox" value="yes" required/> I physically received all selected counted portions internally.</label>
        <button type="submit" style={{...buttonStyles.primary,minHeight:46}} disabled={disabled||busy||selected.length<2}>Record selected receiving handoffs ({selected.length})</button>
      </form>}</>}
  </section>;
}
