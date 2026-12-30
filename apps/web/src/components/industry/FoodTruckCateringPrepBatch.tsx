'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {getActiveTenantId,foodRegisterApi as api,type FoodCateringReadiness,type FoodCateringPrepBatchLine,type FoodCateringPrepBatchReceipt} from '@/lib/auth';
import FoodTruckPhysicalCountPad,{isPhysicalPortionCount} from './FoodTruckPhysicalCountPad';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

type Line=FoodCateringReadiness['lines'][number];
type Marker={tenant:string;inquiry:string;quote:string;batchId:string;lines:FoodCateringPrepBatchLine[]};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const panel={...cardStyle,display:'grid',gap:10,minWidth:0,padding:'clamp(10px,3vw,18px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
function markerKey(tenant:string,inquiry:string,quote:string){return 'operatoros:catering-prep-batch:'+JSON.stringify([tenant,inquiry,quote]);}
function readMarker(key:string,tenant:string,inquiry:string,quote:string):Marker|null{
  const raw=sessionStorage.getItem(key);if(raw===null)return null;
  const value=JSON.parse(raw) as Marker;
  if(!value||value.tenant!==tenant||value.inquiry!==inquiry||value.quote!==quote||!uuid.test(value.batchId)||
    !Array.isArray(value.lines)||value.lines.length<2||value.lines.length>20||
    value.lines.some(l=>!l||!integer(l.lineNo,1,20)||!integer(l.revision,0,2147483646)||!integer(l.planned,1,5000)||!integer(l.ready,0,l.planned))||
    new Set(value.lines.map(l=>l.lineNo)).size!==value.lines.length)throw Error('Could not verify the original counted batch.');
  return value;
}
function verifyReceipt(receipt:FoodCateringPrepBatchReceipt,marker:Marker){
  return receipt?.inquiryId===marker.inquiry&&receipt.quoteId===marker.quote&&receipt.batchId===marker.batchId&&
    Array.isArray(receipt.lines)&&receipt.lines.length===marker.lines.length&&new Set(receipt.lines.map(l=>l.reviewedAt)).size===1&&
    marker.lines.every((line,index)=>{
      const row=receipt.lines[index],missing=line.planned-line.ready;
      return !!row&&row.lineNo===line.lineNo&&row.revision===line.revision+1&&row.planned===line.planned&&row.ready===line.ready&&
        row.state===(missing?'shortage':'ready')&&row.shortfall===(missing||null)&&typeof row.reviewedAt==='string'&&Number.isFinite(Date.parse(row.reviewedAt));
    });
}
export default function FoodTruckCateringPrepBatch({tenant,inquiry,quote,lines,disabled,onBlocked,onRecorded}:{
  tenant:string;inquiry:string;quote:string;lines:Line[];disabled:boolean;onBlocked:(blocked:boolean)=>void;onRecorded:()=>Promise<unknown>;
}){
  const [open,setOpen]=useState(false),[draft,setDraft]=useState<Record<number,string>>({}),[marker,setMarker]=useState<Marker|null>(null);
  const [unreadable,setUnreadable]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[fault,setFault]=useState('');
  const [receipt,setReceipt]=useState<FoodCateringPrepBatchReceipt|null>(null);
  const locked=useRef(false),mounted=useRef(true),countInputs=useRef(new Map<number,HTMLInputElement>());
  const key=markerKey(tenant,inquiry,quote);
  const source=JSON.stringify(lines.map(line=>[line.lineNo,line.quantity,line.review?.revision??0]));
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
  useEffect(()=>{
    try{const saved=readMarker(key,tenant,inquiry,quote);setMarker(saved);onBlocked(!!saved);if(saved)setOpen(true);}
    catch{setUnreadable(true);onBlocked(true);}
  },[key,tenant,inquiry,quote,onBlocked]);
  useEffect(()=>{if(!marker)setDraft({});},[source,marker]);
  const chosen=lines.filter(line=>draft[line.lineNo]!==undefined&&draft[line.lineNo]!=='');
  const valid=chosen.length>=2&&chosen.length<=20&&chosen.every(line=>/^\d{1,4}$/.test(draft[line.lineNo])&&integer(Number(draft[line.lineNo]),0,line.quantity));
  const submit=async(original:Marker)=>{
    if(locked.current||disabled||getActiveTenantId()!==tenant)return;
    locked.current=true;setBusy(true);setFault('');setStatus('');onBlocked(true);
    try{
      const saved=readMarker(key,tenant,inquiry,quote);
      if(!saved||JSON.stringify(saved)!==JSON.stringify(original))throw Error('The saved batch cannot be verified; no new counts were sent.');
      const result=await api.recordCateringPrepBatch(tenant,inquiry,quote,original.batchId,original.lines);
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      if(!verifyReceipt(result,original)||JSON.stringify(readMarker(key,tenant,inquiry,quote))!==JSON.stringify(original))
        throw Error('Could not verify the exact count receipt. Retry the original batch only.');
      sessionStorage.removeItem(key);setMarker(null);setReceipt(result);setDraft({});setStatus('All selected measured counts recorded. No work was dispatched.');
      try{await onRecorded();}catch{setFault('The batch is recorded, but current prep readiness could not be loaded. Refresh before further review.');}
      onBlocked(false);
    }catch(error){
      if(!mounted.current||getActiveTenantId()!==tenant)return;
      const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
      if(code==='CATERING_PREP_VERSION'){
        // This explicit refusal follows an exact-command miss and precedes any new rows.
        sessionStorage.removeItem(key);setMarker(null);setDraft({});setReceipt(null);
        setFault('A selected line changed. No new batch counts were recorded. Review and measure again.');
        try{await onRecorded();}catch{}
        onBlocked(false);
      }else{
        setFault(error instanceof Error?error.message:'Could not confirm the original counted batch. Retry only its saved reference.');
      }
    }finally{locked.current=false;if(mounted.current)setBusy(false);}
  };
  const begin=(event:FormEvent)=>{
    event.preventDefault();
    if(disabled||busy||marker||unreadable||!valid||getActiveTenantId()!==tenant)return;
    const original={tenant,inquiry,quote,batchId:crypto.randomUUID(),lines:chosen.map(line=>({lineNo:line.lineNo,
      revision:line.review?.revision??0,planned:line.quantity,ready:Number(draft[line.lineNo])})).sort((a,b)=>a.lineNo-b.lineNo)};
    try{
      sessionStorage.setItem(key,JSON.stringify(original));
      if(JSON.stringify(readMarker(key,tenant,inquiry,quote))!==JSON.stringify(original))throw Error('Saved reference did not match.');
      setMarker(original);onBlocked(true);setReceipt(null);void submit(original);
    }catch{setUnreadable(true);onBlocked(true);setFault('Could not save the original counted batch. No request was sent.');}
  };
  if(!marker&&!unreadable&&!receipt&&lines.length<2)return null;
  return <section aria-label="Measured catering prep batch" style={panel}>
    {fault&&<p role="alert">{fault}</p>}{status&&<p role="status">{status}</p>}
    {unreadable?<p role="alert">The original count reference cannot be verified. Ask a manager to reconcile it before submitting another prep review.</p>:
      marker?<><p role="status">Original batch unconfirmed. Keep the same measurements; no second count is required.</p>
      {marker.lines.map(line=><p key={line.lineNo}>Line #{line.lineNo}: {line.ready} ready · {line.planned-line.ready} missing</p>)}
      <button type="button" style={button} disabled={disabled||busy} onClick={()=>void submit(marker)}>Retry original counted batch</button></>:
      <>{receipt&&<details><summary>Verified counted batch receipt</summary>{receipt.lines.map(line=><p key={line.lineNo}>Line #{line.lineNo}: {line.ready} ready · {line.planned-line.ready} missing · revision {line.revision}</p>)}</details>}
      {lines.length>=2&&<><button type="button" style={button} aria-expanded={open} disabled={disabled||busy} onClick={()=>setOpen(value=>!value)}>{open?'Hide batch count':'Count multiple prep lines'}</button>
      {open&&<form aria-label="Record multiple measured prep lines" onSubmit={begin} style={{display:'grid',gap:10,minWidth:0}}>
        <p>Enter physical ready portions for two or more approved lines. Blank lines will not be changed. Zero is an actual count.</p>
        <p>Tap a shortcut only after physically observing that count. Blank remains unreviewed; nothing is submitted until you record the selected lines.</p>
        <button type="button" style={button} disabled={disabled||busy||!lines.some(l=>!isPhysicalPortionCount(draft[l.lineNo]??'',l.quantity))} onClick={()=>{const next=lines.find(l=>!isPhysicalPortionCount(draft[l.lineNo]??'',l.quantity));if(next)countInputs.current.get(next.lineNo)?.focus();}}>Go to next uncounted prep line</button>
        {lines.map(line=><div key={line.lineNo} style={{...panel,padding:8}}><label style={{color:semantic.text}}>Line #{line.lineNo} · {line.item} · {line.quantity} planned
          <input ref={node=>{if(node)countInputs.current.set(line.lineNo,node);else countInputs.current.delete(line.lineNo);}} aria-label={'Ready portions for line '+line.lineNo} inputMode="numeric" maxLength={4} value={draft[line.lineNo]??''}
            onChange={event=>{const entered=event.currentTarget.value;setDraft(value=>({...value,[line.lineNo]:entered}));}} disabled={disabled||busy}
            style={{display:'block',width:'100%',minHeight:44,boxSizing:'border-box'}}/>
          {draft[line.lineNo]!==undefined&&draft[line.lineNo]!==''&&/^\d{1,4}$/.test(draft[line.lineNo])&&integer(Number(draft[line.lineNo]),0,line.quantity)&&
            <span>{draft[line.lineNo]} ready · {line.quantity-Number(draft[line.lineNo])} missing</span>}</label><FoodTruckPhysicalCountPad line={line.lineNo} planned={line.quantity} value={draft[line.lineNo]??''} disabled={disabled||busy} change={value=>setDraft(prev=>({...prev,[line.lineNo]:value}))}/></div>)}
        <button type="submit" style={{...buttonStyles.primary,minHeight:46}} disabled={disabled||busy||!valid}>Record selected counted lines together ({chosen.length})</button>
      </form>}</>}
    </>}
  </section>;
}
