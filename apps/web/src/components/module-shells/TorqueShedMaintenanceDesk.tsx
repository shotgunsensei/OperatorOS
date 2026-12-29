'use client';
import {useState,useRef,type CSSProperties,type FormEvent} from 'react';
import {CalendarClock,Gauge,Wrench,CheckCircle2} from 'lucide-react';
import {getActiveTenantId,moduleShellApi} from '@/lib/auth';
export type ServiceRow={id:string;title:string;status?:string;version?:number;occurredAt?:string;mileage?:number|null};
export type ReminderRow={id:string;title:string;status?:string;version?:number;dueAt?:string|null;dueMileage?:number|null;intervalDays?:number|null;intervalMiles?:number|null};
export type CompletionInput={expectedVersion:number;serviceId:string;serviceVersion:number;scheduleNext:boolean;reviewed:true};
export type CompletionReceipt={commandId:string;vehicleId:string;reminderId:string;actorId:string;input:CompletionInput;completedVersion:number;nextReminderId:string|null;nextDueAt:string|null;nextDueMileage:number|null;recordedAt:string};
const field={minHeight:44,width:'100%',boxSizing:'border-box',color:'#fff',background:'#111417',border:'1px solid #78716c',borderRadius:6,padding:9} satisfies CSSProperties;
const action={minHeight:44,border:'1px solid #fbbf24',borderRadius:7,padding:'8px 12px',background:'#191714',color:'#fbbf24',fontWeight:800,cursor:'pointer',whiteSpace:'normal'} satisfies CSSProperties;
const panel={display:'grid',minWidth:0,gap:10,background:'#17191c',border:'1px solid #5e5141',borderRadius:9,padding:14,overflowWrap:'anywhere'} satisfies CSSProperties;
const integer=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
const actual=(s:ServiceRow)=>s.status==='completed'&&integer(s.version)&&s.version>0&&typeof s.occurredAt==='string'&&Number.isFinite(Date.parse(s.occurredAt))&&Date.parse(s.occurredAt)<=Date.now();
const active=(r:ReminderRow)=>['open','snoozed'].includes(r.status??'')&&integer(r.version)&&r.version>0;
const when=(v:string)=>new Date(v).toLocaleDateString();
const addDays=(value:string,days:number)=>{const d=new Date(value);d.setDate(d.getDate()+days);return d.toISOString();};
export default function TorqueShedMaintenanceDesk({vehicle,tenant,actor,mileage,reminders,services,canWrite,onSaved}:{vehicle:string;tenant:string;actor:string;mileage:number|null;reminders:ReminderRow[];services:ServiceRow[];canWrite:boolean;onSaved:()=>void}){
 const [selected,setSelected]=useState(''),[serviceId,setServiceId]=useState(''),[roll,setRoll]=useState(false),[reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const [pending,setPending]=useState<{reminderId:string;commandId:string;input:CompletionInput}|null>(null),lock=useRef(false);
 const available=reminders.filter(active),completed=reminders.filter(r=>r.status==='completed'),records=services.filter(actual),reminder=available.find(r=>r.id===selected),service=records.find(r=>r.id===serviceId);
 const nextDate=roll&&service?.occurredAt&&reminder?.intervalDays?addDays(service.occurredAt,reminder.intervalDays):null;
 const nextMiles=roll&&integer(service?.mileage)&&reminder?.intervalMiles?Number(service?.mileage)+reminder.intervalMiles:null;
 const invalidRoll=roll&&(!reminder?.intervalDays&&!reminder?.intervalMiles||!!reminder?.intervalMiles&&nextMiles===null||nextMiles!==null&&nextMiles>10000000);
 async function save(m:NonNullable<typeof pending>){if(lock.current||!canWrite||getActiveTenantId()!==tenant||!navigator.onLine)return;lock.current=true;setPending(m);setBusy(true);setNotice('');
  try{const r=await moduleShellApi.torqueshed.completeReminder(tenant,vehicle,m.reminderId,m.commandId,m.input);if(getActiveTenantId()!==tenant)return;
   if(r.commandId!==m.commandId||r.vehicleId!==vehicle||r.reminderId!==m.reminderId||r.actorId!==actor||r.completedVersion!==m.input.expectedVersion+1||JSON.stringify(r.input)!==JSON.stringify(m.input)||m.input.scheduleNext!==!!r.nextReminderId)throw Error();
   setPending(null);setSelected('');setServiceId('');setReviewed(false);setNotice('Maintenance reminder completed from the original service record'+(r.nextReminderId?'. Next interval scheduled.':'.'));onSaved();
  }catch(e){if(getActiveTenantId()!==tenant)return;const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
   if(['TORQUESHED_REMINDER_CHANGED','TORQUESHED_REMINDER_INVALID','TORQUESHED_NOT_FOUND'].includes(code)){setPending(null);setReviewed(false);setNotice('The exact maintenance records changed. Refresh the vehicle before another decision.');}
   else setNotice('Completion unconfirmed. Retry the original reference, not another service entry.');}
  finally{lock.current=false;setBusy(false);}}
 function submit(e:FormEvent){e.preventDefault();if(!reminder||!service||!reviewed||pending||busy||invalidRoll)return;
  void save({reminderId:reminder.id,commandId:crypto.randomUUID(),input:{expectedVersion:reminder.version!,serviceId:service.id,serviceVersion:service.version!,scheduleNext:roll,reviewed:true}});}
 return <section aria-label="Maintenance interval workbench" style={panel}>
  <header style={{borderBottom:'3px solid #fbbf24',padding:'clamp(12px,3vw,20px)',background:'linear-gradient(90deg,#080a0cf5,#080a0cbb),url(/app-brand/torqueshed-garage-detail-hero.webp) center/cover #080a0c'}}><small style={{color:'#fbbf24',fontWeight:900,letterSpacing:'.12em'}}>TORQUESHED / SERVICE BAY</small><h3 style={{margin:'6px 0',fontSize:25,fontStyle:'italic'}}>Stay ahead of the next service</h3><p>Use your actual odometer, recorded due criteria and completed workshop history. No guessed service or manufacturer interval.</p></header>
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,135px),1fr))',gap:8}}>{available.map(r=>{const dateDue=r.dueAt?Date.parse(r.dueAt)<=Date.now():false,mileDue=integer(mileage)&&integer(r.dueMileage)&&mileage>=r.dueMileage,due=dateDue||mileDue;
   return <article key={r.id} style={{...panel,borderTop:'3px solid '+(due?'#fb923c':'#fbbf24')}}><strong>{r.title}</strong><span style={{color:due?'#fdba74':'#d6d3d1'}}>{due?'Due criterion reached':'Review upcoming criteria'}</span>{r.dueAt&&<span><CalendarClock size={16}/> {when(r.dueAt)}</span>}{integer(r.dueMileage)&&<span><Gauge size={16}/> {r.dueMileage.toLocaleString()} mi {integer(mileage)?' / '+Math.max(0,r.dueMileage-mileage).toLocaleString()+' mi remaining':''}</span>}
    {canWrite&&<button type="button" style={action} disabled={busy||!!pending} onClick={()=>{setSelected(r.id);setServiceId('');setRoll(Boolean(r.intervalDays||r.intervalMiles));setReviewed(false);setNotice('');}}>Review completed work for {r.title}</button>}
   </article>;})}</div>
  {!available.length&&<p>No active reminders in the returned native vehicle records.</p>}{completed.length>0&&<small><CheckCircle2 size={14}/> {completed.length} completed reminder records retained.</small>}
  {notice&&<p role="status">{notice}</p>}{pending?<button type="button" style={action} disabled={busy} onClick={()=>void save(pending)}>Retry original reminder completion</button>:reminder&&<form aria-label="Review maintenance completion" onSubmit={submit} style={panel}>
   <strong><Wrench size={18}/> {reminder.title}</strong><label>Completed service record<select style={field} required value={serviceId} onChange={e=>{setServiceId(e.target.value);setReviewed(false);}}><option value="">Choose actual completed work</option>{records.map(s=><option key={s.id} value={s.id}>{s.title} - {when(s.occurredAt!)}{integer(s.mileage)?' - '+s.mileage.toLocaleString()+' mi':''}</option>)}</select></label>
   {!records.length&&<p>Record actual completed maintenance or repairs in service history first.</p>}{(reminder.intervalDays||reminder.intervalMiles)?<label><input type="checkbox" checked={roll} onChange={e=>{setRoll(e.target.checked);setReviewed(false);}}/> Create next reminder from the saved interval and this service result.</label>:null}
   {roll&&service&&<p>{invalidRoll?'The recorded service lacks a valid required mileage or interval.':`Next due: ${nextDate?when(nextDate):'No date interval'} / ${nextMiles!==null?nextMiles.toLocaleString()+' mi':'No mileage interval'}`}</p>}
   <label><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/> I reviewed the completed service and confirm it fulfills this reminder.</label>
   <button style={action} disabled={busy||!service||!reviewed||invalidRoll}>Complete reviewed reminder</button><button type="button" style={action} onClick={()=>setSelected('')}>Cancel review</button>
  </form>}
 </section>;
}
