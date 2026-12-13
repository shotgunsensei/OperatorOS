'use client';

import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {PetParentBookingRequest} from './PetParentBookingRequest';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

type Report={pet:string;date:string;outcome:string;summary:string};
type Stage='consent_required'|'ready'|'checking'|'denied';
const route='/api/pet-parent-pilot';
const outcomes:Record<string,string>={as_planned:'Completed as planned',adapted:'Completed with adjustments',ended_early:'Ended early'};
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',maxWidth:620,marginInline:'auto',minWidth:0},
  wrap:{whiteSpace:'pre-wrap',overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;

async function call(action:'access'|'admit'|'report',signal:AbortSignal):Promise<unknown>{
  const post=action==='admit';
  const response=await fetch(route+'/'+action,{credentials:'same-origin',cache:'no-store',signal,method:post?'POST':'GET',
    ...(post?{headers:{'Content-Type':'application/json'},body:JSON.stringify({consent:'read_one_released_visit_v1'})}:{})});
  if(!response.ok)throw new Error('Pilot access unavailable.');
  return response.json();
}
function isStage(raw:unknown):raw is {stage:'consent_required'|'ready'}{
  if(!raw||typeof raw!=='object'||Object.keys(raw).length!==1)return false;
  return 'stage' in raw&&(raw.stage==='consent_required'||raw.stage==='ready');
}
function isReport(raw:unknown):raw is {report:Report}{
  if(!raw||typeof raw!=='object'||Object.keys(raw).length!==1||!('report' in raw)||!raw.report||typeof raw.report!=='object')return false;
  const item=raw.report as Partial<Report>;
  return Object.keys(item).length===4&&typeof item.pet==='string'&&item.pet.length<=160&&typeof item.date==='string'&&
    /^\d{4}-\d{2}-\d{2}$/.test(item.date)&&typeof item.outcome==='string'&&Object.hasOwn(outcomes,item.outcome)&&
    typeof item.summary==='string'&&item.summary.length<=1000;
}

// Staged only: no page, navigation, grant-token links, account creation, generic
// workspace shell or service worker. The signed pilot API is the only authority.
export function PetParentPilotEntry({syntheticBookingRequests=false}:{syntheticBookingRequests?:boolean}={}){
  const [stage,setStage]=useState<Stage>('checking');
  const [requestGeneration,setRequestGeneration]=useState(0);
  const [agreed,setAgreed]=useState(false);
  const [report,setReport]=useState<Report|null>(null);
  const busy=useRef(false),generation=useRef(0),latest=useRef<AbortController|null>(null);
  const [reading,setReading]=useState(false);
  async function run(action:'access'|'admit'|'report'){
    if(busy.current)return;
    busy.current=true;
    setReport(null);setReading(true);
    if(action==='access')setRequestGeneration(previous=>previous+1);
    const controller=new AbortController();
    latest.current?.abort();
    latest.current=controller;
    const token=++generation.current;
    const current=()=>generation.current===token&&!controller.signal.aborted;
    try{
      const value=await call(action,controller.signal);
      if(!current())return;
      if(action==='report'){
        if(!isReport(value))throw new Error('Unverified report format.');
        setReport(value.report);
      }else{
        if(!isStage(value))throw new Error('Unverified admission state.');
        setStage(value.stage);
        setAgreed(false);
      }
    }catch{
      if(current()){setReport(null);setStage('denied');setAgreed(false);}
    }finally{
      if(current()){setReading(false);busy.current=false;}
    }
  }
  useEffect(()=>{
    void run('access');
    return ()=>{generation.current++;latest.current?.abort();busy.current=false;};
  },[]);
  return <section aria-label="Private pet report pilot" style={css.panel}>
    <h1>Private pet visit report</h1>
    {stage==='checking'&&<p role="status">Checking signed access…</p>}
    {stage==='denied'&&<p role="status">This signed account has no current access to a released report.</p>}
    {stage==='consent_required'&&<>
      <p>This private pilot gives this signed account read-only access to one released visit report. It does not give you access to the business workspace or let you change a booking. The business can withdraw access.</p>
      <label><input type="checkbox" checked={agreed} onChange={event=>setAgreed(event.target.checked)}/>
        I agree to open the single released visit report for this account.</label>
      <div><button style={buttonStyles.primary} type="button" disabled={!agreed||reading}
        onClick={()=>void run('admit')}>Accept and continue</button></div>
    </>}
    {stage==='ready'&&<div>
      {!report&&<button style={buttonStyles.primary} type="button" disabled={reading} onClick={()=>void run('report')}>Read released visit</button>}
      {report&&<button style={buttonStyles.secondary} type="button" onClick={()=>setReport(null)}>Hide visit report</button>}
    </div>}
    {stage==='ready'&&syntheticBookingRequests&&<PetParentBookingRequest key={requestGeneration}/>}
    {stage!=='checking'&&<button style={buttonStyles.secondary} type="button" disabled={reading}
      onClick={()=>void run('access')}>Check access again</button>}
    {report&&<article aria-label="Released pet visit">
      <h2>{report.pet}</h2><p>{report.date} · {outcomes[report.outcome]}</p><p style={css.wrap}>{report.summary}</p>
    </article>}
  </section>;
}
