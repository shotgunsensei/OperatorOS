'use client';
import {useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import type {IndustryRecord} from './useIndustryRecords';
const base='/api/modules/church-ops/industry-operations/roster-team-change';
type Plan={team:string;people:{id:string;version:number}[]};
type Review={facts:{team:string;people:{id:string;version:number;name:string;previousTeam:string}[]};digest:string};
type Command={plan:Plan;digest:string;requestId:string;confirmed:true};
class Refusal extends Error{constructor(readonly status:number,message:string){super(message);}}
async function send<T>(tenant:string,action:string,body:unknown):Promise<T>{
 if(getActiveTenantId()!==tenant)throw Error('Select the same organization again.');
 const response=await fetch(base+action,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await response.json();if(getActiveTenantId()!==tenant)throw Error('Organization changed.');
 if(!response.ok)throw new Refusal(response.status,data.error??'Roster change unavailable.');return data;
}
export default function ChurchRosterTeamChange({tenantId,roster,disabled,onChanged}:{tenantId:string;roster:IndustryRecord[];disabled:boolean;onChanged:()=>void}){
 const available=roster.filter(r=>r.tenantId===tenantId&&r.status==='active'),[selected,setSelected]=useState<string[]>([]),[team,setTeam]=useState(''),[review,setReview]=useState<Review|null>(null),[plan,setPlan]=useState<Plan|null>(null),[pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const gate=useRef(false),teams=[...new Set(available.map(r=>String(r.data.team)))].sort();
 async function run(fn:()=>Promise<void>){if(gate.current||disabled)return;gate.current=true;setBusy(true);setNote('');try{await fn();}catch(e){if(e instanceof Refusal&&[400,403,404,409].includes(e.status)){setReview(null);setPending(null);setPlan(null);}setNote(e instanceof Error?e.message:'Exact team change unconfirmed.');}finally{gate.current=false;setBusy(false);}}
 function clear(){setReview(null);setPlan(null);}
 async function preview(){clear();const p={team:team.trim(),people:available.filter(r=>selected.includes(r.id)).map(r=>({id:r.id,version:r.version}))};
   if(!p.people.length||p.people.length!==selected.length)return;
   const v=await send<Review>(tenantId,'/review',p);
   if(!v.facts?.team||v.facts.people?.length!==p.people.length||p.people.some(r=>!v.facts.people.some(x=>x.id===r.id&&x.version===r.version))||!/^[0-9a-f]{64}$/.test(v.digest))throw Error('Exact roster team review unavailable.');
   setPlan(p);setReview(v);
 }
 async function confirm(command:Command){const v=await send<{requestId:string;team:string;changes:{id:string;version:number;previousTeam:string}[]}>(tenantId,'/confirm',command);
   if(!review||v.requestId!==command.requestId||v.team!==review.facts.team||v.changes?.length!==review.facts.people.length||review.facts.people.some(r=>!v.changes.some(c=>c.id===r.id&&c.version===r.version+1&&c.previousTeam===r.previousTeam)))throw Error('Original team change unconfirmed. Retry only the same reviewed request.');
   setPending(null);clear();setSelected([]);setTeam('');setNote('Updated '+v.changes.length+' existing roster team labels. Existing assignments, qualifications, links and history are unchanged.');onChanged();
 }
 return <details style={{minWidth:0,overflowWrap:'anywhere'}}><summary>Move volunteers to a different roster team</summary>
 <p>Choose existing active adult roster entries. This changes only their team label; it does not merge people, assign shifts, grant access, update qualifications or send messages.</p>
 {!pending&&<><label>New team label <input list="existing-roster-teams" maxLength={90} value={team} disabled={disabled||busy} onChange={e=>{setTeam(e.target.value);clear();}}/></label><datalist id="existing-roster-teams">{teams.map(t=><option key={t} value={t}/>)}</datalist>
 <p>{selected.length} selected (up to 12).</p><div style={{maxHeight:320,overflowY:'auto'}}>{available.map(r=><label key={r.id} style={{display:'block'}}><input type="checkbox" checked={selected.includes(r.id)} disabled={disabled||busy||selected.length>=12&&!selected.includes(r.id)} onChange={e=>{setSelected(old=>e.target.checked?[...old,r.id]:old.filter(x=>x!==r.id));clear();}}/> {r.title} - {String(r.data.team)} ({r.id.slice(0,8)})</label>)}</div>
 <button type="button" disabled={disabled||busy||!team.trim()||!selected.length} onClick={()=>void run(preview)}>Review exact roster team changes</button></>}
 {review&&plan&&<section aria-label="Review roster team changes"><p>New team: {review.facts.team}</p><ul>{review.facts.people.map(r=><li key={r.id}>{r.name}: {r.previousTeam} to {review.facts.team}</li>)}</ul>
 {!pending&&<button type="button" disabled={disabled||busy} onClick={()=>{const c={plan,digest:review.digest,requestId:crypto.randomUUID(),confirmed:true as const};setPending(c);void run(()=>confirm(c));}}>Confirm reviewed roster team changes</button>}</section>}
 {pending&&<><button type="button" disabled={disabled||busy} onClick={()=>void run(()=>confirm(pending))}>Retry same roster team change</button><button type="button" disabled={busy} onClick={()=>{setPending(null);clear();onChanged();}}>Close uncertain action and reload</button></>}
 {note&&<p role="status">{note}</p>}</details>;
}
