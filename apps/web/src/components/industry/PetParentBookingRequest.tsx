'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

type State='pending'|'reviewed';
type Release={appointment:{pet:string;date:string;localTime:string};request:{state:State;preferredDate:string;window:string}|null};
const route='/api/pet-parent-pilot/booking-request';
const windows={morning:'Morning',afternoon:'Afternoon',evening:'Evening',any:'Any time'} as const;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
function isRelease(input:unknown):input is Release {
  if(!input||typeof input!=='object'||Object.keys(input).length!==2||!('appointment' in input)||!('request' in input))return false;
  const booking=input.appointment as Release['appointment'], request=input.request as Release['request'];
  return !!booking&&typeof booking==='object'&&Object.keys(booking).length===3&&typeof booking.pet==='string'&&booking.pet.length<=160&&
    typeof booking.date==='string'&&datePattern.test(booking.date)&&typeof booking.localTime==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(booking.localTime)&&
    (request===null||!!request&&typeof request==='object'&&Object.keys(request).length===3&&
      (request.state==='pending'||request.state==='reviewed')&&typeof request.preferredDate==='string'&&
      datePattern.test(request.preferredDate)&&typeof request.window==='string'&&Object.hasOwn(windows,request.window));
}
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere'},
  row:{display:'flex',gap:8,flexWrap:'wrap',alignItems:'end'},
  field:{display:'grid',gap:4,fontSize:14},
  input:{minHeight:40,border:'1px solid '+semantic.border,borderRadius:7,color:semantic.text,background:semantic.bg,padding:'5px 8px'},
} satisfies Record<string,CSSProperties>;

// Synthetic pilot only, intentionally not present in app routes or navigation.
export function PetParentBookingRequest(){
  const [release,setRelease]=useState<Release|null>(null),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
  const operation=useRef<AbortController|null>(null);
  useEffect(()=>()=>operation.current?.abort(),[]);
  async function run(input?:{preferredDate:string;window:string}){
    if(busy)return;
    operation.current?.abort();
    const current=new AbortController();operation.current=current;
    setRelease(null);setStatus('');setBusy(true);
    const options={credentials:'same-origin',cache:'no-store',signal:current.signal} satisfies RequestInit;
    try{
      if(input){
        const sent=await fetch(route,{...options,method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...input,consent:'request_alternate_time_v1'})});
        if(!sent.ok){
          if(sent.status===400){setStatus('Choose a preferred date within two weeks of this appointment and try again.');}
          else setStatus('The request could not be confirmed. Check access before retrying.');
          return;
        }
      }
      const res=await fetch(route,options);
      if(!res.ok)throw new Error();
      const result:unknown=await res.json();
      if(!isRelease(result))throw new Error();
      if(!current.signal.aborted)setRelease(result);
    }catch{
      if(!current.signal.aborted)setStatus('No appointment request access is currently available.');
    }finally{if(!current.signal.aborted)setBusy(false);}
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    if(!form.get('confirm'))return;
    void run({preferredDate:String(form.get('date')??''),window:String(form.get('window')??'')});
  }
  return <section aria-label="Private alternate time request" style={css.panel}>
    <h2 style={{margin:0}}>Ask for another time</h2>
    <p>This sends an in-app request to the business for review. It does not change your appointment, show availability, or send email or texts.</p>
    <div><button type="button" disabled={busy} style={buttonStyles.secondary} onClick={()=>void run()}>Check released appointment</button></div>
    {status&&<p role="status">{status}</p>}
    {release&&<article style={css.panel} aria-label="Released booked appointment">
      <strong>{release.appointment.pet} · {release.appointment.date} at {release.appointment.localTime} local time</strong>
      {release.request?<p role="status">{release.request.state==='pending'?'Request recorded for review':'Request reviewed'}:
        {' '+release.request.preferredDate+' · '+windows[release.request.window as keyof typeof windows]}. Original booking unchanged.</p>:
        <form aria-label="Request an alternate time" onSubmit={submit} style={css.panel}>
          <div style={css.row}>
            <label style={css.field}>Preferred date<input name="date" type="date" required defaultValue={release.appointment.date} style={css.input}/></label>
            <label style={css.field}>Preferred time window<select name="window" defaultValue="any" style={css.input}>
              {Object.entries(windows).map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select></label>
          </div>
          <label><input type="checkbox" name="confirm" required/> I understand this request does not change the booking.</label>
          <div><button disabled={busy} style={buttonStyles.primary}>Record request</button></div>
        </form>}
    </article>}
  </section>;
}
