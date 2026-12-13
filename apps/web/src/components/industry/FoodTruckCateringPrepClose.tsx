'use client';

import {useCallback,useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodCateringCloseInput,type FoodCateringCloseLine,type FoodCateringCloseView} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const panel={...cardStyle,padding:'clamp(10px,3vw,18px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const labels={hot:'Hot prep',cold:'Cold prep',pack:'Packing'} as const;
const errors={missing_handoff:'No counted handoff recorded.',changed_readiness:'Readiness changed after this handoff.',
  unconfirmed_handoff:'Receiving station or counted quantities cannot be confirmed.',counted:'Counted handoff matches current readiness.'} as const;
const digest=/^[a-f0-9]{64}$/;
const privateRef=/^[A-Z0-9][A-Z0-9-]{5,39}$/;
const message=(e:unknown)=>e&&typeof e==='object'&&'error' in e&&typeof e.error==='string'?e.error:'Could not confirm the prep reconciliation.';
const errorCode=(e:unknown)=>e&&typeof e==='object'&&'code' in e?String(e.code):'';
const isAccessLoss=(e:unknown)=>(e instanceof Error&&e.message.startsWith('Organization changed.'))||
  (e&&typeof e==='object'&&'status' in e&&[401,403,404].includes(Number(e.status)))||
  ['CATERING_MANAGER_REQUIRED','CATERING_PREP_UNAVAILABLE','TENANT_MODULE_WRITE_ACCESS_REQUIRED','TENANT_ACCESS_DENIED','NOT_FOUND'].includes(errorCode(e));
const states=new Set(['ready_to_reconcile','blocked','reconciled','reconciled_evidence_changed']);
const valid=(v:FoodCateringCloseView)=>v&&digest.test(v.basisDigest)&&states.has(v.status)&&
  typeof v.canClose==='boolean'&&typeof v.hasShortage==='boolean'&&typeof v.complete==='boolean'&&typeof v.independent==='boolean'&&
  Array.isArray(v.lines)&&v.lines.length>=1&&v.lines.length<=20&&v.lines.every(line=>
    Object.hasOwn(errors,line.state)&&typeof line.item==='string'&&Object.hasOwn(labels,line.lane)&&Number.isInteger(line.planned));
const utc=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';
type Pending={command:string;input:FoodCateringCloseInput};
function Counts({lines}:{lines:FoodCateringCloseLine[]}){
  return lines.map(line=><article key={line.lineNo} aria-label={line.item+' counted line'} style={panel}>
    <strong>{line.item}</strong>
    <p>{labels[line.lane]} · Approved {line.planned} · {line.stationLabel??'No receiving station confirmed'}</p>
    <p>Received {line.ready??'unknown'} · Missing {line.shortfall??'unknown'}</p>
    <p>{errors[line.state]}</p>
  </article>);
}
export default function FoodTruckCateringPrepClose({tenant,inquiry,quote,source}:{tenant:string;inquiry:string;quote:string;source:string}){
  const [view,setView]=useState<FoodCateringCloseView|null>(null),[current,setCurrent]=useState(false);
  const [error,setError]=useState(''),[working,setWorking]=useState(false),[pending,setPending]=useState<Pending|null>(null);
  const authority=useRef<AbortController|null>(null),write=useRef(false);
  const load=useCallback(async()=>{
    authority.current?.abort();
    const request=new AbortController();authority.current=request;
    setCurrent(false);setError('');
    try{
      const result=await api.cateringPrepClose(tenant,inquiry,quote,request.signal);
      if(request.signal.aborted)return;
      if(!valid(result))throw new Error('Invalid reconciliation');
      setView(result);setCurrent(true);
    }catch(e){
      if(request.signal.aborted)return;
      if(isAccessLoss(e)){setView(null);setPending(null);}
      else setError('Could not refresh current handoffs. No new reconciliation can be recorded.');
    }
  },[tenant,inquiry,quote]);
  useEffect(()=>{void load();return()=>authority.current?.abort();},[load,source]);
  async function submit(command:Pending){
    if(write.current)return;
    write.current=true;authority.current?.abort();setWorking(true);setPending(command);setError('');
    try{
      const saved=await api.recordCateringPrepClose(tenant,inquiry,quote,command.command,command.input);
      if(saved.id!==command.command||saved.basisDigest!==command.input.basisDigest||saved.internalOnly!==true)throw new Error();
      setPending(null);setView(v=>v?{...v,canClose:false,receipt:saved,status:'reconciled'}:v);
      await load();
    }catch(e){
      const code=errorCode(e);
      if(isAccessLoss(e)){setPending(null);setView(null);setCurrent(false);return;}
      if(code.startsWith('PREP_CLOSE_')){
        setPending(null);await load();setError(message(e));
      }else setError('The reconciliation was not confirmed. Retry the same request to avoid recording it twice.');
    }finally{write.current=false;setWorking(false);}
  }
  function confirm(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!view||!current||!view.canClose||!view.complete||!view.independent||!!view.receipt||pending||write.current)return;
    const data=new FormData(e.currentTarget),reference=String(data.get('reference')??'').trim().toUpperCase();
    const shortage=data.get('shortage')==='yes';
    if(!privateRef.test(reference)||data.get('counted')!=='yes'||shortage!==view.hasShortage)return;
    void submit({command:crypto.randomUUID(),input:{basisDigest:view.basisDigest,countedInternally:true,shortageAcknowledged:shortage,reference}});
  }
  if(!view)return null;
  const mayClose=current&&view.status==='ready_to_reconcile'&&view.canClose&&view.complete&&view.independent&&!view.receipt;
  return <section aria-label="Supervisor catering reconciliation" style={panel}>
    <h4>Supervisor catering reconciliation</h4>
    <p>Compare all approved prep lines with the counted handoffs. This records an internal reconciliation only. It does not dispatch food, notify anyone, or record a payment.</p>
    <button type="button" style={button} disabled={working||!!pending} onClick={()=>void load()}>Refresh counted handoffs</button>
    {error&&<p role="alert">{error}</p>}
    <section aria-label="Current counted handoffs" style={panel}>
      <h5>Current counted handoffs</h5>
      {view.status==='blocked'&&<p role="status">{view.complete&&!view.independent?
        'A different supervisor must reconcile these handoffs.':'Blocked: resolve the missing or changed handoffs first.'}</p>}
      {!current&&<p>Current handoff evidence hasn’t been refreshed.</p>}
      <Counts lines={view.lines}/>
    </section>
    {view.receipt&&<section aria-label="Original supervisor receipt" style={panel}>
      <h5>Original supervisor receipt</h5>
      <p>{view.receipt.supervisor} · {utc(view.receipt.at)} · {view.receipt.reference}</p>
      <p>{view.receipt.shortageAcknowledged?'Shortage acknowledged.':'No shortage recorded in this receipt.'}</p>
      {view.status==='reconciled_evidence_changed'&&<p role="alert">Current readiness changed after reconciliation. The original receipt below is unchanged.</p>}
      <Counts lines={view.receipt.snapshot}/>
    </section>}
    {pending?<button type="button" style={button} disabled={working} onClick={()=>void submit(pending)}>Retry original supervisor reconciliation</button>:
      mayClose&&<form key={view.basisDigest} aria-label="Reconcile counted catering handoffs" onSubmit={confirm} style={panel}>
        <label>Internal reconciliation reference <input name="reference" required minLength={6} maxLength={40} autoComplete="off"/></label>
        <label><input name="counted" type="checkbox" value="yes" required/> I compared every counted handoff with the approved quantities.</label>
        {view.hasShortage&&<label><input name="shortage" type="checkbox" value="yes" required/> I acknowledge the counted shortages.</label>}
        <button type="submit" style={button} disabled={working}>Record supervisor reconciliation</button>
      </form>}
  </section>;
}
