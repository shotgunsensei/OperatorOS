'use client';

import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {foodRegisterApi as api,type FoodCateringPrepAction,type FoodCateringReadiness,type FoodCateringHandoff,type FoodRegisterStation} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,padding:'clamp(10px,3vw,18px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const labels={hot:'Hot prep',cold:'Cold prep',pack:'Packing'} as const;
const utc=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';
type Work=()=>Promise<void>;
type Line=FoodCateringReadiness['lines'][number];

export default function FoodTruckCateringReadiness({tenant,inquiry,quote}:{tenant:string;inquiry:string;quote:string}){
  const [report,setReport]=useState<FoodCateringReadiness|null>(null);
  const [handoffs,setHandoffs]=useState<{handoffs:FoodCateringHandoff[];eligible:number[]}|null>(null);
  const [stations,setStations]=useState<FoodRegisterStation[]>([]);
  const loadHandoffs=async()=>{
    const evidence=await api.cateringPrepHandoffs(tenant,inquiry,quote);
    setHandoffs(evidence);
    if(evidence.eligible.length)setStations((await api.stations(tenant)).stations);
  };
  const headings=useRef(new Map<number,HTMLHeadingElement>());
  const [triage,setTriage]=useState<{report:FoodCateringReadiness;line:Line|null}|null>(null);
  useEffect(()=>{
    if(triage&&report===triage.report&&triage.line)headings.current.get(triage.line.lineNo)?.focus();
  },[report,triage]);
  const [pending,setPending]=useState<Work|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  const disabled=busy||!!pending;
  const refresh=async()=>{
    setTriage(null);setHandoffs(null);
    try{
      const latest=await api.cateringReadiness(tenant,inquiry,quote);
      setReport(latest);
      return latest;
    }catch(e){setReport(null);throw e;}
  };
  const reviewShortage=async()=>{
    const latest=await refresh();
    const line=latest.lines.find(row=>row.review?.state==='shortage'&&row.review.shortfall!==null&&
      Number.isInteger(row.review.shortfall)&&row.review.shortfall>0&&row.review.shortfall<=row.quantity)??null;
    setTriage({report:latest,line});
  };
  const run=async(work:Work)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not confirm the prep review.');}
    finally{lock.current=false;setBusy(false);}
  };
  function save(line:Line,action:FoodCateringPrepAction){
    const command=crypto.randomUUID();
    const work=async()=>{
      try{await api.recordCateringReadiness(tenant,inquiry,quote,line.lineNo,command,action);}
      catch(e){
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(code&&!code.endsWith('_RETRY')){
          setPending(null);
          if(code==='CATERING_PREP_VERSION')await refresh();
        }
        throw e;
      }
      setPending(null);setHandoffs(null);await refresh();
    };
    void run(async()=>{setPending(()=>work);await work();});
  }
  function accept(event:FormEvent<HTMLFormElement>,line:Line){
    event.preventDefault();
    if(disabled||!line.review||line.review.state==='needs_review')return;
    const data=new FormData(event.currentTarget),ref=String(data.get('reference')??'').trim().toUpperCase();
    if(!/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(ref)||data.get('confirm')!=='yes')return;
    const command=crypto.randomUUID(),shortfall=line.review.shortfall??0;
    const input={stationId:String(data.get('station')),reviewRevision:line.review.revision,readyUnits:line.quantity-shortfall,
      shortfall,reference:ref,internalOnly:true as const};
    const work=async()=>{
      try{await api.recordCateringPrepHandoff(tenant,inquiry,quote,line.lineNo,command,input);}
      catch(e){
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(code&&!code.endsWith('_RETRY'))setPending(null);
        throw e;
      }
      setPending(null);await loadHandoffs();
    };
    void run(async()=>{setPending(()=>work);await work();});
  }
  function shortage(event:FormEvent<HTMLFormElement>,line:Line){
    event.preventDefault();if(disabled)return;
    const raw=String(new FormData(event.currentTarget).get('shortfall')??'').trim();
    if(!/^\d{1,4}$/.test(raw)||Number(raw)<1||Number(raw)>line.quantity){
      setError('Enter a whole missing quantity between 1 and '+line.quantity+'.');return;
    }
    save(line,{state:'shortage',revision:line.review?.revision??0,shortfall:Number(raw)});
  }
  return <section aria-label="Manager prep readiness" style={panel}>
    <h4>Manager prep readiness</h4>
    <p>Review the frozen approved quantities. These statuses stay with managers; they do not dispatch kitchen work or notify staff.</p>
    {error&&<p role="alert">{error}</p>}
    {pending&&<div><p role="status">The review is unconfirmed. Retry the original action before submitting another.</p>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original prep review</button></div>}
    <button type="button" style={button} disabled={disabled} onClick={()=>void run(async()=>{await refresh();})}>{report?'Refresh prep readiness':'Load prep readiness'}</button>
    <button type="button" style={button} disabled={disabled} onClick={()=>void run(reviewShortage)}>Review next shortage</button>
    {triage&&triage.report===report&&<p role="status">{triage.line?
      'First recorded shortage in quote order. Check the physical count before updating readiness.':
      'No recorded shortages on this quote. Lines needing review are not confirmed ready.'}</p>}
    {report&&<>
      {report.internalHandoffEnabled&&<button type="button" style={button} disabled={disabled} onClick={()=>void run(loadHandoffs)}>Load private handoff receipts</button>}
      {handoffs&&<p>Internal handoff only. A different manager must record the receiving station. It does not mark anything sent.</p>}
      <p>Prep due {utc(report.dueAt)} · Service {utc(report.serviceAt)} · {report.headcount} guests</p>
      {report.lines.map(line=><article key={line.lineNo+':'+(line.review?.revision??0)} aria-label={line.item+' prep readiness'} style={panel}>
        <h5 tabIndex={-1} style={{margin:0}} ref={node=>{
          if(node)headings.current.set(line.lineNo,node);else headings.current.delete(line.lineNo);
        }}>{line.item}</h5><p>{labels[line.lane]} · Planned quantity {line.quantity}</p>
        <p>{line.review?.state==='ready'?'Ready':line.review?.state==='shortage'?'Shortage: '+line.review.shortfall+' missing':'Needs review'}
          {line.review&&<> · Revision {line.review.revision}</>}</p>
        <button type="button" style={button} disabled={disabled||line.review?.state==='ready'}
          onClick={()=>save(line,{state:'ready',revision:line.review?.revision??0})}>Mark ready</button>
        {line.review&&line.review.state!=='needs_review'&&<button type="button" style={button} disabled={disabled}
          onClick={()=>save(line,{state:'needs_review',revision:line.review?.revision??0})}>Return to needs review</button>}
        {handoffs?.handoffs.filter(row=>row.lineNo===line.lineNo).map(row=><p key={row.reference}>
          Internal handoff to {row.stationLabel}: {row.readyUnits} ready, {row.shortfall} missing · {row.reference}
          {row.reviewRevision!==line.review?.revision?' · Historical readiness revision '+row.reviewRevision:''}
        </p>)}
        {handoffs?.eligible.includes(line.lineNo)&&line.review&&<form aria-label={'Record internal handoff for '+line.item}
          style={{display:'grid',gap:6,minWidth:0}} onSubmit={e=>accept(e,line)}>
          <p>{line.quantity-(line.review.shortfall??0)} ready, {line.review.shortfall??0} missing</p>
          <label>Receiving station <select name="station" required defaultValue=""><option value="">Select station</option>
            {stations.map(station=><option key={station.id} value={station.id}>{station.label}</option>)}</select></label>
          <label>Internal handoff reference <input name="reference" minLength={6} maxLength={40} required autoComplete="off"/></label>
          <label><input type="checkbox" name="confirm" value="yes" required/> I received the counted portions internally.</label>
          <button type="submit" style={button} disabled={disabled}>Record manager handoff</button>
        </form>}
        <form aria-label={'Report shortage for '+line.item} style={{display:'grid',gap:6,minWidth:0}} onSubmit={e=>shortage(e,line)}>
          <label>Missing quantity<input name="shortfall" inputMode="numeric" maxLength={4} required disabled={disabled}
            style={{display:'block',width:'100%',minHeight:44,boxSizing:'border-box'}}/></label>
          <button style={button} disabled={disabled}>Record shortage</button>
        </form>
      </article>)}
    </>}
  </section>;
}
