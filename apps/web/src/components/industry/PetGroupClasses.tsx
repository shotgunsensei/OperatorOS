'use client';

import {useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

type Store=ReturnType<typeof useIndustryRecords>;
type Row=Store['records'][number];
const css={
  panel:{...cardStyle,padding:'clamp(12px, 3vw, 20px)',display:'grid',gap:12},
  field:{display:'grid',gap:4,fontSize:13,fontWeight:650},
  fields:{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 145px), 1fr))',gap:8},
  row:{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'},
  input:{boxSizing:'border-box',width:'100%',minHeight:38,padding:'7px 9px',color:semantic.text,background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:7},
  help:{color:semantic.textMuted,margin:0,overflowWrap:'anywhere'},
} satisfies Record<string,CSSProperties>;
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const attendance: Record<string,string>={reserved:'Reserved',attended:'Attended',no_show:'No-show',cancelled:'Cancelled'};

export function PetGroupClasses({store,pets,canWrite,ready}:{store:Store;pets:Row[];canWrite:boolean;ready:boolean}) {
  const [adding,setAdding]=useState(false);
  const [selected,setSelected]=useState('');
  const sessions=store.records.filter(row=>row.kind==='group_class')
    .sort((a,b)=>(String(a.data.date)+String(a.data.startTime)).localeCompare(String(b.data.date)+String(b.data.startTime)));
  const seats=store.records.filter(row=>row.kind==='class_enrollment');
  async function publish(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget),classLabel=text(f,'label');
    try {
      const session=await store.create({kind:'group_class',title:classLabel,status:'open',data:{
        classLabel,date:text(f,'date'),startTime:text(f,'start'),duration:Number(text(f,'duration')),capacity:Number(text(f,'capacity')),
      }});
      setAdding(false);setSelected(session.id);
    } catch { /* Keep an unconfirmed draft. */ }
  }
  async function enroll(event:FormEvent<HTMLFormElement>,session:Row){
    event.preventDefault();
    const petId=text(new FormData(event.currentTarget),'pet');
    if(!pets.some(pet=>pet.id===petId))return;
    await store.create({kind:'class_enrollment',title:'Class reservation',status:'reserved',data:{classId:session.id,petId}}).catch(()=>{});
  }
  const change=(row:Row,status:string)=>void store.update(row,{status}).catch(()=>{});
  return <section aria-label="Group class desk" style={css.panel}>
    <div style={css.row}><h2 style={{margin:0,flex:1}}>Group classes</h2>
      {store.canManage&&canWrite&&<button type="button" style={buttonStyles.secondary} disabled={!ready}
        aria-expanded={adding} onClick={()=>setAdding(!adding)}>Schedule class</button>}
    </div>
    <p style={css.help}>Reserve seats and mark attendance for one scheduled session. Times are local; group sessions don’t reserve a room or debit visit packages.</p>
    {store.canManage&&canWrite&&adding&&<form aria-label="Schedule group class" onSubmit={event=>void publish(event)} style={css.panel}>
      <div style={css.fields}>
        <label style={css.field}>Class name<input style={css.input} name="label" required minLength={2} maxLength={100}/></label>
        <label style={css.field}>Class date<input style={css.input} name="date" type="date" required/></label>
        <label style={css.field}>Local class time<input style={css.input} name="start" type="time" required/></label>
        <label style={css.field}>Class minutes<input style={css.input} name="duration" type="number" required defaultValue={45} min={5} max={480}/></label>
        <label style={css.field}>Seat limit<input style={css.input} name="capacity" type="number" required defaultValue={6} min={1} max={20}/></label>
      </div>
      <div><button style={buttonStyles.primary} disabled={!ready}>Open class roster</button></div>
    </form>}
    {!sessions.length&&<p style={css.help}>No group classes scheduled.</p>}
    {sessions.map(session=>{
      const roster=seats.filter(row=>row.data.classId===session.id);
      const used=roster.filter(row=>row.status!=='cancelled').length;
      const options=pets.filter(pet=>!roster.some(row=>row.data.petId===pet.id&&row.status!=='cancelled'));
      const available=Math.max(0,Number(session.data.capacity)-used);
      const name=String(session.data.classLabel);
      return <article key={session.id} style={css.panel} aria-label={name}>
        <div style={css.row}><strong>{name}</strong><span>{session.status==='open'?'Open':session.status==='completed'?'Completed':'Cancelled'}</span></div>
        <p style={css.help}>{session.data.date} at {session.data.startTime} · {session.data.duration} min · {available} seat(s) available</p>
        <div><button type="button" style={buttonStyles.secondary} aria-expanded={selected===session.id}
          onClick={()=>setSelected(selected===session.id?'':session.id)}>{selected===session.id?'Hide class roster':'Show class roster'}</button></div>
        {selected===session.id&&<>
          {session.status==='open'&&canWrite&&options.length>0&&available>0&&<form key={roster.length} aria-label="Reserve class seat" style={css.fields} onSubmit={event=>void enroll(event,session)}>
            <label style={css.field}>Pet for class<select name="pet" required defaultValue="" style={css.input}>
              <option value="" disabled>Choose a pet</option>{options.map(pet=><option value={pet.id} key={pet.id}>{pet.title}</option>)}
            </select></label>
            <div><button style={buttonStyles.primary} disabled={!ready}>Reserve seat</button></div>
          </form>}
          {!roster.length&&<p style={css.help}>No reservations recorded.</p>}
          {roster.map(row=><div style={css.row} key={row.id}>
            <span>{pets.find(pet=>pet.id===row.data.petId)?.title??'Pet unavailable'} · {attendance[row.status]}</span>
            {canWrite&&session.status==='open'&&row.status==='reserved'&&<>
              <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>change(row,'attended')}>Mark attended</button>
              <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{if(window.confirm('Record a no-show for this seat?'))change(row,'no_show');}}>Mark no-show</button>
              <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{if(window.confirm('Release this reservation?'))change(row,'cancelled');}}>Release seat</button>
            </>}
          </div>)}
          {store.canManage&&canWrite&&session.status==='open'&&<div style={css.row}>
            <button type="button" disabled={!ready||roster.some(row=>row.status==='reserved')} style={buttonStyles.secondary} onClick={()=>change(session,'completed')}>Complete class</button>
            <button type="button" disabled={!ready||used!==0} style={buttonStyles.secondary}
              onClick={()=>{if(window.confirm('Cancel this class?'))change(session,'cancelled');}}>Cancel class</button>
          </div>}
        </>}
      </article>;
    })}
  </section>;
}
