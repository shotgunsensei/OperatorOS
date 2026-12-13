'use client';
import Link from 'next/link';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import { ChurchSmallGroupJoinReview } from './ChurchSmallGroupJoin';
import type { IndustryRecord,useIndustryRecords } from './useIndustryRecords';

type W=ReturnType<typeof useIndustryRecords>;
const base='/api/modules/church-ops/industry-operations/small-groups';
type Group={id:string;title:string};
type Meeting=Group&{date:string;time:string;status:string;version:number};
type Member={id:string;name:string};
type Evidence={id:string;memberId:string;state:'present'|'absent';previousId:string|null;reason:string;sequence:number};
type View={meeting:Meeting;members:Member[];history:Evidence[]};
type Command={groupId:string;meetingId:string;meetingVersion:number;requestId:string}&(
  {action:'close'}|{action:'mark';memberId:string;state:'present'|'absent'}|
  {action:'correct';memberId:string;state:'present'|'absent';previousId:string;reason:string}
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
export function ChurchSmallGroupCoordinator({records,disabled,create,update,run}:{
  records:IndustryRecord[];disabled:boolean;create:W['create'];update:W['update'];run:(action:()=>Promise<unknown>,success?:()=>void)=>Promise<unknown>;
}) {
  const groups=records.filter(row=>row.kind==='church_small_group');
  const people=records.filter(row=>row.kind==='volunteer');
  const submit=(event:FormEvent<HTMLFormElement>,kind:string,status:string,title:(f:FormData)=>string,data:(f:FormData)=>Record<string,string>)=>{
    event.preventDefault();if(disabled)return;
    const form=event.currentTarget,fields=new FormData(form);
    void run(()=>create({kind,status,title:title(fields),data:data(fields)}),()=>form.reset());
  };
  return <details>
    <summary>Adult small group coordination</summary>
    <p>Assign an existing adult group leader by the exact ID of their organization account. Only that leader can run their group meetings; this does not grant full Church Ops access.</p>
    <Link href="/church-small-groups">My assigned small groups</Link>
    <form aria-label="Create adult small group" onSubmit={e=>submit(e,'church_small_group','active',f=>String(f.get('title')),
      f=>({leaderUserId:String(f.get('leader')).trim()}))}>
      <label>Group name <input name="title" required maxLength={160}/></label>
      <label>Existing leader account ID <input name="leader" required maxLength={36}/></label>
      <button type="submit" disabled={disabled}>Create group</button>
    </form>
    {groups.map(group=><article key={group.id} aria-label={group.title}>
      <h4>{group.title}</h4><p>Leader account {String(group.data.leaderUserId)} · {group.status}</p>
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
        {records.filter(row=>row.kind==='church_small_group_member'&&row.data.groupId===group.id&&row.status==='assigned').map(row=>
          <p key={row.id}>{people.find(person=>person.id===row.data.volunteerId)?.title??'Adult roster entry'}{' '}
            <button type="button" disabled={disabled} onClick={()=>void run(()=>update(row,{status:'removed'}))}>Remove from group</button></p>)}
        <form aria-label="Schedule group meeting" onSubmit={e=>submit(e,'church_group_meeting','planned',f=>String(f.get('title')),
          f=>({groupId:group.id,date:String(f.get('date')),time:String(f.get('time'))}))}>
          <label>Meeting title <input name="title" required maxLength={160}/></label>
          <label>Date <input name="date" type="date" required/></label><label>Local time <input name="time" type="time" required/></label>
          <button type="submit" disabled={disabled}>Schedule meeting</button>
        </form>
      </>}
    </article>)}
  </details>;
}
export default function ChurchSmallGroupLeader() {
  const [tenant,setTenant]=useState(''),[groups,setGroups]=useState<Group[]|null>(null);
  const [selected,setSelected]=useState<Group|null>(null),[meetings,setMeetings]=useState<Meeting[]>([]),[view,setView]=useState<View|null>(null);
  const [error,setError]=useState(''),[receipt,setReceipt]=useState(''),[working,setWorking]=useState(false),[pending,setPending]=useState<Command|null>(null);
  const busy=useRef(false);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setTenant('');setGroups(null);setSelected(null);setMeetings([]);setView(null);setPending(null);setReceipt('');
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
    setSelected(null);setView(null);
    const result=await api<{group:Group;meetings:Meeting[]}>(tenant,'/'+group.id);
    setSelected(result.group);setMeetings(result.meetings);
  }
  async function openMeeting(groupId:string,meetingId:string) {
    setView(null);
    setView(await api<View>(tenant,'/'+groupId+'/'+meetingId));
  }
  function issue(action:Command) {
    setPending(action);setError('');
  }
  async function send() {
    if(!pending)return;
    const result=await api<{receiptId:string}>(tenant,'/record',pending).catch(e=>{
      if(e instanceof Failure&&[400,403,404,409].includes(e.status)){setPending(null);setView(null);throw e;}
      throw new Error('Could not verify the result. Retry this exact action before taking another.');
    });
    if(!result.receiptId)throw new Error('Receipt not verified. Retry this exact action.');
    setPending(null);setReceipt('Recorded. Receipt '+result.receiptId);
    await openMeeting(pending.groupId,pending.meetingId);
  }
  const keys=selected&&view?{groupId:selected.id,meetingId:view.meeting.id,meetingVersion:view.meeting.version}:null;
  return <main style={{maxWidth:'42rem',padding:'1rem',margin:'auto'}}>
    <h1>My assigned small groups</h1>
    <p><Link href="/church-small-groups/join">Request to join an adult small group</Link></p>
    <button type="button" disabled={working||!!pending} onClick={()=>void run(load)}>Load my groups</button>
    {error&&<p role="alert">{error}</p>}{receipt&&<p role="status">{receipt}</p>}
    {groups?.length===0&&<p>No groups are assigned to this account.</p>}
    {groups?.map(group=><button key={group.id} type="button" disabled={working||!!pending} onClick={()=>void run(()=>openGroup(group))}>{group.title}</button>)}
    {selected&&<section aria-label="Assigned group meetings">
      <h2>{selected.title}</h2>
      <ChurchSmallGroupJoinReview key={tenant+'-'+selected.id} tenantId={tenant} groupId={selected.id} disabled={working||!!pending}/>
      {meetings.map(meeting=><button key={meeting.id} type="button" disabled={working||!!pending}
        onClick={()=>void run(()=>openMeeting(selected.id,meeting.id))}>{meeting.title} · {meeting.date} at {meeting.time}</button>)}
    </section>}
    {view&&keys&&<section aria-label="Meeting attendance">
      <h2>{view.meeting.title} attendance</h2><p>{view.meeting.status==='closed'?'Meeting closed':'Meeting open'}</p>
      {view.members.map(member=>{
        const history=view.history.filter(row=>row.memberId===member.id).sort((a,b)=>b.sequence-a.sequence);
        const last=history[0];
        return <article key={member.id} aria-label={member.name}>
          <h3>{member.name}</h3><p>{last?.state??'Not marked'}</p>
          {last?<><details><summary>Attendance changes</summary><ol>{history.map(row=><li key={row.id}>{row.state}{row.reason?' · '+row.reason:''}</li>)}</ol></details>
            <form aria-label="Correct attendance" onSubmit={e=>{
              e.preventDefault();const values=new FormData(e.currentTarget);
              issue({...keys,requestId:crypto.randomUUID(),action:'correct',memberId:member.id,previousId:last.id,
                state:last.state==='present'?'absent':'present',reason:String(values.get('reason'))});
            }}>
              <label>Reason for correction (no sensitive details) <input name="reason" required minLength={3} maxLength={180}/></label>
              <button type="submit" disabled={working||!!pending}>Review correction to {last.state==='present'?'absent':'present'}</button>
            </form></>:view.meeting.status==='planned'&&(['present','absent'] as const).map(state=>
              <button key={state} type="button" disabled={working||!!pending} onClick={()=>issue({...keys,requestId:crypto.randomUUID(),
                action:'mark',memberId:member.id,state})}>Mark {state}</button>)}
        </article>;
      })}
      {view.meeting.status==='planned'&&<button type="button" disabled={working||!!pending}
        onClick={()=>issue({...keys,requestId:crypto.randomUUID(),action:'close'})}>Review meeting closure</button>}
    </section>}
    {pending&&<section aria-label="Review small group action">
      <p>{pending.action==='close'?'Unmarked attendance stays unmarked. Closing locks new marks.':pending.action==='correct'?'The original entry will remain in the correction history.':'Record attendance for the selected adult roster entry.'}</p>
      <button type="button" disabled={working} onClick={()=>void run(send)}>{error?'Retry exact action':'Confirm '+pending.action}</button>
      {!error&&<button type="button" disabled={working} onClick={()=>setPending(null)}>Go back</button>}
    </section>}
  </main>;
}
