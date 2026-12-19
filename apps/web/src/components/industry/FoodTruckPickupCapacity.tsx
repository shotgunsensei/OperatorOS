'use client';

import {useRef,useState,type FormEvent,type CSSProperties} from 'react';
import {foodRegisterApi as api,type FoodPickupCapacity,type FoodPickupCapacityReview,type FoodPickupCapacitySlot,type FoodRegisterStation} from '@/lib/auth';
import FoodTruckPickupAllocations from './FoodTruckPickupAllocations';
import FoodTruckStopStockDesk from './FoodTruckStopStockDesk';
import FoodTruckPickupMenu from './FoodTruckPickupMenu';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,padding:'clamp(10px,3vw,18px)',overflowWrap:'anywhere'} satisfies CSSProperties;
const field={display:'block',width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box',padding:8,borderRadius:5,
  border:'1px solid '+semantic.border,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const text=(f:FormData,key:string)=>String(f.get(key)??'').trim();
const clockMinutes=(value:string)=>/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)
  ?Number(value.slice(0,2))*60+Number(value.slice(3)):null;
const localClock=(minutes:number)=>String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
const validLimit=(raw:string)=>/^\d{1,3}$/.test(raw)&&Number(raw)>=1&&Number(raw)<=200;
const statusCopy={
  closed:'This stop is closed or cancelled. No pickup capacity preview is available.',
  unplanned:'No reviewed plan for this stop and station.',
  stale:'The stop changed. Window availability is withheld until a manager reviews the new stop details.',
  paused:'Paused. No pickup windows are currently offered by this plan preview.',
  reviewed:'Reviewed planning limits. These are not bookings or remaining capacity.',
} as const;
type Work=()=>Promise<void>;
type WindowDraft={id:number;slot:FoodPickupCapacitySlot|null};
type Pending={retry:Work;check?:Work};
function timeZone(value:string){
  try{return new Intl.DateTimeFormat('en-US',{timeZone:value}).resolvedOptions().timeZone;}
  catch{return null;}
}
function exactSavedPlan(result:FoodPickupCapacity|null,cmd:FoodPickupCapacityReview){
  const plan=result?.plan,revision=cmd.baseRevision+1;
  const zone=timeZone(cmd.timezone);
  const slots=[...cmd.slots].sort((a,b)=>a.start.localeCompare(b.start));
  return Boolean(result&&plan&&result.revision===revision&&plan.revision===revision&&
    result.stop?.version===cmd.stopVersion&&result.stop.date===cmd.date&&plan.stopVersion===cmd.stopVersion&&plan.date===cmd.date&&
    result.status===(cmd.paused?'paused':'reviewed')&&plan.paused===cmd.paused&&zone&&typeof plan.timezone==='string'&&timeZone(plan.timezone)===zone&&
    Number.isFinite(Date.parse(plan.reviewedAt))&&Array.isArray(plan.slots)&&plan.slots.length===slots.length&&
    slots.every((slot,i)=>slot.start===plan.slots[i]?.start&&slot.end===plan.slots[i]?.end&&slot.limit===plan.slots[i]?.limit));
}

export default function FoodTruckPickupCapacity({tenant,stop,canManage}:{tenant:string;stop:string;canManage:boolean}){
  const [stations,setStations]=useState<FoodRegisterStation[]|null>(null);
  const [next,setNext]=useState<string|null>(null);
  const [station,setStation]=useState('');
  const [report,setReport]=useState<FoodPickupCapacity|null>(null);
  const [windows,setWindows]=useState<WindowDraft[]>([{id:0,slot:null}]);
  const [epoch,setEpoch]=useState(0);
  const [pending,setPending]=useState<Pending|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [repeatError,setRepeatError]=useState('');
  const running=useRef(false);
  const nextWindowId=useRef(1);
  const focusWindow=useRef<number|null>(null);
  const disabled=busy||!!pending;
  const run=async(work:Work)=>{
    if(running.current)return;
    running.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not confirm this pickup plan.');}
    finally{running.current=false;setBusy(false);}
  };
  const loadStations=(after?:string)=>void run(async()=>{
    const result=await api.stations(tenant,after);
    setStations(previous=>after?[...(previous??[]),...result.stations]:result.stations);setNext(result.nextCursor);
  });
  function showReport(next:FoodPickupCapacity){
    const slots=next.plan?.slots.length?next.plan.slots:[null];
    setWindows(slots.map(slot=>({id:nextWindowId.current++,slot})));setReport(next);setEpoch(value=>value+1);
  }
  async function refresh(stationId:string){
    setReport(null);setRepeatError('');
    showReport(await api.pickupCapacity(tenant,stop,stationId));
  }
  function repeatWindow(form:HTMLFormElement|null){
    if(!form||!report||disabled||windows.length>=16)return;
    setRepeatError('');
    const fields=new FormData(form),last=windows.length-1;
    const start=clockMinutes(text(fields,'start'+last)),end=clockMinutes(text(fields,'end'+last));
    const limit=text(fields,'limit'+last),stopStart=clockMinutes(report.stop.startTime);
    if(start===null||end===null||start>=end||stopStart===null||start<stopStart||!validLimit(limit)){
      setRepeatError('Enter a valid last pickup window and limit before repeating it.');return;
    }
    const nextEnd=end+(end-start);
    if(nextEnd>=24*60){setRepeatError('The repeated pickup window must end on the same day.');return;}
    for(let index=0;index<last;index++){
      const earlierStart=clockMinutes(text(fields,'start'+index)),earlierEnd=clockMinutes(text(fields,'end'+index));
      if(earlierStart!==null&&earlierEnd!==null&&earlierStart<nextEnd&&earlierEnd>end){
        setRepeatError('The repeated pickup window would overlap another window.');return;
      }
    }
    addWindow({start:localClock(end),end:localClock(nextEnd),limit:Number(limit)});
  }
  function addWindow(slot:FoodPickupCapacitySlot|null){
    const row={id:nextWindowId.current++,slot};
    setWindows(previous=>[...previous,row]);
  }
  function removeWindow(index:number){
    if(disabled||windows.length<=1)return;
    focusWindow.current=(windows[index+1]??windows[index-1])?.id??null;
    setRepeatError('');setError('');
    setWindows(previous=>previous.filter((_,i)=>i!==index));
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!report||!station||disabled)return;
    setRepeatError('');
    try{
      const form=event.currentTarget,f=new FormData(form),selected=station;
      const invalidWindow=(fieldName:string,message:string):never=>{
        (form.elements.namedItem(fieldName) as HTMLInputElement|null)?.focus();
        throw new Error(message);
      };
      const stopStart=clockMinutes(report.stop.startTime);
      if(stopStart===null)throw new Error('Refresh the stop before reviewing its pickup windows.');
      const draft=windows.map((_,index)=>{
        const start=text(f,'start'+index),end=text(f,'end'+index),raw=text(f,'limit'+index);
        const from=clockMinutes(start),to=clockMinutes(end);
        if(from===null||to===null||from>=to)
          return invalidWindow('start'+index,'Pickup window '+(index+1)+' must end after it starts on the same day.');
        if(from<stopStart)
          return invalidWindow('start'+index,'Pickup window '+(index+1)+' starts before the stop opens.');
        if(!validLimit(raw))
          return invalidWindow('limit'+index,'Pickup window '+(index+1)+' needs a whole limit between 1 and 200.');
        return {index,from,to,slot:{start,end,limit:Number(raw)}};
      });
      const ordered=[...draft].sort((a,b)=>a.from-b.from);
      for(let index=1;index<ordered.length;index++){
        const before=ordered[index-1],after=ordered[index];
        if(before.to>after.from)
          invalidWindow('start'+after.index,'Pickup windows '+(before.index+1)+' and '+(after.index+1)+' overlap. Adjust their times before saving.');
      }
      const slots=draft.map(row=>row.slot);
      if(f.get('reviewed')!=='on')throw new Error('Confirm this is a reviewed internal plan.');
      const cmd:FoodPickupCapacityReview={stopVersion:report.stop.version,date:report.stop.date,baseRevision:report.revision,
        timezone:text(f,'timezone'),paused:f.get('paused')==='on',reviewed:true,slots};
      const commandId=crypto.randomUUID();
      const check=async()=>{
        const next=await api.pickupCapacity(tenant,stop,selected);
        if(!exactSavedPlan(next,cmd))throw new Error('Current pickup plan did not match the reviewed windows. Your draft is still here.');
        setPending(null);showReport(next);
      };
      const work=async()=>{
        try{
          const result=await api.reviewPickupCapacity(tenant,stop,selected,commandId,cmd);
          if(result?.revision!==cmd.baseRevision+1)throw new Error('Saved pickup revision did not match. Retry the original review.');
        }
        catch(e){
          const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
          if(code&&!code.endsWith('_RETRY')){
            setPending(null);
            if(code==='PICKUP_PLAN_CHANGED'||code==='PICKUP_PLAN_SCOPE_CHANGED')await refresh(selected);
          }
          throw e;
        }
        setPending({retry:work,check});
        await check();
      };
      void run(async()=>{setPending({retry:work});await work();});
    }catch(e){setError(e instanceof Error?e.message:'Check the pickup windows.');}
  }
  return <details>
    <summary>Private pickup slot plan</summary>
    <section aria-label="Private pickup slot plan" style={panel}>
      <p>Internal planning only. This does not open customer ordering, reserve a slot, change a menu, or dispatch a ticket.</p>
      {error&&<p role="alert">{error}</p>}
      {pending&&<p role="status">{pending.check?'Revision returned. Verify the current plan before reviewing a different one.':
        'Review unconfirmed. Retry the same review before saving a different plan.'}</p>}
      {pending&&(pending.check?<button type="button" style={button} disabled={busy} onClick={()=>void run(pending.check!)}>
        Check saved pickup plan without resubmitting</button>:<button type="button" style={button} disabled={busy}
          onClick={()=>void run(pending.retry)}>Retry original pickup plan review</button>)}
      {!stations&&<button type="button" disabled={disabled} style={button} onClick={()=>loadStations()}>Load pickup stations</button>}
      {stations?.length===0&&<p>No assigned stations are available.</p>}
      {stations&&stations.length>0&&<label>Pickup planning station
        <select style={field} value={station} disabled={disabled} onChange={e=>{setStation(e.target.value);setReport(null);setError('');}}>
          <option value="">Choose station</option>{stations.map(st=> <option key={st.id} value={st.id}>{st.label}</option>)}
        </select>
      </label>}
      {next&&<button type="button" style={button} disabled={disabled} onClick={()=>loadStations(next)}>More pickup stations</button>}
      {station&&<button type="button" style={button} disabled={disabled} onClick={()=>void run(()=>refresh(station))}>{report?'Refresh pickup plan':'View pickup plan'}</button>}
      {report&&<>
        <p>{report.stop.date} · Stop starts {report.stop.startTime} local</p>
        <p role="status">{statusCopy[report.status]}</p>
        {report.plan&&<>
          <p>Revision {report.plan.revision} · {report.plan.timezone}</p>
          {report.status==='reviewed'&&<ul>{report.plan.slots.map(slot=><li key={slot.start}>
            {slot.start}–{slot.end} · Planned limit {slot.limit}
          </li>)}</ul>}
        </>}
        {report.stockPlanningAvailable===true&&<FoodTruckStopStockDesk key={station+':stock:'+report.revision}
          tenant={tenant} stop={stop} station={station} revision={report.revision} canManage={canManage}/>}
        <FoodTruckPickupAllocations key={station+':alloc:'+report.revision} tenant={tenant} stop={stop} station={station}/>
        {report.status==='reviewed'&&<FoodTruckPickupMenu key={station+':'+report.revision}
          tenant={tenant} stop={stop} station={station} revision={report.revision} canManage={canManage}/>}
        {canManage&&report.status!=='closed'&&<form aria-label="Review pickup slot plan" key={epoch} style={panel} onSubmit={submit}>
          <label>Station time zone<input style={field} name="timezone" required maxLength={64} placeholder="America/New_York"
            defaultValue={report.plan?.timezone??''} disabled={disabled}/></label>
          {windows.map(({id,slot},i)=><fieldset key={id} style={{...panel,margin:0}}>
            <legend>Pickup window {i+1}</legend>
            <label>From (local)<input style={field} name={'start'+i} type="time" required defaultValue={slot?.start} disabled={disabled}
              ref={node=>{if(node&&focusWindow.current===id){focusWindow.current=null;node.focus();}}}/></label>
            <label>To (local)<input style={field} name={'end'+i} type="time" required defaultValue={slot?.end} disabled={disabled}/></label>
            <label>Planned pickup limit<input style={field} name={'limit'+i} inputMode="numeric" maxLength={3} required defaultValue={slot?.limit} disabled={disabled}/></label>
            {windows.length>1&&<button type="button" style={button} disabled={disabled}
              onClick={()=>removeWindow(i)}>Remove pickup window {i+1}</button>}
          </fieldset>)}
          <button type="button" style={button} disabled={disabled||windows.length>=16}
            onClick={event=>repeatWindow(event.currentTarget.form)}>Repeat last window duration and limit</button>
          {repeatError&&<p role="alert">{repeatError}</p>}
          <button type="button" style={button} disabled={disabled||windows.length>=16}
            onClick={()=>{setRepeatError('');addWindow(null);}}>Add pickup window</button>
          <label><input name="paused" type="checkbox" defaultChecked={report.plan?.paused??false} disabled={disabled}/> Pause preview for this stop and station</label>
          <label><input name="reviewed" type="checkbox" required disabled={disabled}/> I reviewed this stop date, time zone, and planned limits.</label>
          <button style={button} disabled={disabled}>Save reviewed pickup plan</button>
        </form>}
      </>}
    </section>
  </details>;
}
