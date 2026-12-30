'use client';
import {PetClassScheduleCorrection} from './PetClassScheduleCorrection';
import {PetClassArrivalDesk} from './PetClassArrivalDesk';

import {forwardRef,useEffect,useImperativeHandle,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import {PetClassCloseout} from './PetClassCloseout';
import {PetWaitlistRequeue} from './PetWaitlistRequeue';
import {PetOfferRotation} from './PetOfferRotation';
import {PetWaitlistTransfer,PetWaitlistBatchTransfer} from './PetWaitlistTransfer';
import {PetClassTransfer} from './PetClassTransfer';
import {PetClassCohortTransfer} from './PetClassCohortTransfer';
import {PetClassRosterMove} from './PetClassRosterMove';
import {PetClassStaffing} from './PetClassStaffing';
import {PetClassDayReplacement} from './PetClassDayReplacement';
import {PetClassReadinessRelease} from './PetClassReadinessRelease';
import {PetClassReadiness} from './PetClassReadiness';
import {PetOwnerClassDesk,PetAttendanceReleaseDesk} from './PetOwnerClass';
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
const waitlistLabel: Record<string,string>={queued:'Waiting',offered:'Offered',accepted:'Accepted',withdrawn:'Withdrawn',expired:'Expiry recorded',deferred:'Deferred · clearance pending'};
const liveOffer=(row:Row,now:number)=>row.status==='offered'&&Date.parse(String(row.data.offerExpiresAt))>now;
const rosterWords=(value:string)=>value.normalize('NFKC').trim().toLocaleLowerCase();
const attendance: Record<string,string>={reserved:'Reserved',attended:'Attended',no_show:'No-show',cancelled:'Cancelled'};

type ProfileRegistrationSource={tenantId:string;petId:string;petVersion:number;householdId:string;householdVersion:number};
export type PetGroupClassesHandle={openProfileRegistration:(source:ProfileRegistrationSource)=>boolean};
export const PetGroupClasses=forwardRef<PetGroupClassesHandle,{store:Store;pets:Row[];canWrite:boolean;ready:boolean;tenantId?:string}>(({store,pets,canWrite,ready,tenantId},ref)=>{
  const [adding,setAdding]=useState(false);
  const [profileSource,setProfileSource]=useState<ProfileRegistrationSource|null>(null),[profileNotice,setProfileNotice]=useState('');
  const profileFocus=useRef<HTMLDivElement>(null);
  const [selected,setSelected]=useState('');
  const [attendanceScope,setAttendanceScope]=useState('');
  const [reservationSearch,setReservationSearch]=useState('');
  const reservationSearchRef=useRef<HTMLInputElement>(null);
  useEffect(()=>{setAttendanceScope('');setReservationSearch('');},[tenantId,selected]);
  const [elapsedTarget,setElapsedTarget]=useState<{tenantId:string;classId:string;classVersion:number;id:string;version:number;deadline:string}|null>(null);
  const elapsedFocus=useRef<HTMLDivElement>(null);
  const [review,setReview]=useState<{tenantId:string;classId:string;classVersion:number;id:string;version:number}|null>(null);
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const timer=window.setInterval(()=>setNow(Date.now()),15_000);
    return ()=>window.clearInterval(timer);
  },[]);
  const sessions=store.records.filter(row=>row.kind==='group_class')
    .sort((a,b)=>(String(a.data.date)+String(a.data.startTime)).localeCompare(String(b.data.date)+String(b.data.startTime)));
  const seats=store.records.filter(row=>row.kind==='class_enrollment');
  const householdNames=new Map(store.records.filter(row=>row.kind==='household'&&row.tenantId===tenantId)
    .map(row=>[row.id,row.title] as const));
  const petsById=new Map(pets.filter(row=>row.tenantId===tenantId).map(row=>[row.id,row] as const));
  const petsByName=new Map<string,Row[]>();
  for(const pet of petsById.values()){
    const name=rosterWords(pet.title);
    const matches=petsByName.get(name)??[];
    matches.push(pet);
    petsByName.set(name,matches);
  }
  const householdForPet=(pet:Row)=>householdNames.get(String(pet.data.householdId))?.trim()??'';
  function petChoice(pet:Row) {
    const matches=petsByName.get(rosterWords(pet.title))??[];
    if(matches.length===1)return {label:pet.title,disabled:false};
    const label=householdForPet(pet), key=rosterWords(label);
    const disabled=!key||matches.some(other=>other.id!==pet.id&&rosterWords(householdForPet(other))===key);
    return {label:pet.title+' · '+(disabled?'Confirm household first':label),disabled};
  }
  const actionablePet=(petId:string)=>{
    const pet=petsById.get(petId);
    return Boolean(pet&&!petChoice(pet).disabled);
  };
  const petOptions=(rows:Row[])=>rows.map(pet=>{
    const choice=petChoice(pet);
    return <option value={pet.id} key={pet.id} disabled={choice.disabled}>{choice.label}</option>;
  });
  const waitlist=store.records.filter(row=>row.kind==='class_waitlist');
  const sourceCurrent=(source:ProfileRegistrationSource)=>source.tenantId===tenantId&&store.canManage&&store.records.some(r=>r.tenantId===tenantId&&r.kind==='household'&&r.id===source.householdId&&r.version===source.householdVersion&&r.status==='active')&&pets.some(r=>r.tenantId===tenantId&&r.id===source.petId&&r.version===source.petVersion&&r.status==='active'&&r.data.householdId===source.householdId)&&actionablePet(source.petId);
  const profileReady=!!tenantId&&getActiveTenantId()===tenantId&&store.canManage&&canWrite&&ready&&!store.refreshRequired&&!store.working&&!store.error;
  useImperativeHandle(ref,()=>({openProfileRegistration(source){
    if(!profileReady||!sourceCurrent(source))return false;
    if(profileSource||adding){setProfileNotice('Finish or clear the current class draft before selecting a different pet.');requestAnimationFrame(()=>profileFocus.current?.focus());return false;}
    setProfileSource(source);setProfileNotice('');setSelected('');setReview(null);
    requestAnimationFrame(()=>profileFocus.current?.focus());return true;
  }}));
  useEffect(()=>{setProfileSource(null);setProfileNotice('');},[tenantId]);

  // Keep the roster display current at the actual deadline, not only on the coarse class clock.
  const nextOfferDeadline=waitlist.reduce<number|null>((earliest,row)=>{
    const deadline=typeof row.data.offerExpiresAt==='string'?Date.parse(row.data.offerExpiresAt):NaN;
    return row.status==='offered'&&deadline>now&&(earliest===null||deadline<earliest)?deadline:earliest;
  },null);
  useEffect(()=>{
    if(nextOfferDeadline===null||nextOfferDeadline-now>15_000)return;
    const timer=window.setTimeout(()=>setNow(Date.now()),Math.max(0,nextOfferDeadline-Date.now()));
    return ()=>window.clearTimeout(timer);
  },[nextOfferDeadline,now]);
  const petForOffer=(row:Row)=>pets.find(pet=>pet.tenantId===row.tenantId&&pet.id===row.data.petId)?.title;
  const mayLookUp=Boolean(tenantId&&getActiveTenantId()===tenantId&&store.canManage&&canWrite&&!store.error);
  function verifiedElapsed(row:Row) {
    const deadline=row.data.offerExpiresAt;
    if(typeof deadline!=='string'||row.status!=='offered')return false;
    const stamp=Date.parse(deadline);
    return Number.isFinite(stamp)&&new Date(stamp).toISOString()===deadline&&stamp<=Date.now();
  }
  useEffect(()=>{
    if(!elapsedTarget)return;
    if(ready&&!store.refreshRequired&&mayLookUp&&getActiveTenantId()===tenantId&&tenantId===elapsedTarget.tenantId&&selected===elapsedTarget.classId)
      elapsedFocus.current?.focus();
    setElapsedTarget(null);
  },[elapsedTarget,ready,store.refreshRequired,mayLookUp,tenantId,selected]);
  async function publish(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget),classLabel=text(f,'label');
    try {
      const zone=text(f,'timeZone'),data={
        ...(text(f,'prerequisite')?{prerequisiteId:text(f,'prerequisite')}:{}),
        ...(zone?{timeZone:zone}:{}),
        classLabel,date:text(f,'date'),startTime:text(f,'start'),duration:Number(text(f,'duration')),capacity:Number(text(f,'capacity')),
      };
      const session=await store.create({kind:'group_class',title:classLabel,status:'open',data},zone?saved=>{
        if(saved.tenantId!==tenantId||saved.kind!=='group_class'||saved.status!=='open'||saved.version!==1||saved.data.seriesId!==undefined||Object.entries(data).some(([k,v])=>k!=='timeZone'&&saved.data[k]!==v)||typeof saved.data.timeZone!=='string'||typeof saved.data.startsAtUtc!=='string')return false;
        try{
          const fmt=new Intl.DateTimeFormat('en-US',{timeZone:saved.data.timeZone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit',hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
          if(fmt.resolvedOptions().timeZone!==new Intl.DateTimeFormat('en-US',{timeZone:zone}).resolvedOptions().timeZone)return false;
          const dt=new Date(saved.data.startsAtUtc),parts=Object.fromEntries(fmt.formatToParts(dt).map(p=>[p.type,p.value]));
          return dt.toISOString()===saved.data.startsAtUtc&&parts.year+'-'+parts.month+'-'+parts.day===data.date&&parts.hour+':'+parts.minute===data.startTime;
        }catch{return false;}
      }:undefined);
      setAdding(false);setSelected(session.id);
    } catch { /* Keep an unconfirmed draft. */ }
  }
  async function enroll(event:FormEvent<HTMLFormElement>,session:Row){
    event.preventDefault();
    const petId=text(new FormData(event.currentTarget),'pet');
    if(!actionablePet(petId)||profileSource&&(!profileReady||!sourceCurrent(profileSource)||petId!==profileSource.petId||!sessions.some(r=>r.tenantId===tenantId&&r.id===session.id&&r.version===session.version&&r.status==='open')))return;
    await store.create({kind:'class_enrollment',title:'Class reservation',status:'reserved',data:{classId:session.id,petId}},profileSource?saved=>saved.tenantId===tenantId&&saved.kind==='class_enrollment'&&saved.status==='reserved'&&saved.version===1&&saved.data.classId===session.id&&saved.data.petId===petId:undefined).then(()=>{if(profileSource){setProfileSource(null);setProfileNotice('Exact class reservation recorded for the selected pet. No payment or message.');}}).catch(()=>{});
  }
  async function dropIn(event:FormEvent<HTMLFormElement>,session:Row){
    event.preventDefault();
    const form=new FormData(event.currentTarget), petId=text(form,'pet'), qualificationId=text(form,'worker');
    if(!actionablePet(petId)||!qualificationId||!form.get('present'))return;
    await store.create({kind:'class_drop_in',title:'Same-day drop-in receipt',status:'recorded',
      data:{classId:session.id,petId,qualificationId,date:String(session.data.date)}}).then(()=>store.reload()).catch(()=>{});
  }
  async function joinWaitlist(event:FormEvent<HTMLFormElement>,session:Row){
    event.preventDefault();
    const petId=text(new FormData(event.currentTarget),'pet');
    if(!actionablePet(petId)||profileSource&&(!profileReady||!sourceCurrent(profileSource)||petId!==profileSource.petId||!sessions.some(r=>r.tenantId===tenantId&&r.id===session.id&&r.version===session.version&&r.status==='open')))return;
    await store.create({kind:'class_waitlist',title:'Waitlist entry',status:'queued',data:{classId:session.id,petId}},profileSource?saved=>saved.tenantId===tenantId&&saved.kind==='class_waitlist'&&saved.status==='queued'&&saved.version===1&&saved.data.classId===session.id&&saved.data.petId===petId:undefined).then(()=>{if(profileSource){setProfileSource(null);setProfileNotice('Exact class waitlist entry recorded for the selected pet. No seat, payment or message.');}}).catch(()=>{});
  }
  const change=(row:Row,status:string)=>void store.update(row,{status}).then(saved=>{
    if(saved.kind==='group_class'||saved.status==='accepted')store.reload();
  }).catch(()=>{});
  return <section aria-label="Group class desk" style={css.panel}>
    <div style={css.row}><h2 style={{margin:0,flex:1}}>Group classes</h2>
      {store.canManage&&canWrite&&<button type="button" style={buttonStyles.secondary} disabled={!ready||!!profileSource}
        aria-expanded={adding} onClick={()=>setAdding(!adding)}>Schedule class</button>}
    </div>
    <div ref={profileFocus} tabIndex={-1} style={{minWidth:0,outlineOffset:3}}>
      {profileNotice&&<p role="status">{profileNotice}</p>}
      {profileSource&&<section aria-label="Class registration from exact pet profile" style={css.panel}>
        <strong>{petsById.get(profileSource.petId)?.title??'Current pet needs review'} | {householdNames.get(profileSource.householdId)??'Household needs review'}</strong>
        <p>Choose a current class, review the available seat or waitlist, then explicitly record the reservation. No previous consent, notes or billing details are copied.</p>
        {!sourceCurrent(profileSource)&&<p role="alert">This pet or household changed. Clear this draft and reopen its current profile.</p>}
        <button type="button" style={buttonStyles.secondary} disabled={store.working} onClick={()=>{setProfileSource(null);setProfileNotice('');}}>Clear selected pet registration</button>
      </section>}
    </div>
    <p style={css.help}>Reserve seats and mark attendance for one scheduled session. Times are local; group sessions don’t reserve a room or debit visit packages.</p>
    {store.canManage&&canWrite&&adding&&<form aria-label="Schedule group class" onSubmit={event=>void publish(event)} style={css.panel}>
      <div style={css.fields}>
        <label style={css.field}>Class name<input style={css.input} name="label" required minLength={2} maxLength={100}/></label>
        <label style={css.field}>Class date<input style={css.input} name="date" type="date" required/></label>
        <label style={css.field}>Local class time<input style={css.input} name="start" type="time" required/></label>
        <label style={css.field}>Class time zone (IANA)<input style={css.input} name="timeZone" maxLength={100} placeholder="America/New_York" /></label>
        <p style={css.help}>Enter the actual IANA time zone for verified start/end, attendance and same-day drop-in eligibility. Leave blank only for legacy class scheduling without verified same-day drop-ins.</p>
        <label style={css.field}>Class minutes<input style={css.input} name="duration" type="number" required defaultValue={45} min={5} max={480}/></label>
        <label style={css.field}>Required prior class<select name="prerequisite" style={css.input} defaultValue="">
          <option value="">No prerequisite</option>{sessions.filter(row=>row.status==='completed').map(row=>
            <option key={row.id} value={row.id}>{row.data.classLabel} · {row.data.date}</option>)}
        </select></label>
        <label style={css.field}>Seat limit<input style={css.input} name="capacity" type="number" required defaultValue={6} min={1} max={20}/></label>
      </div>
      <div><button style={buttonStyles.primary} disabled={!ready}>Open class roster</button></div>
    </form>}
    {store.canManage&&canWrite&&tenantId&&<PetClassDayReplacement tenantId={tenantId} qualifications={store.records.filter(row=>row.kind==='worker_qualification'&&row.tenantId===tenantId)} sessions={sessions} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
    {!sessions.length&&<p style={css.help}>No group classes scheduled.</p>}
    {sessions.map(session=>{
      const roster=seats.filter(row=>row.data.classId===session.id);
      const canReview=(id:string,version:number)=>Boolean(store.canManage&&canWrite&&tenantId&&
        session.tenantId===tenantId&&session.status==='open'&&roster.filter(row=>row.tenantId===tenantId&&row.id===id).length===1&&
        roster.some(row=>row.tenantId===tenantId&&row.id===id&&row.version===version&&row.status==='reserved'));
      const rosterId=(id:string)=>'pet-class-reservation-'+session.id+'-'+id;
      const used=roster.filter(row=>row.status!=='cancelled').length;
      const unresolved=roster.filter(row=>row.status==='reserved');
      const closeout=Boolean(store.canManage&&tenantId===session.tenantId&&session.status==='open'&&!store.loading&&!store.error&&!store.refreshRequired);
      const closeoutKey=tenantId+':'+session.id;
      const onlyUnresolved=closeout&&attendanceScope===closeoutKey;
      const petInRoster=(row:Row)=>row.tenantId===tenantId?petsById.get(String(row.data.petId)):undefined;
      const householdOf=(row:Row)=>householdNames.get(String(petInRoster(row)?.data.householdId))??'';
      const query=selected===session.id?rosterWords(reservationSearch).split(/\s+/u).filter(Boolean):[];
      const inAttendanceScope=onlyUnresolved?unresolved:roster;
      const visibleRoster=query.length?inAttendanceScope.filter(row=>{
        const available=petInRoster(row);
        if(!available)return false;
        const label=rosterWords(available.title+' '+householdOf(row));
        return query.every(word=>label.includes(word));
      }):inAttendanceScope;
      const namedReservations=new Map<string,number>();
      for(const row of roster){
        const name=rosterWords(petInRoster(row)?.title??'');
        if(name)namedReservations.set(name,(namedReservations.get(name)??0)+1);
      }
      const waiting=waitlist.filter(row=>row.data.classId===session.id)
        .sort((a,b)=>Number(a.data.queuePosition)-Number(b.data.queuePosition));
      const elapsedOffers=mayLookUp&&session.tenantId===tenantId&&session.status==='open'?
        waiting.filter(row=>row.tenantId===tenantId&&waiting.filter(match=>match.id===row.id).length===1&&verifiedElapsed(row)):[];
      const queued=waiting.filter(row=>row.status==='queued');
      const holds=waiting.filter(row=>liveOffer(row,now));
      const waitMode=queued.length>0||holds.length>0;
      const prerequisite=sessions.find(row=>row.id===session.data.prerequisiteId);
      const options=pets.filter(pet=>(!session.data.prerequisiteId||
        seats.some(seat=>seat.data.classId===session.data.prerequisiteId&&seat.data.petId===pet.id&&seat.status==='attended'))&&
        !roster.some(row=>row.data.petId===pet.id&&row.status!=='cancelled'));
      const waitCandidates=options.filter(pet=>!waiting.some(row=>row.data.petId===pet.id&&(row.status==='queued'||liveOffer(row,now))));
      const reserveOptions=profileSource?options.filter(pet=>pet.id===profileSource.petId&&sourceCurrent(profileSource)):options;
      const queueOptions=profileSource?waitCandidates.filter(pet=>pet.id===profileSource.petId&&sourceCurrent(profileSource)):waitCandidates;
      const available=Math.max(0,Number(session.data.capacity)-used-holds.length);
      const start=Date.parse(String(session.data.startsAtUtc));
      const inProgress=now>=start&&now<start+Number(session.data.duration)*60_000;
      const qualified=store.records.filter(row=>row.kind==='worker_qualification'&&row.status==='qualified'&&
        String(row.data.effectiveFrom)<=String(session.data.date)&&String(row.data.validThrough)>=String(session.data.date));
      const name=String(session.data.classLabel);
      return <article key={session.id} style={css.panel} aria-label={name}>
        <div style={css.row}><strong>{name}</strong><span>{session.status==='open'?'Open':session.status==='completed'?'Completed':'Cancelled'}</span></div>
        <p style={css.help}>{session.data.date} at {session.data.startTime}{session.data.timeZone?' '+session.data.timeZone:''} · {session.data.duration} min · {available} seat(s) available</p>
        {session.status==='open'&&<p style={css.help}>{queued.length} waiting · {holds.length} live offer hold(s).
          {available>0&&waitMode?' Use the waitlist before reserving directly.':''} Availability is rechecked on the server.</p>}
        {session.data.prerequisiteId&&<p style={css.help}>Required attendance: {prerequisite?.data.classLabel??'Earlier class'}{prerequisite?.data.date?' · '+prerequisite.data.date:''}.</p>}
        <div><button type="button" style={buttonStyles.secondary} aria-expanded={selected===session.id}
          onClick={()=>{setReview(null);setSelected(selected===session.id?'':session.id);}}>{selected===session.id?'Hide class roster':'Show class roster'}</button></div>
        {elapsedOffers.map((offer,index)=>{
          const petName=petForOffer(offer);
          const sameName=elapsedOffers.filter(candidate=>petForOffer(candidate)?.toLowerCase()===petName?.toLowerCase()).length>1;
          const at=String(offer.data.offerExpiresAt).slice(0,16).replace('T',' ')+' UTC';
          return <button type="button" key={offer.id} disabled={!ready||store.refreshRequired} style={buttonStyles.secondary}
            onClick={()=>{
              if(!tenantId||getActiveTenantId()!==tenantId||!mayLookUp||!ready||store.refreshRequired||!verifiedElapsed(offer))return;
              setReview(null);setSelected(session.id);
              setElapsedTarget({tenantId,classId:session.id,classVersion:session.version,id:offer.id,version:offer.version,deadline:String(offer.data.offerExpiresAt)});
            }}>{petName?'Review elapsed offer for '+petName:'Review elapsed offer due '+at}{sameName?' (offer '+(index+1)+')':''}</button>;
        })}
        {selected===session.id&&<>
          {store.canManage&&canWrite&&tenantId&&session.status==='open'&&!session.data.seriesId&&session.data.timeZone&&session.data.startsAtUtc&&<PetClassScheduleCorrection key={tenantId+':class-correction:'+session.id+':'+session.version} tenantId={tenantId} session={session} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
          {canWrite&&tenantId&&session.status==='open'&&session.data.timeZone&&session.data.startsAtUtc&&<PetClassArrivalDesk key={tenantId+':class-arrival:'+session.id+':'+session.version} tenantId={tenantId} session={session} records={store.records} ready={ready&&!store.refreshRequired}/>}
          {store.canManage&&canWrite&&tenantId&&session.data.timeZone&&session.data.startsAtUtc&&['open','completed'].includes(session.status)&&
            <PetClassCloseout key={tenantId+':class-closeout:'+session.id+':'+session.version} row={session} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
          {store.canManage&&canWrite&&tenantId&&session.status==='open'&&(session.data.seriesId||session.data.timeZone&&session.data.startsAtUtc)&&
            <PetOwnerClassDesk key={tenantId+':owner-class:'+session.id+':'+session.version}
              tenantId={tenantId} session={session} records={store.records} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
          {store.canManage&&canWrite&&tenantId&&session.status==='completed'&&(session.data.seriesId||session.data.timeZone&&session.data.startsAtUtc)&&<PetAttendanceReleaseDesk key={tenantId+':owner-attendance:'+session.id+':'+session.version} tenantId={tenantId} session={session} records={store.records} ready={ready&&!store.refreshRequired}/>}
          {store.canManage&&canWrite&&tenantId&&session.status==='open'&&<PetClassStaffing key={tenantId+':'+session.id+':'+session.version}
            tenantId={tenantId} session={session} qualified={qualified} ready={ready&&!store.refreshRequired}/>}
          {store.canManage&&tenantId&&session.status==='open'&&<PetClassReadiness key={tenantId+session.id+session.version+roster.map(row=>row.id+':'+row.version).sort().join(',')}
            tenantId={tenantId} classId={session.id} version={session.version} ready={ready&&!store.refreshRequired}
            expectedTime={{date:session.data.date,localTime:session.data.startTime,timeZone:session.data.timeZone}}
            canReview={canReview} onReview={(id,version)=>{
              if(!ready||store.refreshRequired||!canReview(id,version))return;
              setReservationSearch('');
              setReview({tenantId,classId:session.id,classVersion:session.version,id,version});
              requestAnimationFrame(()=>document.getElementById(rosterId(id))?.focus());
            }}/>}

          {store.canManage&&tenantId&&session.status==='open'&&<PetClassRosterMove tenantId={tenantId} session={session} roster={roster} pets={pets} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
          {store.canManage&&tenantId&&session.status==='open'&&<PetClassCohortTransfer tenantId={tenantId} session={session} sessions={sessions} roster={roster} pets={pets} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
          {!roster.length&&<p style={css.help}>No reservations recorded.</p>}
          {closeout&&roster.length>0&&<section aria-label="Attendance closeout" style={css.panel}>
            <strong>Attendance closeout</strong>
            <p style={css.help}>{unresolved.length} unresolved · {roster.filter(row=>row.status==='attended').length} attended · {roster.filter(row=>row.status==='no_show').length} no-show · {roster.length-used} released</p>
            <label><input type="checkbox" checked={onlyUnresolved} onChange={event=>setAttendanceScope(event.target.checked?closeoutKey:'')}/> Show only unresolved reservations</label>
            {onlyUnresolved&&!unresolved.length&&<p role="status" style={css.help}>No unresolved reservations in the loaded roster.</p>}
            <p style={css.help}>Filtering does not record attendance or close the class. Class completion rechecks the roster on the server.</p>
          </section>}
          {roster.length>0&&<section aria-label="Class reservations" style={css.panel}>
            <div style={css.fields}>
              <label style={css.field}>Find class reservation<input type="search" ref={reservationSearchRef} maxLength={100}
                style={css.input} value={reservationSearch} placeholder="Pet or household name"
                disabled={store.loading||Boolean(store.error)||store.refreshRequired}
                onChange={event=>setReservationSearch(event.currentTarget.value)}/></label>
              {reservationSearch&&<button type="button" style={buttonStyles.secondary}
                onClick={()=>{setReservationSearch('');reservationSearchRef.current?.focus();}}>Clear reservation search</button>}
            </div>
            {query.length>0&&<p role="status" style={css.help}>{visibleRoster.length
              ?visibleRoster.length+' matching reservation(s) in this class.'
              :'No loaded reservations match this search and attendance filter.'}</p>}
          {visibleRoster.map(row=><div style={css.row} key={row.id} id={rosterId(row.id)} tabIndex={-1} role="group"
            aria-label={(petInRoster(row)?.title??'Pet unavailable')+' reservation'}>
            {review?.tenantId===tenantId&&review?.classId===session.id&&review?.classVersion===session.version&&
              review?.id===row.id&&review?.version===row.version&&canReview(row.id,row.version)&&
              <p role="status" style={css.help}>Selected from the readiness check. Review this reservation before making a change.</p>}
            <span>{petInRoster(row)?.title??'Pet unavailable'} · {attendance[row.status]}{row.title==='Same-day drop-in'?' · Drop-in':''}</span>
            {(namedReservations.get(rosterWords(petInRoster(row)?.title??''))??0)>1&&
              <small style={css.help}>{householdOf(row)||'Household unavailable'} · Confirm the pet before recording attendance.</small>}
            {tenantId&&store.canManage&&canWrite&&(row.status==='cancelled'||row.status==='reserved'&&
              review?.tenantId===tenantId&&review.classId===session.id&&review.classVersion===session.version&&review.id===row.id&&review.version===row.version)&&
                <PetClassReadinessRelease tenantId={tenantId} session={session} seat={row} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
            {tenantId&&store.canManage&&canWrite&&['reserved','cancelled'].includes(row.status)&&
              <PetClassTransfer key={tenantId+':transfer:'+row.id+':'+row.version} tenantId={tenantId} seat={row} session={session} sessions={sessions} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
            {canWrite&&session.status==='open'&&row.status==='reserved'&&<>
              <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>change(row,'attended')}>Mark attended</button>
              <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{if(window.confirm('Record a no-show for this seat?'))change(row,'no_show');}}>Mark no-show</button>
              {store.canManage&&store.records.some(item=>item.kind==='class_makeup'&&item.status==='approved'&&item.data.enrollmentId===row.id)?
                <small>Release this issued reservation from Group class makeups.</small>:
                <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{if(ready&&!store.refreshRequired&&window.confirm('Release this reservation?'))change(row,'cancelled');}}>Release seat</button>}
            </>}
          </div>)}
          </section>}

          {session.status==='open'&&session.data.prerequisiteId&&<p style={css.help}>Only pets marked attended in the required class can reserve or join this waitlist.</p>}
          {session.status==='open'&&canWrite&&options.some(pet=>petChoice(pet).disabled)&&
            <p style={css.help}>Confirm the household in the pet's profile before adding a pet whose name is not unique.</p>}
          {profileSource&&session.status==='open'&&!reserveOptions.length&&<p style={css.help}>The selected pet does not currently qualify for a new reservation in this class or already has one.</p>}
          {profileSource&&session.status==='open'&&(available===0||waitMode)&&!queueOptions.length&&<p style={css.help}>No new waitlist action is available for the selected pet.</p>}
          {session.status==='open'&&canWrite&&reserveOptions.length>0&&available>0&&!waitMode&&<form key={roster.length} aria-label="Reserve class seat" style={css.fields} onSubmit={event=>void enroll(event,session)}>
            {profileSource?<><input type="hidden" name="pet" value={profileSource.petId}/><strong>Reserve for {petsById.get(profileSource.petId)?.title}</strong></>:<label style={css.field}>Pet for class<select name="pet" required defaultValue="" style={css.input}>
              <option value="" disabled>Choose a pet</option>{petOptions(options)}
            </select></label>}
            <div><button style={buttonStyles.primary} disabled={!ready||!!profileSource&&!profileReady}>Reserve seat</button></div>
          </form>}
          {session.status==='open'&&canWrite&&queueOptions.length>0&&(available===0||waitMode)&&
            <form key={'waitlist-'+waiting.length} aria-label="Join class waitlist" style={css.fields} onSubmit={event=>void joinWaitlist(event,session)}>
              {profileSource?<><input type="hidden" name="pet" value={profileSource.petId}/><strong>Queue for {petsById.get(profileSource.petId)?.title}</strong></>:<label style={css.field}>Waitlist pet<select name="pet" required defaultValue="" style={css.input}>
                <option value="" disabled>Choose a pet</option>{petOptions(waitCandidates)}
              </select></label>}
              <div><button style={buttonStyles.secondary} disabled={!ready||!!profileSource&&!profileReady}>Add to waitlist</button></div>
            </form>}
          {store.canManage&&canWrite&&!profileSource&&session.status==='open'&&inProgress&&!waitMode&&available>0&&options.length>0&&qualified.length>0&&
            <form aria-label="Record same-day class drop-in" style={css.panel} onSubmit={event=>void dropIn(event,session)}>
              <strong>Record a drop-in</strong>
              <p style={css.help}>Counts as attended and takes one seat. No charge or package credit change.</p>
              <div style={css.fields}>
                <label style={css.field}>Drop-in pet<select name="pet" required defaultValue="" style={css.input}>
                  <option value="" disabled>Choose a pet</option>{petOptions(options)}</select></label>
                <label style={css.field}>Qualified worker<select name="worker" required defaultValue="" style={css.input}>
                  <option value="" disabled>Choose a worker</option>{qualified.map(worker=><option key={worker.id} value={worker.id}>{worker.title}</option>)}</select></label>
              </div>
              <label style={css.row}><input type="checkbox" name="present" required/>I confirmed the pet and worker are present.</label>
              <div><button style={buttonStyles.primary} disabled={!ready}>Record attendance</button></div>
            </form>}
          {waiting.length>0&&<section aria-label="Class waitlist" style={css.panel}>
            <strong>Waitlist</strong>
            {tenantId&&store.canManage&&canWrite&&<PetWaitlistBatchTransfer tenantId={tenantId} session={session} sessions={sessions} waiting={waiting} pets={pets} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
            {store.canManage&&canWrite&&tenantId&&session.status==='open'&&<PetOfferRotation tenantId={tenantId} session={session} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
            <p style={css.help}>Offer one available seat to the first pet. Offers hold the seat for 15 minutes. If clearance changes, defer the first queued pet or its live offer to release the place. Requeue only after clearance returns. The hold ends at the offer deadline; recording expiry closes its history without making a reservation. No message is sent here.</p>
            {waiting.map(row=>{
              const live=liveOffer(row,now);
              const expiry=typeof row.data.offerExpiresAt==='string'?Date.parse(row.data.offerExpiresAt):NaN;
              const elapsed=row.status==='offered'&&Number.isFinite(expiry)&&expiry<=now;
              const focus=elapsedTarget?.classId===session.id&&elapsedTarget.classVersion===session.version&&elapsedTarget.id===row.id&&elapsedTarget.version===row.version&&
                elapsedTarget.deadline===row.data.offerExpiresAt&&elapsedOffers.some(offer=>offer.id===row.id);
              const petName=pets.find(pet=>pet.id===row.data.petId)?.title??'Pet unavailable';
              return <div key={row.id} style={css.row} role="group" aria-label={'Waitlist offer for '+petName}
                tabIndex={-1} ref={focus?elapsedFocus:null}>
                <span>{pets.find(pet=>pet.id===row.data.petId)?.title??'Pet unavailable'} · {row.status==='offered'&&!live?(elapsed?'Offer elapsed · not booked':'Offer expiry unverified'):waitlistLabel[row.status]}</span>
                {tenantId&&store.canManage&&canWrite&&['queued','withdrawn'].includes(row.status)&&
                  <PetWaitlistTransfer tenantId={tenantId} entry={row} session={session} sessions={sessions}
                    ready={ready&&!store.refreshRequired} reload={store.reload}/>}
                {tenantId&&store.canManage&&canWrite&&row.status==='deferred'&&session.status==='open'&&<PetWaitlistRequeue tenantId={tenantId} entry={row} session={session} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
                {row.status==='offered'&&Number.isFinite(expiry)&&<small style={css.help}>Offer deadline: <time dateTime={String(row.data.offerExpiresAt)}>{new Date(expiry).toISOString().slice(0,19).replace('T',' ')} UTC</time></small>}
                {elapsed&&store.canManage&&canWrite&&session.status==='open'&&
                  <button type="button" disabled={!ready||store.refreshRequired} style={buttonStyles.secondary}
                    onClick={()=>change(row,'expired')}>Record offer expiry</button>}
                {canWrite&&session.status==='open'&&<>
                  {row.status==='queued'&&queued[0]?.id===row.id&&available>0&&holds.length===0&&
                    <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>change(row,'offered')}>Offer seat</button>}
                  {live&&<button type="button" disabled={!ready} style={buttonStyles.primary} onClick={()=>change(row,'accepted')}>Record acceptance</button>}
                  {(live||(row.status==='queued'&&queued[0]?.id===row.id))&&
                    <button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>change(row,'deferred')}>Check clearance and defer</button>}
                  {(row.status==='queued'||live)&&<button type="button" disabled={!ready} style={buttonStyles.secondary}
                    onClick={()=>change(row,'withdrawn')}>Withdraw</button>}
                </>}
              </div>;
            })}
          </section>}
          {store.canManage&&canWrite&&session.status==='open'&&<div style={css.row}>
            <button type="button" disabled={!ready||unresolved.length>0} style={buttonStyles.secondary} onClick={()=>change(session,'completed')}>Complete class</button>
            {(!session.data.timeZone||!session.data.startsAtUtc||!!session.data.seriesId)&&<button type="button" disabled={!ready||used!==0} style={buttonStyles.secondary}
              onClick={()=>{if(window.confirm('Cancel this class?'))change(session,'cancelled');}}>Cancel class</button>}
          </div>}
        </>}
      </article>;
    })}
  </section>;
});
