'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';

type Timing={date:string;start:string;duration:number};
function minute(start:string){const m=/^(\d{2}):(\d{2})$/.exec(start);if(!m||Number(m[1])>23||Number(m[2])>59)return -1;return Number(m[1])*60+Number(m[2]);}
function timeText(n:number){return String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');}
export function PetQuickReschedule({tenantId,original,ready}:{tenantId:string;original:Timing;ready:boolean}){
 const anchor=useRef<HTMLDivElement|null>(null),[draft,setDraft]=useState<Timing>(original);
 function read(form:HTMLFormElement){const f=new FormData(form);return {date:String(f.get('date')??''),start:String(f.get('start')??''),duration:Number(f.get('duration'))};}
 useEffect(()=>{const form=anchor.current?.closest('form');if(!form)return;const update=()=>setDraft(read(form));const changed=(event:Event)=>{if(event.target instanceof HTMLInputElement&&['date','start','duration'].includes(event.target.name))update();};update();form.addEventListener('input',changed);form.addEventListener('change',changed);return()=>{form.removeEventListener('input',changed);form.removeEventListener('change',changed);};},[]);
 const canShift=(value:Timing,offset:number)=>{const n=minute(value.start);return /^\d{4}-\d{2}-\d{2}$/.test(value.date)&&n>=0&&Number.isInteger(value.duration)&&value.duration>=5&&value.duration<=480&&n+offset>=0&&n+offset<1440&&n+offset+value.duration<=1440;};
 function shift(offset:number){
  const form=anchor.current?.closest('form');if(!form||!ready||getActiveTenantId()!==tenantId)return;
  const terms=read(form),field=form.elements.namedItem('start');if(!(field instanceof HTMLInputElement)||!canShift(terms,offset))return;
  field.value=timeText(minute(terms.start)+offset);
  // Native form listeners (including live room-check invalidation) see every
  // intentional quick selection exactly like a manually changed time.
  field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));
 }
 const changed=original.date!==draft.date||original.start!==draft.start||original.duration!==draft.duration;
 return <div ref={anchor} style={{display:'grid',gap:8,minWidth:0}} role="group" aria-label="Quick same-day reschedule">
  <strong>Quick time adjustment</strong><small>Shift the selected local start time; date, duration and assigned staff/room choices stay as entered. No booking changes until Save new time.</small>
  <div style={{display:'flex',flexWrap:'wrap',gap:6}}>{[-30,-15,15,30].map(offset=><button type="button" key={offset} style={{...buttonStyles.secondary,minHeight:44,flex:'1 1 110px'}} disabled={!ready||!canShift(draft,offset)} onClick={()=>shift(offset)}>{Math.abs(offset)} min {offset<0?'earlier':'later'}</button>)}</div>
  {changed&&<div aria-label="Proposed appointment time" style={{overflowWrap:'anywhere'}}><p>Originally {original.date} at {original.start} ({original.duration} min)</p><strong>Proposed: {draft.date||'Choose date'} at {draft.start||'Choose time'} ({draft.duration||'Choose duration'} min)</strong><p>Availability remains subject to the native scheduling checks. This is an unsaved draft.</p></div>}
 </div>;
}
