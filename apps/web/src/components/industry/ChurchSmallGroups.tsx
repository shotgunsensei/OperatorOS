'use client';
import Link from 'next/link';
import ChurchPublicDirectoryReview from './ChurchPublicDirectoryReview';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import { ChurchSmallGroupJoinReview } from './ChurchSmallGroupJoin';
import { ChurchGroupAvailabilityLeader } from './ChurchGroupAvailability';
import {ChurchGroupScheduleChangeLeader,ChurchGroupScheduleChangeManager,ChurchNewMeetingLeader,ChurchNewMeetingManager,ChurchGroupCancellationBatch} from './ChurchGroupScheduleChange';
import {ChurchGroupMeetingLeader} from './ChurchGroupMeetingIntent';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

type W=ReturnType<typeof useIndustryRecords>;
const base='/api/modules/church-ops/industry-operations/small-groups';
type Group={id:string;title:string};
type Meeting=Group&{date:string;time:string;status:string;version:number};
type Member={id:string;name:string};
type Evidence={id:string;memberId:string;state:'present'|'absent';previousId:string|null;reason:string;sequence:number;lateObservation?:boolean};
type View={meeting:Meeting;members:Member[];history:Evidence[];lateObservationEligibleIds?:string[];releasedHistory?:Array<Omit<Evidence,'reason'>>};
type RollCallEntry={memberId:string;previousId:string|null;state:'present'|'absent'|'unmarked'};
type Command={groupId:string;meetingId:string;meetingVersion:number;requestId:string}&(
  {action:'close'}|{action:'roll-call'|'save-roll-call';entries:RollCallEntry[];confirmed:true}|{action:'mark';memberId:string;state:'present'|'absent'}|
  {action:'correct';memberId:string;state:'present'|'absent';previousId:string;reason:string}|{action:'late-mark';memberId:string;state:'present'|'absent';reason:'observed-outcome-omitted'|'subsequently-confirmed-outcome';confirmed:true}
);
class Failure extends Error {constructor(readonly status:number,message:string){super(message);}}
async function api<T>(tenant:string,path:string,body?:unknown):Promise<T> {
  if(getActiveTenantId()!==tenant)throw new Error('Select the same organization again.');
  const response=await fetch(base+path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reopen the workspace.');
  const result=await response.json();
  if(!response.ok)throw new Failure(response.status,typeof result.error==='string'?result.error:'Could not verify this action.');
  return result as T;
}
export function ChurchSmallGroupCoordinator({records,disabled,create,update,run,onScheduleChanged}:{
  records:IndustryRecord[];disabled:boolean;create:W['create'];update:W['update'];run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;onScheduleChanged?:()=>void;
}) {
  const [scheduled,setScheduled]=useState<{groupId:string;title:string}|null>(null);
  const [leaderEmail,setLeaderEmail]=useState(''),[groupTitle,setGroupTitle]=useState(''),[leader,setLeader]=useState<{userId:string;membershipId:string;name:string;tenant:string}|null>(null),[adult,setAdult]=useState(false),[creating,setCreating]=useState(false),[leaderNote,setLeaderNote]=useState('');
  const leaderLock=useRef(false);
  async function findLeader(email:string,tenant:string){const account=await api<{userId:string;membershipId:string;name:string}>(tenant,'/coordinator/leader-lookup',{email:email.trim()});
    if(!account||!(/^[0-9a-f-]{36}$/i.test(account.userId))||!(/^[0-9a-f-]{36}$/i.test(account.membershipId))||typeof account.name!=='string')throw Error('Could not verify the exact existing account.');
    return {...account,tenant};
  }
  async function reviewLeader(){const tenant=getActiveTenantId();if(disabled||leaderLock.current||!tenant||!leaderEmail.trim())return;
    leaderLock.current=true;setCreating(true);setLeader(null);setAdult(false);setLeaderNote('');
    try{setLeader(await findLeader(leaderEmail,tenant));}catch(e){setLeaderNote(e instanceof Error?e.message:'Leader account unavailable.');}
    finally{leaderLock.current=false;setCreating(false);}
  }
  async function createGroup(e:FormEvent<HTMLFormElement>){e.preventDefault();if(disabled||leaderLock.current||!adult||!leader||!groupTitle.trim()||getActiveTenantId()!==leader.tenant)return;
    leaderLock.current=true;setCreating(true);setLeaderNote('');
    try{await run(async()=>{
      const current=await findLeader(leaderEmail,leader.tenant);
      if(current.userId!==leader.userId||current.membershipId!==leader.membershipId)throw Error('The exact organization membership changed. Review the leader again.');
      const saved=await create({kind:'church_small_group',status:'active',title:groupTitle.trim(),data:{leaderUserId:leader.userId}});
      if(!saved.id||saved.tenantId!==leader.tenant||saved.kind!=='church_small_group'||saved.status!=='active'||saved.data.leaderUserId!==leader.userId||saved.title!==groupTitle.trim())throw Error('Group creation unconfirmed. Reload existing groups before retrying.');
      setLeaderNote('Created '+saved.title+' with the reviewed existing leader. No invitation or message was sent.');setLeaderEmail('');setGroupTitle('');setLeader(null);setAdult(false);
    });}finally{leaderLock.current=false;setCreating(false);}
  }
  function schedule(event:FormEvent<HTMLFormElement>,group:IndustryRecord){
    event.preventDefault();
    const form=event.currentTarget,fields=new FormData(form);
    const title=String(fields.get('title')).trim(),date=String(fields.get('date')),time=String(fields.get('time'));
    if(disabled||!title)return;
    setScheduled(null);
    void run(async()=>{
      const saved=await create({kind:'church_group_meeting',status:'planned',title,data:{groupId:group.id,date,time}});
      if(!saved.id||saved.tenantId!==group.tenantId||saved.kind!=='church_group_meeting'||saved.data.groupId!==group.id||
        saved.data.date!==date||saved.data.time!==time||saved.status!=='planned'||saved.title!==title)
        throw new Error('Could not verify the saved meeting. Review the group schedule before trying again.');
      setScheduled({groupId:group.id,title:saved.title});
    },()=>form.reset());
  }
  const groups=records.filter(row=>row.kind==='church_small_group');
  const people=records.filter(row=>row.kind==='volunteer');
  const submit=(event:FormEvent<HTMLFormElement>,kind:string,status:string,title:(f:FormData)=>string,data:(f:FormData)=>Record<string,string>)=>{
    event.preventDefault();if(disabled)return;
    const form=event.currentTarget,fields=new FormData(form);
    void run(()=>create({kind,status,title:title(fields),data:data(fields)}),()=>form.reset());
  };
  return <details>
    <summary>Adult small group coordination</summary>
    <p>Assign an existing adult group leader after verifying their organization account. Only that leader can run their group meetings; this does not grant full Church Ops access.</p>
    <Link href="/church-small-groups">My assigned small groups</Link>
    <ChurchGroupScheduleChangeManager disabled={disabled} onChanged={()=>onScheduleChanged?.()}/>
    <ChurchNewMeetingManager disabled={disabled} onChanged={()=>onScheduleChanged?.()}/>
    <form aria-label="Create adult small group" onSubmit={e=>void createGroup(e)} style={{display:'grid',gap:8,maxWidth:420}}>
      <label>Group name <input name="title" required maxLength={160} value={groupTitle} disabled={disabled||creating} onChange={e=>{setGroupTitle(e.target.value);setAdult(false);}}/></label>
      <label>Exact existing leader email <input name="leader" type="email" autoComplete="off" required maxLength={254} value={leaderEmail} disabled={disabled||creating} onChange={e=>{setLeaderEmail(e.target.value);setLeader(null);setAdult(false);}}/></label>
      <button type="button" disabled={disabled||creating||!leaderEmail.trim()} onClick={()=>void reviewLeader()}>Verify existing leader account</button>
      {leader&&<section aria-label="Review existing adult group leader"><strong>{leader.name}</strong><p>Current organization member. Confirm this adult is authorized to lead this specific group; account membership is not adult or safeguarding proof.</p>
      <label><input type="checkbox" disabled={disabled||creating} checked={adult} onChange={e=>setAdult(e.target.checked)}/> I verified this adult's authority to lead this specific group.</label></section>}
      <button type="submit" disabled={disabled||creating||!leader||!adult||!groupTitle.trim()}>Create group with reviewed leader</button>
      {leaderNote&&<p role="status">{leaderNote}</p>}
    </form>
    {groups.map(group=><article key={group.id} aria-label={group.title}>
      <h4>{group.title}</h4><p>Leader account {String(group.data.leaderUserId)} · {group.status}</p>
      <ChurchPublicDirectoryReview key={group.id+':'+group.version+':public-review'} source={group} disabled={disabled}/>
      {group.status==='active'&&<>
        <p>Organization member join requests: {group.data.joinRequests==='on'?'Open':'Off'}</p>
        <button type="button" disabled={disabled} onClick={()=>void run(()=>update(group,{data:{joinRequests:group.data.joinRequests==='on'?'off':'on'}}))}>
          {group.data.joinRequests==='on'?'Stop taking join requests':'Allow signed-in adult organization members to request joining'}
        </button>
        <button type="button" disabled={disabled} onClick={()=>void run(()=>update(group,{status:'retired'}))}>Retire group and revoke leader access</button>
        <form aria-label="Assign adult member" onSubmit={e=>submit(e,'church_small_group_member','assigned',()=> 'Group roster assignment',
          f=>({groupId:group.id,volunteerId:String(f.get('person'))}))}>
          <label>Adult roster entry <select name="person" required defaultValue=""><option value="">Choose an exact roster entry</option>
            {people.filter(row=>row.status==='active').map(row=><option key={row.id} value={row.id}>{row.title} · {String(row.data.team)} · {row.id.slice(0,8)}</option>)}
          </select></label>
          <button type="submit" disabled={disabled}>Assign adult member</button>
        </form>
        <ChurchGroupRosterBatch key={group.id+':'+group.version+':roster-batch'} group={group} people={people} records={records} disabled={disabled} onChanged={()=>onScheduleChanged?.()}/>
        {records.filter(row=>row.kind==='church_small_group_member'&&row.data.groupId===group.id&&row.status==='assigned').map(row=>
          <p key={row.id}>{people.find(person=>person.id===row.data.volunteerId)?.title??'Adult roster entry'}{' '}
            <button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{status:'removed'}))}>Remove from group</button></p>)}
        <ChurchGroupRosterEnd key={group.id+':'+group.version+':roster-end'} group={group} people={people} records={records} disabled={disabled} onChanged={()=>onScheduleChanged?.()}/>
        <ChurchRecurringGroupMeetings group={group} disabled={disabled} onChanged={()=>onScheduleChanged?.()}/>
        <h5>Saved group meetings</h5>
        <ul aria-label="Saved group meetings">{records.filter(row=>row.kind==='church_group_meeting'&&row.tenantId===group.tenantId&&
          row.data.groupId===group.id&&(row.status==='planned'||row.status==='closed'||row.status==='cancelled')).sort((a,b)=>
            (String(a.data.date)+'T'+String(a.data.time)).localeCompare(String(b.data.date)+'T'+String(b.data.time))||a.id.localeCompare(b.id)).map(row=>
          <li key={row.id}>{row.title} · {String(row.data.date)} at {String(row.data.time)} · {row.status==='cancelled'?'Cancelled':row.status==='closed'?'Closed':'Planned'}</li>)}</ul>
        {scheduled?.groupId===group.id&&<p role="status">Meeting scheduled: {scheduled.title}</p>}
        <form aria-label="Schedule group meeting" onSubmit={e=>schedule(e,group)}>
          <label>Meeting title <input name="title" required maxLength={160}/></label>
          <label>Date <input name="date" type="date" required/></label><label>Local time <input name="time" type="time" required/></label>
          <button type="submit" disabled={disabled}>Schedule meeting</button>
        </form>
      </>}
    </article>)}
  </details>;
}
function ChurchGroupRosterBatch({group,people,records,disabled,onChanged}:{group:IndustryRecord;people:IndustryRecord[];records:IndustryRecord[];disabled:boolean;onChanged:()=>void}){
 const assigned=new Set(records.filter(r=>r.kind==='church_small_group_member'&&r.status==='assigned'&&r.tenantId===group.tenantId&&r.data.groupId===group.id).map(r=>String(r.data.volunteerId)));
 const available=people.filter(r=>r.status==='active'&&r.tenantId===group.tenantId&&!assigned.has(r.id));
 const [chosen,setChosen]=useState<string[]>([]),[adult,setAdult]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const [review,setReview]=useState<{digest:string;facts:{groupId:string;groupVersion:number;title:string;people:{volunteerId:string;version:number;name:string}[];currentMembers:number}}|null>(null);
 const [pending,setPending]=useState<{plan:{groupId:string;groupVersion:number;people:{volunteerId:string;version:number}[];adultRosterReviewed:true};digest:string;requestId:string;confirmed:true}|null>(null);
 const lock=useRef(false);
 const plan={groupId:group.id,groupVersion:group.version,people:available.filter(r=>chosen.includes(r.id)).map(r=>({volunteerId:r.id,version:r.version})),adultRosterReviewed:true as const};
 async function run(confirm=false){if(lock.current||disabled||!confirm&&(!adult||plan.people.length<2)||confirm&&!review&&!pending)return;
   lock.current=true;setBusy(true);setNote('');
   try{
    if(!confirm){const v=await api<NonNullable<typeof review>>(group.tenantId,'/coordinator/roster-batch/review',plan);
      if(v.facts?.groupId!==group.id||v.facts.groupVersion!==group.version||!Array.isArray(v.facts.people)||v.facts.people.length!==plan.people.length||plan.people.some(p=>!v.facts.people.some(r=>r.volunteerId===p.volunteerId&&r.version===p.version))||!/^[0-9a-f]{64}$/.test(v.digest))throw Error('Exact roster review unavailable.');
      setReview(v);return;}
    const command=pending??{plan,digest:review!.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(command);
    const v=await api<{groupId:string;groupVersion:number;requestId:string;assignments:{volunteerId:string;id:string;version:number}[]}>(group.tenantId,'/coordinator/roster-batch/confirm',command);
    if(v.groupId!==group.id||v.groupVersion!==group.version||v.requestId!==command.requestId||!Array.isArray(v.assignments)||v.assignments.length!==command.plan.people.length||command.plan.people.some(p=>!v.assignments.some(r=>r.volunteerId===p.volunteerId&&r.version===1&&r.id)))throw Error('Original batch unconfirmed. Retry only this same reviewed command.');
    setPending(null);setReview(null);setChosen([]);setAdult(false);setNote('Assigned '+v.assignments.length+' existing adults to this roster. No invitations or messages were sent.');onChanged();
   }catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setReview(null);}setNote(e instanceof Error?e.message:'Exact group roster action unavailable.');}
   finally{lock.current=false;setBusy(false);}
 }
 if(available.length<2&&!pending&&!note)return null;
 return <details><summary>Assign several existing adult roster entries</summary><p>Select 2 to 12 verified adult records for this exact group. The assigned leader can see their roster names under existing group scope. No account or workspace access is created.</p>
  <fieldset disabled={disabled||busy||!!pending}><legend>Existing adults not on this roster</legend>{available.map(person=><label key={person.id} style={{display:'block'}}><input type="checkbox" checked={chosen.includes(person.id)} disabled={!chosen.includes(person.id)&&chosen.length>=12} onChange={e=>{setChosen(e.target.checked?[...chosen,person.id]:chosen.filter(v=>v!==person.id));setReview(null);setAdult(false);}}/>{person.title}</label>)}
  <label><input type="checkbox" checked={adult} onChange={e=>{setAdult(e.target.checked);setReview(null);}}/> I verified these existing adults belong on this exact group's roster.</label></fieldset>
  <button type="button" disabled={disabled||busy||!!pending||!adult||plan.people.length<2} onClick={()=>void run()}>Review selected adult group assignments</button>
  {review&&!pending&&<section aria-label="Review exact adult group assignments"><strong>{review.facts.title}</strong><p>{review.facts.currentMembers} current roster entries; {review.facts.people.length} new assignments.</p><ul>{review.facts.people.map(p=><li key={p.volunteerId}>{p.name}</li>)}</ul><button type="button" disabled={disabled||busy} onClick={()=>void run(true)}>Assign reviewed adults to group</button></section>}
  {pending&&<button type="button" disabled={disabled||busy} onClick={()=>void run(true)}>Check or retry original roster batch</button>}{note&&<p role="status">{note}</p>}
 </details>;
}

function ChurchGroupRosterEnd({group,people,records,disabled,onChanged}:{group:IndustryRecord;people:IndustryRecord[];records:IndustryRecord[];disabled:boolean;onChanged:()=>void}){
 const members=records.filter(r=>r.kind==='church_small_group_member'&&r.status==='assigned'&&r.tenantId===group.tenantId&&r.data.groupId===group.id);
 const [chosen,setChosen]=useState<string[]>([]),[reason,setReason]=useState(''),[adult,setAdult]=useState(false),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 type Plan={groupId:string;groupVersion:number;members:{memberId:string;version:number}[];reason:string;confirmedAdultRoster:true};
 const [review,setReview]=useState<{digest:string;facts:{groupId:string;groupVersion:number;title:string;members:{memberId:string;version:number;name:string}[];remainingMembers:number}}|null>(null);
 const [pending,setPending]=useState<{plan:Plan;digest:string;requestId:string;confirmed:true}|null>(null);
 const lock=useRef(false);
 const plan:Plan={groupId:group.id,groupVersion:group.version,members:members.filter(r=>chosen.includes(r.id)).map(r=>({memberId:r.id,version:r.version})),reason,confirmedAdultRoster:true};
 async function run(confirm=false){if(lock.current||disabled||!confirm&&(!adult||!reason||plan.members.length<2)||confirm&&!review&&!pending)return;lock.current=true;setBusy(true);setNote('');
  try{if(!confirm){const v=await api<NonNullable<typeof review>>(group.tenantId,'/coordinator/roster-end/review',plan);
    if(v.facts?.groupId!==group.id||v.facts.groupVersion!==group.version||!Array.isArray(v.facts.members)||v.facts.members.length!==plan.members.length||plan.members.some(p=>!v.facts.members.some(r=>r.memberId===p.memberId&&r.version===p.version))||!/^[0-9a-f]{64}$/.test(v.digest))throw Error('Exact roster closure review unavailable.');setReview(v);return;}
    const command=pending??{plan,digest:review!.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(command);
    const v=await api<{requestId:string;groupId:string;groupVersion:number;ended:{memberId:string;version:number}[];remainingMembers:number}>(group.tenantId,'/coordinator/roster-end/confirm',command);
    if(v.requestId!==command.requestId||v.groupId!==group.id||v.groupVersion!==group.version||!Array.isArray(v.ended)||v.ended.length!==command.plan.members.length||command.plan.members.some(p=>!v.ended.some(r=>r.memberId===p.memberId&&r.version===p.version+1)))throw Error('Original assignment closure unconfirmed. Retry only this exact review.');
    setPending(null);setReview(null);setChosen([]);setAdult(false);setReason('');setNote('Closed '+v.ended.length+' exact group roster assignments; prior attendance records retained.');onChanged();
  }catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setReview(null);}setNote(e instanceof Error?e.message:'Roster closure unconfirmed.');}
  finally{lock.current=false;setBusy(false);}
 }
 if(members.length<2&&!pending&&!note)return null;
 return <details><summary>Close multiple group roster assignments</summary><p>Choose exact existing group memberships that have ended. This removes them only from the active group roster, not the people directory or prior attendance. Nothing is sent.</p>
  <fieldset disabled={disabled||busy||!!pending}><legend>Current assigned adults</legend>{members.map(row=><label key={row.id} style={{display:'block'}}><input type="checkbox" checked={chosen.includes(row.id)} disabled={!chosen.includes(row.id)&&chosen.length>=12} onChange={e=>{setChosen(e.target.checked?[...chosen,row.id]:chosen.filter(v=>v!==row.id));setReview(null);setAdult(false);}}/>{people.find(p=>p.id===row.data.volunteerId)?.title??'Former roster entry'}</label>)}
  <label>Reason for ending assignments<select value={reason} onChange={e=>{setReason(e.target.value);setAdult(false);setReview(null);}}><option value="">Choose reason</option><option value="assignment-ended">Assignments ended</option><option value="member-request">Members requested removal</option><option value="roster-correction">Correct current roster</option></select></label>
  <label><input type="checkbox" checked={adult} onChange={e=>{setAdult(e.target.checked);setReview(null);}}/> I verified the selected adults' exact group assignments should end.</label></fieldset>
  <button type="button" disabled={disabled||busy||!!pending||!adult||!reason||plan.members.length<2} onClick={()=>void run()}>Review selected assignment closures</button>
  {review&&!pending&&<section aria-label="Review group roster closures"><strong>{review.facts.title}</strong><ul>{review.facts.members.map(r=><li key={r.memberId}>{r.name}</li>)}</ul><p>{review.facts.remainingMembers} active roster entries after this action.</p><button type="button" disabled={disabled||busy} onClick={()=>void run(true)}>Close reviewed group assignments</button></section>}
  {pending&&<button type="button" disabled={disabled||busy} onClick={()=>void run(true)}>Check or retry original closure</button>}{note&&<p role="status">{note}</p>}
 </details>;
}

type SeriesPlan={groupId:string;groupVersion:number;title:string;startDate:string;time:string;count:number;interval:number};
type SeriesOccurrence={date:string;time:string;issue:string|null};
function ChurchRecurringGroupMeetings({group,disabled,onChanged}:{group:IndustryRecord;disabled:boolean;onChanged:()=>void}){
 const [review,setReview]=useState<{plan:SeriesPlan;occurrences:SeriesOccurrence[]}|null>(null),[chosen,setChosen]=useState<string[]>([]);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[pending,setPending]=useState<(SeriesPlan&{requestId:string;dates:string[];confirmed:true})|null>(null);
 const lock=useRef(false);
 async function call<T>(path:string,body:unknown):Promise<T>{
   if(getActiveTenantId()!==group.tenantId)throw Error('Organization changed.');
   const response=await fetch('/api/modules/church-ops/industry-operations/small-group-schedule-changes/manager/series/'+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':group.tenantId,'Content-Type':'application/json'},body:JSON.stringify(body)});
   if(getActiveTenantId()!==group.tenantId||!response.headers.get('cache-control')?.includes('no-store'))throw Error('Could not verify this organization response.');
   const result=await response.json();if(!response.ok)throw new Failure(response.status,result.error??'Schedule action unconfirmed.');return result as T;
 }
 async function run(work:()=>Promise<void>){if(disabled||lock.current)return;lock.current=true;setBusy(true);setNotice('');try{await work();}catch(e){setNotice(e instanceof Error?e.message:'Schedule action unconfirmed.');}finally{lock.current=false;setBusy(false);}}
 function prepare(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget),plan={groupId:group.id,groupVersion:group.version,title:String(f.get('title')).trim(),startDate:String(f.get('date')),time:String(f.get('time')),count:Number(f.get('count')),interval:Number(f.get('interval'))};setReview(null);setChosen([]);
   void run(async()=>{const v=await call<{groupId:string;groupVersion:number;occurrences:SeriesOccurrence[]}>('review',plan);if(v.groupId!==plan.groupId||v.groupVersion!==plan.groupVersion||!Array.isArray(v.occurrences)||v.occurrences.length!==plan.count||v.occurrences.some((o,i)=>o.date!==new Date(Date.parse(plan.startDate+'T00:00:00Z')+i*plan.interval*7*86400000).toISOString().slice(0,10)||o.time!==plan.time))throw Error('The reviewed occurrence dates could not be verified.');setReview({plan,occurrences:v.occurrences});setChosen(v.occurrences.filter(o=>!o.issue).map(o=>o.date));});}
 function confirm(){const command=pending??(review&&review.plan.groupVersion===group.version&&chosen.length>=2?{...review.plan,requestId:crypto.randomUUID(),dates:chosen,confirmed:true as const}:null);if(!command)return;
   setPending(command);void run(async()=>{try{const r=await call<{requestId:string;groupId:string;meetings:{id:string;date:string;time:string;version:number}[]}>('confirm',command);if(r.requestId!==command.requestId||r.groupId!==command.groupId||!Array.isArray(r.meetings)||r.meetings.length!==command.dates.length||new Set(r.meetings.map(m=>m.id)).size!==command.dates.length||[...command.dates].sort().some((date,i)=>r.meetings[i]?.date!==date||r.meetings[i]?.time!==command.time||r.meetings[i]?.version!==1||!r.meetings[i]?.id))throw Error('Original series outcome unconfirmed. Retry only the same request.');setPending(null);setReview(null);setChosen([]);setNotice('Scheduled '+r.meetings.length+' separate native group meetings.');onChanged();}catch(e){if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setReview(null);}throw e;}});
 }
 return <details><summary>Schedule recurring group meetings</summary><p>Choose 2-12 local dates, then review each occurrence before creating separate planned meetings. No time zone or notification is inferred.</p>
 <form aria-label="Recurring group meeting plan" onSubmit={prepare} style={{display:'grid',gap:8,maxWidth:420}}><fieldset disabled={disabled||busy||!!pending} style={{display:'grid',gap:8,minWidth:0}}><label>Series title <input name="title" required maxLength={160}/></label><label>First date <input name="date" type="date" required/></label><label>Local time <input name="time" type="time" required/></label><label>Occurrences <input name="count" type="number" min={2} max={12} defaultValue={4} required/></label><label>Every <select name="interval" defaultValue="1">{[1,2,3,4].map(n=><option key={n} value={n}>{n} week{n===1?'':'s'}</option>)}</select></label><button type="submit">Review recurring meetings</button></fieldset></form>
 {review&&!pending&&<section aria-label="Reviewed meeting occurrences"><h5>{review.plan.title}</h5>{review.occurrences.map(o=><label key={o.date} style={{display:'block',minHeight:44}}><input type="checkbox" checked={chosen.includes(o.date)} disabled={disabled||busy||!!o.issue} onChange={e=>setChosen(prev=>e.target.checked?[...prev,o.date]:prev.filter(date=>date!==o.date))}/>{o.date} at {o.time} - {o.issue??'Available'}</label>)}<button type="button" disabled={disabled||busy||chosen.length<2||review.plan.groupVersion!==group.version} onClick={confirm}>Create {chosen.length} selected group meetings</button></section>}
 {pending&&<button type="button" disabled={disabled||busy} onClick={confirm}>Check or retry exact meeting series</button>}{notice&&<p role="status">{notice}</p>}</details>;
}
type EligibleRelease={id:string;version:number;name:string;approvedRequestId:string;approvedRequestVersion:number};
type RosterReleaseSnapshot={groupId:string;groupVersion:number;eligible:EligibleRelease[]};
type RosterReleaseCommand={groupId:string;groupVersion:number;memberId:string;memberVersion:number;approvedRequestId:string;
  approvedRequestVersion:number;reason:'member-request'|'assignment-ended';requestId:string;confirmed:true};
type RosterReleaseReceipt={id:string;memberId:string;formerMembershipVersion:number;releasedMembershipVersion:number;
  releasedAt:string;basis?:Pick<RosterReleaseCommand,'groupId'|'groupVersion'|'approvedRequestId'|'approvedRequestVersion'|'requestId'|'reason'>};
function matchesRosterRelease(receipt:RosterReleaseReceipt|undefined,command:RosterReleaseCommand):receipt is RosterReleaseReceipt {
  const basis=receipt?.basis;
  return !!basis&&typeof receipt.id==='string'&&!!receipt.id.trim()&&receipt.memberId===command.memberId&&
    receipt.formerMembershipVersion===command.memberVersion&&receipt.releasedMembershipVersion===command.memberVersion+1&&
    typeof receipt.releasedAt==='string'&&Number.isFinite(Date.parse(receipt.releasedAt))&&
    basis.groupId===command.groupId&&basis.groupVersion===command.groupVersion&&basis.approvedRequestId===command.approvedRequestId&&
    basis.approvedRequestVersion===command.approvedRequestVersion&&basis.requestId===command.requestId&&basis.reason===command.reason;
}
function GroupRosterRelease({tenant,group,disabled,onReleased,onReleaseBusy}:{tenant:string;group:Group;disabled:boolean;
  onReleased:(memberId:string)=>Promise<void>;onReleaseBusy:(busy:boolean)=>void}){
  const [roster,setRoster]=useState<RosterReleaseSnapshot|null>(null),[selected,setSelected]=useState('');
  const [pending,setPending]=useState<{command:RosterReleaseCommand;name:string}|null>(null);
  const [error,setError]=useState(''),[message,setMessage]=useState(''),[working,setWorking]=useState(false);
  const busy=useRef(false);
  async function run(action:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try{await action();}
    catch(e){setError(e instanceof Error?e.message:'Could not verify roster release.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function load(){
    const next=await api<RosterReleaseSnapshot>(tenant,'/'+group.id+'/roster-release');
    if(next.groupId!==group.id)throw new Error('The selected group changed.');
    setRoster(next);setSelected('');
  }
  function review(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const fields=new FormData(e.currentTarget),reason=fields.get('reason'),exact=roster?.eligible.find(row=>row.id===selected);
    if(!roster||!exact||(reason!=='member-request'&&reason!=='assignment-ended'))return;
    setPending({name:exact.name,command:{groupId:group.id,groupVersion:roster.groupVersion,memberId:exact.id,memberVersion:exact.version,
      approvedRequestId:exact.approvedRequestId,approvedRequestVersion:exact.approvedRequestVersion,requestId:crypto.randomUUID(),reason,confirmed:true}});
  }
  async function submit(){
    if(!pending)return;
    onReleaseBusy(true);
    try{
      const {receipt}=await api<{receipt?:RosterReleaseReceipt}>(tenant,'/roster-release',pending.command);
      if(!matchesRosterRelease(receipt,pending.command))
        throw new Error('The exact release could not be verified. Retry this same request.');
      setRoster(current=>current?{...current,eligible:current.eligible.filter(row=>row.id!==receipt.memberId)}:null);
      setPending(null);setSelected('');setMessage('Adult membership released · Receipt '+receipt.id);await onReleased(receipt.memberId);
    }catch(e){
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setRoster(null);}
      throw e;
    }finally{onReleaseBusy(false);}
  }
  return <details>
    <summary>End an approved adult membership</summary>
    <p>Ends active participation in this group now. Closed-meeting attendance remains as archived evidence without former names. No message is sent.</p>
    <button type="button" disabled={disabled||working||!!pending} onClick={()=>void run(load)}>Load release-eligible memberships</button>
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {roster?.eligible.length===0&&<p>No exact adult self-join approvals are available to release here. A coordinator can review older manually assigned entries.</p>}
    {roster&&roster.eligible.length>0&&!pending&&<form aria-label="Review exact adult membership release" onSubmit={review}>
      <label>Approved adult membership <select required value={selected} onChange={e=>setSelected(e.target.value)} style={{maxWidth:'100%'}}>
        <option value="">Choose an exact membership</option>{roster.eligible.map(row=><option key={row.id} value={row.id}>{row.name} · Membership v{row.version}</option>)}
      </select></label>
      <label>Recorded release reason <select name="reason" defaultValue="" required>
        <option value="">Choose a recorded reason</option><option value="member-request">Member requested release</option>
        <option value="assignment-ended">Group assignment ended</option>
      </select></label>
      <button type="submit" disabled={disabled||working||!selected}>Review membership release</button>
    </form>}
    {pending&&<section aria-label="Confirm exact adult membership release">
      <p>Release {pending.name} from this group only? Their existing membership, prior join approval and attendance records remain retained.</p>
      <button type="button" disabled={working||disabled} onClick={()=>void run(submit)}>{error?'Retry exact release':'Confirm membership release'}</button>
      {!error&&<button type="button" disabled={working} onClick={()=>setPending(null)}>Keep membership</button>}
    </section>}
  </details>;
}

export default function ChurchSmallGroupLeader() {
  const [tenant,setTenant]=useState(''),[groups,setGroups]=useState<Group[]|null>(null);
  const [selected,setSelected]=useState<Group|null>(null),[meetings,setMeetings]=useState<Meeting[]>([]),[view,setView]=useState<View|null>(null);
  const [error,setError]=useState(''),[receipt,setReceipt]=useState(''),[working,setWorking]=useState(false),[pending,setPending]=useState<Command|null>(null);
  const busy=useRef(false);
  const [releasing,setReleasing]=useState(false);
  const [rosterQuery,setRosterQuery]=useState(''),[attendanceFilter,setAttendanceFilter]=useState('all');
  const [meetingQuery,setMeetingQuery]=useState(''),[meetingFilter,setMeetingFilter]=useState<'all'|'planned'|'closed'|'cancelled'>('all');
  const attendanceSearch=useRef<HTMLInputElement>(null);
  const [rollChoices,setRollChoices]=useState<Record<string,RollCallEntry['state']>>({});
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setGroups(null);setSelected(null);setMeetings([]);setView(null);setPending(null);setReceipt('');
      setRosterQuery('');setAttendanceFilter('all');setRollChoices({});setMeetingQuery('');setMeetingFilter('all');
      setError('Organization changed. Load your groups again.');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[]);
  async function run(work:()=>Promise<void>) {
    if(busy.current)return;
    busy.current=true;setWorking(true);setError('');
    try {await work();}
    catch(e){setError(e instanceof Error?e.message:'Could not confirm this action.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function load() {
    setGroups(null);setSelected(null);setView(null);
    const active=getActiveTenantId();
    if(!active)throw new Error('Sign in and select an organization first.');
    const result=await api<{groups:Group[]}>(active,'');
    setTenant(active);setGroups(result.groups);
  }
  async function openGroup(group:Group) {
    setSelected(null);setView(null);setMeetingQuery('');setMeetingFilter('all');
    const result=await api<{group:Group;meetings:Meeting[]}>(tenant,'/'+group.id);
    setSelected(result.group);setMeetings(result.meetings);
  }
  async function openMeeting(groupId:string,meetingId:string) {
    setRollChoices({});
    if(view?.meeting.id!==meetingId){setRosterQuery('');setAttendanceFilter('all');}
    setView(null);
    setView(await api<View>(tenant,'/'+groupId+'/'+meetingId));
  }
  async function resumeAfterRelease(memberId:string){
    if(!selected||!view)return;
    const previous=view.meeting;
    setView(null);
    if(getActiveTenantId()!==tenant)return;
    try{
      const fresh=await api<View>(tenant,'/'+selected.id+'/'+previous.id);
      if(fresh.meeting.id!==previous.id||fresh.meeting.version<previous.version||fresh.members.some(member=>member.id===memberId))
        throw new Error('The refreshed meeting did not match the release.');
      setView(fresh);
    }catch{
      if(getActiveTenantId()===tenant)setError('Membership released. Reload this meeting to verify its current attendance.');
    }
  }
  function issue(action:Command) {
    setPending(action);setError('');
  }
  async function send() {
    if(!pending)return;
    const {action,...body}=pending;
    const rollAction=action==='roll-call'||action==='save-roll-call';
    const result=await api<{receiptId:string;groupId?:string;meetingId?:string;requestId?:string;meetingVersion?:number;resultVersion?:number;present?:number;absent?:number;unmarked?:number;memberId?:string;state?:string;reason?:string}>(
      tenant,rollAction?(action==='roll-call'?'/close-roll-call':'/save-roll-call'):'/record',rollAction?body:pending).catch(e=>{
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setView(null);throw e;}
      throw new Error('Could not verify the result. Retry this exact action before taking another.');
    });
    if(!result.receiptId||pending.action==='late-mark'&&(result.groupId!==pending.groupId||result.meetingId!==pending.meetingId||result.meetingVersion!==pending.meetingVersion||result.requestId!==pending.requestId||result.memberId!==pending.memberId||result.state!==pending.state||result.reason!==pending.reason)||(pending.action==='roll-call'||pending.action==='save-roll-call')&&(result.groupId!==pending.groupId||result.meetingId!==pending.meetingId||
      result.requestId!==pending.requestId||result.meetingVersion!==pending.meetingVersion||result.resultVersion!==pending.meetingVersion+(pending.action==='roll-call'?1:0)||
      (['present','absent','unmarked'] as const).some(state=>result[state]!==pending.entries.filter(entry=>entry.state===state).length)))
      throw new Error('Receipt not verified. Retry this exact action.');
    setPending(null);setReceipt('Recorded. Receipt '+result.receiptId);
    await openMeeting(pending.groupId,pending.meetingId);
  }
  const keys=selected&&view?{groupId:selected.id,meetingId:view.meeting.id,meetingVersion:view.meeting.version}:null;
  const byMember=new Map<string,Evidence[]>();
  for(const evidence of view?.history??[]){
    const existing=byMember.get(evidence.memberId);
    if(existing)existing.push(evidence);else byMember.set(evidence.memberId,[evidence]);
  }
  const roster=(view?.members??[]).map(member=>{
    const history=(byMember.get(member.id)??[]).sort((a,b)=>b.sequence-a.sequence);
    return {member,history,last:history[0]};
  });
  const rollEntries:RollCallEntry[]=roster.flatMap(({member,last})=>{
    const state=last?.state??rollChoices[member.id];return state?[{memberId:member.id,previousId:last?.id??null,state}]:[];
  });
  const observedEntries=rollEntries.filter(e=>e.previousId===null&&e.state!=='unmarked');
  const unmarked=roster.filter(row=>!row.last).length;
  const rosterTerms=rosterQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const displayed=roster.filter(({member,last})=>(attendanceFilter==='all'||(last?.state??'unmarked')===attendanceFilter)&&
    rosterTerms.every(term=>member.name.toLowerCase().includes(term)));
  const meetingTerms=meetingQuery.trim().normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().split(/\s+/).filter(Boolean);
  const orderedMeetings=[...meetings].sort((a,b)=>(a.date+' '+a.time).localeCompare(b.date+' '+b.time)||a.id.localeCompare(b.id));
  const matchedMeetings=orderedMeetings.filter(m=>(meetingFilter==='all'||m.status===meetingFilter)&&meetingTerms.every(term=>[m.title,m.date,m.time,m.status].join(' ').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().includes(term)));
  const deviceNow=new Date(),deviceDate=[deviceNow.getFullYear(),String(deviceNow.getMonth()+1).padStart(2,'0'),String(deviceNow.getDate()).padStart(2,'0')].join('-');
  const nextMeeting=orderedMeetings.find(m=>m.status==='planned'&&m.date>=deviceDate);
  const meetingActionsDisabled=working||releasing||!!pending||getActiveTenantId()!==tenant;

  return <main style={{maxWidth:'42rem',padding:'1rem',margin:'auto'}}>
    <h1>My assigned small groups</h1>
    <p><Link href="/church-small-groups/join">Request to join an adult small group</Link></p>
    <button type="button" disabled={working||releasing||!!pending} onClick={()=>void run(load)}>Load my groups</button>
    {error&&<p role="alert">{error}</p>}{receipt&&<p role="status">{receipt}</p>}
    {groups?.length===0&&<p>No groups are assigned to this account.</p>}
    {groups?.map(group=><button key={group.id} type="button" disabled={working||releasing||!!pending} onClick={()=>void run(()=>openGroup(group))}>{group.title}</button>)}
    {selected&&<section aria-label="Assigned group meetings">
      <h2>{selected.title}</h2>
      <ChurchGroupCancellationBatch key={tenant+selected.id+':cancel-batch'} tenant={tenant} groupId={selected.id} disabled={working||releasing||!!pending}/>
      <ChurchNewMeetingLeader key={tenant+selected.id+':new-meeting'} tenant={tenant} groupId={selected.id} disabled={working||releasing||!!pending} onRefresh={()=>void run(()=>openGroup(selected))}/>
        <ChurchSmallGroupJoinReview key={tenant+'-'+selected.id} tenantId={tenant} groupId={selected.id} disabled={working||releasing||!!pending}/>
      <GroupRosterRelease key={'release:'+tenant+':'+selected.id} tenant={tenant} group={selected} disabled={working||releasing||!!pending} onReleased={resumeAfterRelease} onReleaseBusy={setReleasing}/>
      <section aria-label="Find assigned group meetings" style={{display:'grid',gap:8,marginBlock:12,minWidth:0}}>
        {nextMeeting&&<><p style={{margin:0}}>Next planned: {nextMeeting.date} {nextMeeting.time} · {nextMeeting.title}</p><button type="button" disabled={meetingActionsDisabled} style={{minHeight:44,textAlign:'left'}} onClick={()=>void run(()=>openMeeting(selected.id,nextMeeting.id))}>Open next planned meeting</button></>}
        <small>Quick selection uses recorded meeting dates on or after your device date. It does not mark attendance or open a meeting automatically.</small>
        <label style={{display:'grid',gap:4}}>Find a meeting <input type="search" style={{minHeight:44,width:'100%',boxSizing:'border-box'}} value={meetingQuery} maxLength={100} disabled={meetingActionsDisabled} placeholder="Name, date or time" onChange={e=>setMeetingQuery(e.target.value)}/></label>
        <div aria-label="Meeting status filter" role="group" style={{display:'flex',flexWrap:'wrap',gap:6}}>
          {(['all','planned','closed','cancelled'] as const).map(status=><button key={status} type="button" style={{minHeight:44}} aria-pressed={meetingFilter===status} disabled={meetingActionsDisabled} onClick={()=>setMeetingFilter(status)}>{status==='all'?'All meetings':status==='planned'?'Planned':status==='closed'?'Closed':'Cancelled'}</button>)}
        </div>
        <p role="status">{matchedMeetings.length} matching assigned meeting{matchedMeetings.length===1?'':'s'}.</p>
        {matchedMeetings.map(meeting=><button key={meeting.id} type="button" aria-pressed={view?.meeting.id===meeting.id} style={{minHeight:44,textAlign:'left',whiteSpace:'normal'}} disabled={meetingActionsDisabled}
          onClick={()=>void run(()=>openMeeting(selected.id,meeting.id))}>{meeting.title} · {meeting.date} at {meeting.time}{meeting.status==='cancelled'?' · Cancelled':''}</button>)}
      </section>
    </section>}
    {view&&keys&&<section aria-label="Meeting attendance">
      <h2>{view.meeting.title} attendance</h2><p>{view.meeting.status==='cancelled'?'Meeting cancelled - no attendance can be recorded':view.meeting.status==='closed'?'Meeting closed':'Meeting open'}</p>
      <ChurchGroupScheduleChangeLeader key={tenant+':'+selected!.id+':'+view.meeting.id+':'+view.meeting.version} tenant={tenant} groupId={selected!.id} meeting={view.meeting} disabled={working||releasing||!!pending} onRefresh={()=>void run(async()=>{await openGroup(selected!);await openMeeting(selected!.id,view.meeting.id);})}/>
      {view.meeting.status==='planned'&&<ChurchGroupAvailabilityLeader key={tenant+':'+selected!.id+':'+view.meeting.id+':'+view.meeting.version} tenant={tenant} groupId={selected!.id} meeting={view.meeting} disabled={working||releasing||!!pending}/>}
      {view.meeting.status!=='cancelled'&&<ChurchGroupMeetingLeader tenantId={tenant} groupId={keys.groupId} meetingId={keys.meetingId} members={view.members}/>}
      {view.meeting.status==='planned'&&<details>
        <summary>Finish meeting roll call</summary>
        <p>Record observed adults as they arrive without closing the meeting, or finish the entire attendance sheet. Choose each unmarked adult's observed outcome; unobserved adults remain unmarked. Existing entries are retained; correct them individually below first.</p>
        <div style={{display:'grid',gap:8}}>
          {roster.map(({member,last})=><label key={member.id} style={{display:'grid',gap:4,overflowWrap:'anywhere'}}>
            {member.name} {last?<span>Recorded: {last.state}</span>:<select aria-label={'Roll call for '+member.name} style={{width:'100%',minHeight:44}} value={rollChoices[member.id]??''}
              disabled={working||releasing||!!pending} onChange={e=>setRollChoices(old=>({...old,[member.id]:e.target.value as RollCallEntry['state']}))}>
              <option value="" disabled>Choose observed outcome</option><option value="present">Observed present</option>
              <option value="absent">Confirmed absent</option><option value="unmarked">Leave unmarked (not confirmed)</option>
            </select>}
          </label>)}
          <p>{rollEntries.length} of {roster.length} adult entries reviewed.</p>
          <button type="button" style={{minHeight:44}} disabled={working||releasing||!!pending||observedEntries.length<2}
            onClick={()=>issue({...keys,requestId:crypto.randomUUID(),action:'save-roll-call',entries:observedEntries,confirmed:true})}>Review observed attendance and keep meeting open</button>
          <button type="button" style={{minHeight:44}} disabled={working||releasing||!!pending||rollEntries.length!==roster.length}
            onClick={()=>issue({...keys,requestId:crypto.randomUUID(),action:'roll-call',entries:rollEntries,confirmed:true})}>Review final roll call and close</button>
        </div>
      </details>}
      <div style={{display:'grid',gap:8}}>
        <label>Find adult on this meeting roster <input type="search" value={rosterQuery} ref={attendanceSearch} maxLength={80}
          onChange={event=>setRosterQuery(event.target.value)}/></label>
        <label>Attendance filter <select value={attendanceFilter} onChange={event=>setAttendanceFilter(event.target.value)}>
          <option value="all">All loaded attendees</option><option value="unmarked">Still unmarked</option>
          <option value="present">Present</option><option value="absent">Absent</option>
        </select></label>
        {(rosterQuery||attendanceFilter!=='all')&&<button type="button" onClick={()=>{
          setRosterQuery('');setAttendanceFilter('all');attendanceSearch.current?.focus();
        }}>Clear attendance filters</button>}
        {(roster.length===0||displayed.length===0)&&<p>{roster.length?'No loaded attendees match these filters.':'No adult roster entries are loaded for this meeting.'}</p>}
      </div>
      {displayed.map(({member,history,last})=>{
        return <article key={member.id} aria-label={member.name}>
          <h3>{member.name}</h3><p>{last?.state??'Not marked'}</p>
          {last?<><details><summary>Attendance changes</summary><ol>{history.map(row=><li key={row.id}>{row.state}{row.lateObservation?' · Late observation after original close':''}{row.reason?' · '+row.reason:''}</li>)}</ol></details>
            <form aria-label="Correct attendance" onSubmit={e=>{
              e.preventDefault();const values=new FormData(e.currentTarget);
              issue({...keys,requestId:crypto.randomUUID(),action:'correct',memberId:member.id,previousId:last.id,
                state:last.state==='present'?'absent':'present',reason:String(values.get('reason'))});
            }}>
              <label>Reason for correction (no sensitive details) <input name="reason" required minLength={3} maxLength={180}/></label>
              <button type="submit" disabled={working||releasing||!!pending}>Review correction to {last.state==='present'?'absent':'present'}</button>
            </form></>:view.meeting.status==='planned'&&(['present','absent'] as const).map(state=>
              <button key={state} type="button" disabled={working||releasing||!!pending} onClick={()=>issue({...keys,requestId:crypto.randomUUID(),
                action:'mark',memberId:member.id,state})}>Mark {state}</button>)}
          {!last&&view.meeting.status==='closed'&&view.lateObservationEligibleIds?.includes(member.id)&&<form aria-label={'Record late observation for '+member.name} onSubmit={e=>{
            e.preventDefault();const values=new FormData(e.currentTarget);const state=values.get('state'),reason=values.get('reason');
            if((state==='present'||state==='absent')&&(reason==='observed-outcome-omitted'||reason==='subsequently-confirmed-outcome')&&values.get('confirmed'))
              issue({...keys,requestId:crypto.randomUUID(),action:'late-mark',memberId:member.id,state,reason,confirmed:true});
          }}>
            <p>Explicitly unmarked at the original roll call. Record a verified late observation only; original closure totals remain unchanged.</p>
            <label>Observed outcome <select name="state" required><option value="">Choose</option><option value="present">Observed present</option><option value="absent">Confirmed absent</option></select></label>
            <label>Reason <select name="reason" required><option value="">Choose</option><option value="observed-outcome-omitted">Observed outcome omitted</option><option value="subsequently-confirmed-outcome">Outcome subsequently confirmed</option></select></label>
            <label><input type="checkbox" name="confirmed" required/> I verified this adult's actual outcome for the original meeting.</label>
            <button type="submit" disabled={working||releasing||!!pending}>Review late attendance observation</button>
          </form>}
        </article>;
      })}
      {!!view.releasedHistory?.length&&<details>
        <summary>Archived attendance for released memberships</summary>
        <p>Read-only evidence from this closed meeting. Former roster names and correction notes are not shown.</p>
        <ol>{view.releasedHistory.map(row=><li key={row.id}>Former membership {row.memberId.slice(0,8)} · {row.state} · Revision {row.sequence}</li>)}</ol>
      </details>}
      {view.meeting.status==='planned'&&<button type="button" disabled={working||releasing||!!pending}
        onClick={()=>issue({...keys,requestId:crypto.randomUUID(),action:'close'})}>Review meeting closure</button>}
    </section>}
    {pending&&<section aria-label="Review small group action">
      <p>{pending.action==='close'?'Unmarked attendance stays unmarked. Simple closure locks new marks.':pending.action==='correct'?'The original entry will remain in the correction history.':'Record attendance for the selected adult roster entry.'}</p>
      {pending.action==='late-mark'&&<p>Record a verified late observation for {roster.find(r=>r.member.id===pending.memberId)?.member.name??'the exact adult'} as {pending.state}. The original roll-call totals and original closure receipt remain unchanged.</p>}
      {pending.action==='roll-call'&&<p>{pending.entries.filter(e=>e.state==='present').length} present, {pending.entries.filter(e=>e.state==='absent').length} absent, {pending.entries.filter(e=>e.state==='unmarked').length} deliberately unmarked. Confirm to save new attendance and close this exact meeting together.</p>}
      {pending.action==='save-roll-call'&&<p>{pending.entries.filter(e=>e.state==='present').length} observed present, {pending.entries.filter(e=>e.state==='absent').length} confirmed absent. Save only those selected adults. The meeting remains open and unobserved adults stay unmarked.</p>}
      {pending.action==='close'&&view&&<p>{unmarked} of {roster.length} roster {roster.length===1?'entry':'entries'} {unmarked===1?'is':'are'} still unmarked.</p>}
      <button type="button" disabled={working} onClick={()=>void run(send)}>{error?'Retry exact action':'Confirm '+pending.action}</button>
      {!error&&<button type="button" disabled={working} onClick={()=>setPending(null)}>Go back</button>}
    </section>}
  </main>;
}
