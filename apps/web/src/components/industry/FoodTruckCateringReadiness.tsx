'use client';

import {useEffect,useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {getActiveTenantId,foodRegisterApi as api,type FoodCateringPrepAction,type FoodCateringReadiness,type FoodCateringHandoff,type FoodRegisterStation} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import FoodTruckPhysicalCountPad from './FoodTruckPhysicalCountPad';
import FoodTruckCateringPrepBatch from './FoodTruckCateringPrepBatch';
import FoodTruckCateringHandoffBatch from './FoodTruckCateringHandoffBatch';
import FoodTruckCateringDispatch from './FoodTruckCateringDispatch';
import FoodTruckCateringCloseout from './FoodTruckCateringCloseout';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,padding:'clamp(10px,3vw,18px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const selectedButton={...button,...buttonStyles.primary,minHeight:46};
const labels={hot:'Hot prep',cold:'Cold prep',pack:'Packing'} as const;
const matchPattern=/^[a-f0-9]{12}$/;
const utc=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';
type Work=()=>Promise<void>;
type Line=FoodCateringReadiness['lines'][number];
type Lane=Line['lane']|'all';
type StatusFilter='all'|'ready'|'shortage'|'needs_review';
const statusOptions:Record<StatusFilter,string>={all:'All statuses',ready:'Ready',shortage:'Recorded shortage',needs_review:'Needs review'};
const lanes:readonly Lane[]=['all','hot','cold','pack'];
const laneLabel=(lane:Lane)=>lane==='all'?'All lanes':labels[lane];
const forLane=(lines:Line[],lane:Lane)=>lane==='all'?lines:lines.filter(line=>line.lane===lane);
function shortfall(line:Line){
  const review=line.review;
  return review?.state==='shortage'&&review.shortfall!==null&&Number.isInteger(review.shortfall)&&
    review.shortfall>0&&review.shortfall<=line.quantity?review.shortfall:null;
}

const readinessState=(line:Line):Exclude<StatusFilter,'all'>=>
  line.review?.state==='ready'?'ready':shortfall(line)!==null?'shortage':'needs_review';

function measuredPortions(raw:string,planned:number):number|null {
  if(!Number.isInteger(planned)||planned<1||planned>5000||!/^\d{1,4}$/.test(raw))return null;
  const count=Number(raw);
  return count<=planned?count:null;
}
function CountedPortions({line,disabled,record,inputRef}:{line:Line;disabled:boolean;record:(count:number)=>void;
  inputRef:(node:HTMLInputElement|null)=>void}){
  const [raw,setRaw]=useState('');
  const count=measuredPortions(raw,line.quantity);
  return <details><summary>Record counted portions</summary>
    <form aria-label={'Record counted portions for '+line.item} style={{display:'grid',gap:6,minWidth:0,color:semantic.text}}
      onSubmit={event=>{event.preventDefault();if(!disabled&&count!==null)record(count);}}>
      <p>Enter the portions physically ready for this approved line. Nothing is dispatched.</p>
      <label>Counted ready portions<input ref={inputRef} inputMode="numeric" value={raw} onChange={event=>setRaw(event.currentTarget.value)}
        required maxLength={4} disabled={disabled} style={{display:'block',width:'100%',minHeight:44,boxSizing:'border-box'}}/></label>
      <FoodTruckPhysicalCountPad line={line.lineNo} planned={line.quantity} value={raw} change={setRaw} disabled={disabled}/>
      {count!==null?<p>{count} ready · {line.quantity-count} missing</p>:raw&&<p>Enter a whole count from 0 to {line.quantity}.</p>}
      <button type="submit" style={button} disabled={disabled||count===null}>Save counted portions</button>
    </form>
  </details>;
}

export default function FoodTruckCateringReadiness({tenant,inquiry,quote}:{tenant:string;inquiry:string;quote:string}){
  const [lane,setLane]=useState<Lane>('all');
  const [statusFilter,setStatusFilter]=useState<StatusFilter>('all');
  const [report,setReport]=useState<FoodCateringReadiness|null>(null);
  const [handoffs,setHandoffs]=useState<{handoffs:FoodCateringHandoff[];eligible:number[]}|null>(null);
  const [stations,setStations]=useState<FoodRegisterStation[]>([]);
  const loadHandoffs=async()=>{
    const evidence=await api.cateringPrepHandoffs(tenant,inquiry,quote);
    setHandoffs(evidence);
    if(evidence.eligible.length)setStations((await api.stations(tenant)).stations);
  };
  const headings=useRef(new Map<number,HTMLHeadingElement>());
  const countInputs=useRef(new Map<number,HTMLInputElement>());
  const [triage,setTriage]=useState<{report:FoodCateringReadiness;line:Line|null;mode:'count'|'shortage'}|null>(null);
  const [pending,setPending]=useState<Work|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  const [batchBlocked,setBatchBlocked]=useState(true);
  const [handoffBlocked,setHandoffBlocked]=useState(false);
  const disabled=busy||!!pending||batchBlocked||handoffBlocked;
  useEffect(()=>{
    if(disabled||!triage||report!==triage.report||!triage.line)return;
    if(triage.mode==='shortage'){headings.current.get(triage.line.lineNo)?.focus();return;}
    const input=countInputs.current.get(triage.line.lineNo);
    const disclosure=input?.closest('details');
    if(input&&disclosure){disclosure.open=true;input.focus();}
  },[report,triage,disabled]);
  const activeDownload=useRef<AbortController|null>(null);
  useEffect(()=>()=>activeDownload.current?.abort(),[]);
  const downloadLane=async()=>{
    if(lane==='all'||!report||!report.matchCode||!matchPattern.test(report.matchCode)||!forLane(report.lines,lane).length)return;
    const ctrl=new AbortController();activeDownload.current=ctrl;
    try{
      const current=await api.cateringLaneSheet(tenant,inquiry,quote,lane,ctrl.signal);
      if(ctrl.signal.aborted||getActiveTenantId()!==tenant)return;
      if(current.matchCode!==report.matchCode)
        throw new Error('The tally does not match the loaded approved prep brief. Refresh prep readiness.');
      const exactUtc=(value:string)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
      const loaded=forLane(report.lines,lane);
      const expected=new Map(loaded.map(line=>[line.lineNo,line.quantity]));
      if(current.lane!==lane||!exactUtc(current.dueAt)||!exactUtc(current.serviceAt)||current.dueAt>=current.serviceAt||
        current.dueAt!==report.dueAt||current.serviceAt!==report.serviceAt||
        !Array.isArray(current.lines)||!current.lines.length||current.lines.length>20||current.lines.length!==loaded.length||
        expected.size!==loaded.length||current.lines.some(row=>!row||typeof row!=='object')||
        new Set(current.lines.map(row=>row.lineNo)).size!==current.lines.length)
        throw new Error('Could not verify the selected prep lane. Refresh prep readiness.');
      const rows=current.lines.map(row=>{
        if(!Number.isInteger(row.lineNo)||row.lineNo<1||row.lineNo>20||
          !Number.isInteger(row.quantity)||row.quantity<1||row.quantity>5000||expected.get(row.lineNo)!==row.quantity)
          throw new Error('Could not verify the selected prep lane. Refresh prep readiness.');
        const shortage=row.state==='shortage'&&row.shortfall!==null&&Number.isInteger(row.shortfall)&&row.shortfall>0&&row.shortfall<=row.quantity;
        if(!shortage&&(!['ready','needs_review'].includes(row.state)||row.shortfall!==null))
          throw new Error('Could not verify the selected prep lane.');
        const status=shortage?'Shortage: '+row.shortfall+' missing':row.state==='ready'?'Ready':'Needs review';
        return 'Approved line #'+row.lineNo+' | Planned '+row.quantity+' | '+status;
      });
      const sheet=['Internal catering prep tally | '+labels[lane],'Approved prep match code: '+current.matchCode,'Prep due '+utc(current.dueAt),'Service '+utc(current.serviceAt),
        'Use only beside the original approved prep brief. This tally omits item names and may go stale.',
        'This does not dispatch work or change readiness.','',...rows,''].join('\n');
      const url=URL.createObjectURL(new Blob([sheet],{type:'text/plain;charset=utf-8'}));
      const link=document.createElement('a');link.href=url;link.download='catering-prep-'+lane+'.txt';
      document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),30_000);
    }catch(e){
      if(ctrl.signal.aborted)return;
      if(e&&typeof e==='object'&&'error' in e&&typeof e.error==='string')throw new Error(e.error);
      throw e;
    }finally{if(activeDownload.current===ctrl)activeDownload.current=null;}
  };
  const refresh=async(check?:(latest:FoodCateringReadiness)=>void)=>{
    setTriage(null);setHandoffs(null);
    try{
      const latest=await api.cateringReadiness(tenant,inquiry,quote);
      check?.(latest);
      setReport(latest);
      return latest;
    }catch(e){setReport(null);throw e;}
  };
  const reviewShortage=async()=>{
    const latest=await refresh();
    const line=forLane(latest.lines,lane).find(row=>shortfall(row)!==null)??null;
    if(line)setStatusFilter(current=>current==='shortage'?current:'all');
    setTriage({report:latest,line,mode:'shortage'});
  };
  const countNext=async()=>{
    const expected=report?.matchCode;
    const latest=await refresh(candidate=>{
      if(!candidate?.matchCode||candidate.matchCode!==expected||!matchPattern.test(candidate.matchCode)||getActiveTenantId()!==tenant||
        !Array.isArray(candidate.lines)||candidate.lines.length>20||candidate.lines.some(line=>!line||
          !Number.isInteger(line.lineNo)||line.lineNo<1||line.lineNo>20||
          !Object.hasOwn(labels,line.lane)||!Number.isInteger(line.quantity)||line.quantity<1||line.quantity>5000)||
        new Set(candidate.lines.map(line=>line.lineNo)).size!==candidate.lines.length)
        throw new Error('Could not verify the approved prep lines. Refresh before counting.');
    });
    const line=forLane(latest.lines,lane).find(row=>!row.review||row.review.state==='needs_review')??null;
    if(line)setStatusFilter(current=>current==='needs_review'?current:'all');
    setTriage({report:latest,line,mode:'count'});
  };
  const run=async(work:Work)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not confirm the prep review.');}
    finally{lock.current=false;setBusy(false);}
  };
  function save(line:Line,action:FoodCateringPrepAction,confirmReceipt=false){
    const command=crypto.randomUUID();
    const work=async()=>{
      try{
        const receipt=await api.recordCateringReadiness(tenant,inquiry,quote,line.lineNo,command,action);
        if(confirmReceipt&&(receipt.revision!==action.revision+1||receipt.state!==action.state||
          receipt.shortfall!==(action.state==='shortage'?action.shortfall:null)))
          throw new Error('Could not verify the exact counted-portions receipt.');
      }catch(e){
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(code&&!code.endsWith('_RETRY')){
          setPending(null);
          if(code==='CATERING_PREP_VERSION')await refresh();
          else if(confirmReceipt&&['CATERING_PREP_UNAVAILABLE','TENANT_MODULE_WRITE_ACCESS_REQUIRED',
            'TENANT_MODULE_ACCESS_REQUIRED','TENANT_WRITE_ACCESS_REQUIRED'].includes(code)){
            setReport(null);setHandoffs(null);setTriage(null);
          }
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
  function recordCount(line:Line,count:number){
    if(disabled||lock.current||getActiveTenantId()!==tenant||!report?.matchCode||!matchPattern.test(report.matchCode)||
      !report.lines.includes(line)||!Number.isInteger(line.lineNo)||line.lineNo<1||line.lineNo>20||
      !Number.isInteger(count)||count<0||count>line.quantity)return;
    const revision=line.review?.revision??0;
    const missing=line.quantity-count;
    save(line,missing>0?{state:'shortage',revision,shortfall:missing}:{state:'ready',revision},true);
  }
  const visibleLines=report?forLane(report.lines,lane):[];
  const shown=visibleLines.filter(line=>statusFilter==='all'||readinessState(line)===statusFilter);
  const shownSet=new Set(shown);
  const readyCount=visibleLines.filter(line=>readinessState(line)==='ready').length;
  const shortageCount=visibleLines.filter(line=>shortfall(line)!==null).length;
  const unknownCount=visibleLines.length-readyCount-shortageCount;
  return <section aria-label="Manager prep readiness" style={panel}>
    <h4>Manager prep readiness</h4>
    <p>Review the frozen approved quantities. These statuses stay with managers; they do not dispatch kitchen work or notify staff.</p>
    {error&&<p role="alert">{error}</p>}
    <FoodTruckCateringPrepBatch key={tenant+":"+inquiry+":"+quote} tenant={tenant} inquiry={inquiry} quote={quote} lines={visibleLines}
      disabled={busy||!!pending||handoffBlocked||!!report?.internalCloseout} onBlocked={setBatchBlocked} onRecorded={refresh}/>
    <FoodTruckCateringHandoffBatch tenant={tenant} inquiry={inquiry} quote={quote} report={report} eligible={handoffs?.eligible??[]} stations={stations}
      disabled={busy||!!pending||batchBlocked||!!report?.internalCloseout} onBlocked={setHandoffBlocked} onRecorded={loadHandoffs}/>
    {pending&&<div><p role="status">The review is unconfirmed. Retry the original action before submitting another.</p>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original prep review</button></div>}
    <button type="button" style={button} disabled={disabled} onClick={()=>void run(async()=>{await refresh();})}>{report?'Refresh prep readiness':'Load prep readiness'}</button>
    <button type="button" style={button} disabled={disabled} onClick={()=>void run(reviewShortage)}>Review next shortage</button>
    {report&&<button type="button" style={button} disabled={disabled||!report.matchCode||!matchPattern.test(report.matchCode)}
      onClick={()=>void run(countNext)}>Count next unreviewed line</button>}
    {triage?.mode==='count'&&triage.report===report&&<p role="status">{triage.line?
      'First line needing a count in '+laneLabel(lane)+'. Enter the portions physically ready.' :
      'No lines are awaiting a new count in '+laneLabel(lane)+'. Review recorded shortages separately.'}</p>}
    {triage?.mode==='shortage'&&triage.report===report&&<p role="status">{triage.line?
      (lane==='all'?'First recorded shortage in quote order.':'First recorded shortage in '+laneLabel(lane)+'.')+' Check the physical count before updating readiness.':
      (lane==='all'?'No recorded shortages on this quote.':'No recorded shortages in '+laneLabel(lane)+'.')+' Lines needing review are not confirmed ready.'}</p>}
    {report&&<>
      {report.internalCloseout&&<p role="status">Internal prep is closed. Original review and dispatch records are retained; new readiness changes are disabled.</p>}
      {report.internalHandoffEnabled&&<FoodTruckCateringCloseout tenant={tenant} inquiry={inquiry} quote={quote} disabled={disabled} onRecorded={()=>void refresh()}/>}
      {report.internalHandoffEnabled&&<FoodTruckCateringDispatch tenant={tenant} inquiry={inquiry} quote={quote} disabled={disabled}/>}
      {report.internalHandoffEnabled&&<button type="button" style={button} disabled={disabled} onClick={()=>void run(loadHandoffs)}>Load private handoff receipts</button>}
      {handoffs&&<p>Internal handoff only. A different manager must record the receiving station. It does not mark anything sent.</p>}
      {report.matchCode&&matchPattern.test(report.matchCode)&&<p>Approved prep match code: {report.matchCode}</p>}
      <p>Prep due {utc(report.dueAt)} · Service {utc(report.serviceAt)} · {report.headcount} guests</p>
      <div role="group" aria-label="Prep lanes" style={{display:'flex',gap:6,flexWrap:'wrap'}}>
        {lanes.map(value=><button key={value} type="button" style={lane===value?selectedButton:button} aria-pressed={lane===value}
          disabled={disabled} onClick={()=>{setLane(value);setTriage(null);}}>{laneLabel(value)}</button>)}
      </div>
      <label>Filter prep lines by status <select value={statusFilter} disabled={disabled}
        onChange={event=>{setStatusFilter(event.currentTarget.value as StatusFilter);setTriage(null);}}
        style={{display:'block',width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box'}}>
        {Object.entries(statusOptions).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      {statusFilter!=='all'&&<p>{shown.length} of {visibleLines.length} lines shown. Lane counts and tally cover every line in this lane.</p>}
      {lane!=='all'&&visibleLines.length>0&&<>
        <p>The lane tally omits item names. Use it only beside the original approved prep brief and match the approved line numbers.</p>
        <button type="button" style={button} disabled={disabled||!report.matchCode||!matchPattern.test(report.matchCode)} onClick={()=>void run(downloadLane)}>Download selected lane tally</button></>}
      <p>{visibleLines.length} prep {visibleLines.length===1?'line':'lines'}: {readyCount} ready, {shortageCount} {shortageCount===1?'shortage':'shortages'}, {unknownCount} {unknownCount===1?'needs':'need'} review.</p>
      {visibleLines.length===0&&<p>No approved prep lines in this lane.</p>}
      {visibleLines.length>0&&shown.length===0&&<p>No approved prep lines match this status in the selected lane.</p>}
      {report.lines.map(line=><article key={(report.matchCode??'unverified')+':'+line.lineNo+':'+(line.review?.revision??0)}
        aria-label={line.item+' prep readiness'} hidden={!shownSet.has(line)} style={shownSet.has(line)?panel:{display:'none'}}>
        <h5 tabIndex={-1} style={{margin:0}} ref={node=>{
          if(node)headings.current.set(line.lineNo,node);else headings.current.delete(line.lineNo);
        }}>{line.item}</h5><p>Approved line #{line.lineNo}</p><p>{labels[line.lane]} · Planned quantity {line.quantity}</p>
        <p>{line.review?.state==='ready'?'Ready':shortfall(line)!==null?'Shortage: '+shortfall(line)+' missing':'Needs review'}
          {line.review&&<> · Revision {line.review.revision}</>}</p>
        <button type="button" style={button} disabled={disabled||!!report.internalCloseout||line.review?.state==='ready'}
          onClick={()=>save(line,{state:'ready',revision:line.review?.revision??0})}>Mark ready</button>
        {line.review&&line.review.state!=='needs_review'&&<button type="button" style={button} disabled={disabled||!!report.internalCloseout}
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
          <button type="submit" style={button} disabled={disabled||!!report.internalCloseout}>Record manager handoff</button>
        </form>}
        {report.matchCode&&matchPattern.test(report.matchCode)&&line.lineNo>=1&&
          <CountedPortions line={line} disabled={disabled||!!report.internalCloseout} record={count=>recordCount(line,count)} inputRef={node=>{
            if(node)countInputs.current.set(line.lineNo,node);else countInputs.current.delete(line.lineNo);
          }}/>}
        <form aria-label={'Report shortage for '+line.item} style={{display:'grid',gap:6,minWidth:0}} onSubmit={e=>shortage(e,line)}>
          <label>Missing quantity<input name="shortfall" inputMode="numeric" maxLength={4} required disabled={disabled}
            style={{display:'block',width:'100%',minHeight:44,boxSizing:'border-box'}}/></label>
          <button style={button} disabled={disabled||!!report.internalCloseout}>Record shortage</button>
        </form>
      </article>)}
    </>}
  </section>;
}
