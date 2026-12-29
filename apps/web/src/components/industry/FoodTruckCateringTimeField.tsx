'use client';
import {useId,useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {resolveVenueTime,cateringPrepDeadline,type VenueTimeResult} from './food-catering-venue-time';
const field={display:'block',width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box',padding:8,borderRadius:5,border:'1px solid '+semantic.border,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const zones=['America/New_York','America/Chicago','America/Denver','America/Los_Angeles','America/Phoenix','America/Anchorage','Pacific/Honolulu','UTC'];
export default function FoodTruckCateringTimeField({name,label,disabled,initial='',onChange,serviceUtc}:{name:string;label:string;disabled:boolean;initial?:string;onChange?:()=>void;serviceUtc?:string}){
 const list=useId(),[utc,setUtc]=useState(initial),[local,setLocal]=useState(''),[zone,setZone]=useState(''),[result,setResult]=useState<VenueTimeResult|null>(null);
 const [hours,setHours]=useState(''),[minutes,setMinutes]=useState('0');
 const set=(value:string)=>{setUtc(value);onChange?.();};
 function editLocal(key:'local'|'zone',value:string){if(key==='local')setLocal(value);else setZone(value);setResult(null);set('');}
 const deadline=serviceUtc?cateringPrepDeadline(serviceUtc,hours,minutes):null;
 return <div style={{display:'grid',gap:6,minWidth:0}}>
  <label>{label}<input style={field} name={name} type="datetime-local" required disabled={disabled} value={utc} onChange={e=>{set(e.currentTarget.value);setResult(null);}}/></label>
  <details><summary>Convert named venue local time</summary><section aria-label={'Venue time for '+name} style={panel}>
   <p>Enter the venue's actual clock time and named zone, not this device's zone. Repeated or nonexistent daylight-saving times are refused. Review and copy the exact UTC value before saving.</p>
   <label>Venue local date and time<input style={field} type="datetime-local" disabled={disabled} value={local} onChange={e=>editLocal('local',e.currentTarget.value)}/></label>
   <label>Named venue time zone<input style={field} disabled={disabled} list={list} value={zone} maxLength={64} placeholder="America/New_York" onChange={e=>editLocal('zone',e.currentTarget.value)}/></label><datalist id={list}>{zones.map(z=><option key={z} value={z}/>)}</datalist>
   <button type="button" style={button} disabled={disabled||!local||!zone.trim()} onClick={()=>setResult(resolveVenueTime(local,zone.trim()))}>Review exact venue time</button>
   {result?.state==='unique'?<><p role="status">{local.replace('T',' ')} {result.zone} = {result.utc.replace('T',' ')} UTC</p><button type="button" style={button} disabled={disabled} onClick={()=>set(result.utc)}>Use reviewed UTC time</button></>:result&&<p role="alert">{result.state==='gap'?'This venue clock time does not exist. Choose a real local time.':result.state==='ambiguous'?'This venue clock time occurs twice. Choose an unambiguous local time or directly enter the independently confirmed UTC instant.':'Enter a valid named time zone and date/time.'}</p>}
  </section></details>
  {serviceUtc&&<details><summary>Plan prep lead time before service</summary><section aria-label="Prep lead time planner" style={panel}>
   <p>Exact recorded service: {serviceUtc.slice(0,16).replace('T',' ')} UTC. Enter the actual elapsed prep lead you want, not an assumed local clock offset.</p>
   <label>Prep hours before service<input style={field} inputMode="numeric" maxLength={3} value={hours} disabled={disabled} onChange={e=>{setHours(e.currentTarget.value);set('');setResult(null);}}/></label>
   <label>Additional prep minutes<input style={field} inputMode="numeric" maxLength={2} value={minutes} disabled={disabled} onChange={e=>{setMinutes(e.currentTarget.value);set('');setResult(null);}}/></label>
   {deadline&&<strong>Planned prep deadline {deadline.replace('T',' ')} UTC</strong>}
   <button type="button" style={button} disabled={disabled||!deadline} onClick={()=>{if(deadline){set(deadline);setResult(null);}}}>Use planned prep deadline</button>
  </section></details>}
 </div>;
}
