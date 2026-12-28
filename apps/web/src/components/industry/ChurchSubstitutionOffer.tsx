'use client';
import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';

const base='/api/modules/church-ops/industry-operations/volunteer-self/substitution-offers';
async function api<T>(tenant:string,path:string,payload?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenant)throw Error('Select this organization again.');
  const res=await fetch(base+path,{method:payload?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenant,...(payload?{'Content-Type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  const body=await res.json();
  if(getActiveTenantId()!==tenant)throw Error('Organization changed. Reload before continuing.');
  if(!res.ok)throw Error(typeof body.error==='string'?body.error:'The private offer could not be verified.');
  return body as T;
}
type Offer={id:string;version:number;status:'offered'|'available'};
type ManagerOffer=Offer&{candidate:string};
type OwnOffer=Offer&{role:string;service:string;date:string;time:string;zone:string};

export function ManagerSubstitutionOffer({tenantId,slot,service,roster,disabled,arrivalLocked=false,reload}:{
  tenantId:string;slot:IndustryRecord;service:IndustryRecord;roster:readonly IndustryRecord[];disabled:boolean;arrivalLocked?:boolean;reload:()=>void;
}){
  const [loaded,setLoaded]=useState(false),[offer,setOffer]=useState<ManagerOffer|null>(null),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [pending,setPending]=useState(false),gate=useRef(false);
  async function load(){
    setOffer((await api<{offer:ManagerOffer|null}>(tenantId,'/manage/'+encodeURIComponent(slot.id))).offer);
    setLoaded(true);
  }
  async function run(action:()=>Promise<void>){
    if(gate.current||disabled)return;
    gate.current=true;setPending(true);setMessage('');setError('');
    try{await action();}catch(e){setError(e instanceof Error?e.message:'The request could not be confirmed.');}
    finally{gate.current=false;setPending(false);}
  }
  function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=new FormData(event.currentTarget),candidate=roster.find(row=>row.id===form.get('person'));
    if(arrivalLocked||!candidate||form.get('adult')!=='on')return;
    void run(async()=>{
      await api(tenantId,'/offer',{coverageId:slot.id,coverageVersion:slot.version,serviceVersion:service.version,
        candidateId:candidate.id,candidateVersion:candidate.version,verifiedAdult:true});
      await load();setMessage('Offer saved privately. Nothing was sent or reassigned.');
    });
  }
  const decide=(action:'assign'|'withdraw')=>void run(async()=>{
    if(!offer||(arrivalLocked&&action==='assign'))return;
    await api(tenantId,'/manage',{offerId:offer.id,offerVersion:offer.version,action});
    if(action==='assign'){setOffer(null);setLoaded(false);reload();}
    else {await load();setMessage('Private offer withdrawn. Original assignment unchanged.');}
  });
  return <details>
    <summary>Check a substitute before replacing</summary>
    <p>Ask one linked adult whether they are available. The existing duty stays assigned until you explicitly assign an available substitute. Nothing is sent.</p>
    <button type="button" disabled={pending||disabled} onClick={()=>void run(load)}>Load current substitution offer</button>
    {arrivalLocked&&<p>Arrival already recorded. Existing offers may be withdrawn, but a routine offer cannot replace this adult.</p>}
    {loaded&&!offer&&!arrivalLocked&&<form onSubmit={create} aria-label="Offer private substitution">
      <label>Replacement volunteer <select name="person" required defaultValue="">
        <option value="">Choose an adult roster volunteer</option>
        {roster.filter(row=>row.id!==slot.data.volunteerId).map(row=><option key={row.id} value={row.id}>{row.title}</option>)}
      </select></label>
      <label><input type="checkbox" name="adult" required/>I verified this is an adult volunteer</label>
      <button type="submit" disabled={pending||disabled}>Post private substitution offer</button>
    </form>}
    {offer&&<section aria-label="Current substitution offer">
      <p>{offer.candidate} · {offer.status==='available'?'Reported available':'Waiting for a private response'}</p>
      {offer.status==='available'&&!arrivalLocked&&<button type="button" disabled={pending||disabled} onClick={()=>decide('assign')}>Assign available substitute</button>}
      <button type="button" disabled={pending||disabled} onClick={()=>decide('withdraw')}>Withdraw substitution offer</button>
      {offer.status==='available'&&<p>The substitute must still confirm the actual assignment in their own account.</p>}
    </section>}
    {error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
  </details>;
}
export function MySubstitutionOffers({disabled}:{disabled:boolean}){
  const [loaded,setLoaded]=useState(false),[scope,setScope]=useState(''),[offers,setOffers]=useState<OwnOffer[]>([]);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState('');
  const gate=useRef(false);
  useEffect(()=>{
    const listener=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      setOffers([]);setLoaded(false);setScope('');setStatus('');setError('');
    };
    window.addEventListener('storage',listener);
    return ()=>window.removeEventListener('storage',listener);
  },[]);
  async function run(work:()=>Promise<void>){
    if(gate.current||disabled)return;
    gate.current=true;setWorking(true);setError('');setStatus('');
    try{await work();}catch(e){setOffers([]);setLoaded(false);setError(e instanceof Error?e.message:'The substitution could not be verified.');}
    finally{gate.current=false;setWorking(false);}
  }
  async function load(tenant:string) {
    const {offers:rows}=await api<{offers:OwnOffer[]}>(tenant,'');
    setScope(tenant);setOffers(rows);setLoaded(true);
  }
  const respond=(offer:OwnOffer,decision:'available'|'decline'|'withdraw-availability')=>void run(async()=>{
    await api(scope,'/respond',{offerId:offer.id,offerVersion:offer.version,decision});await load(scope);
    setStatus(decision==='available'?'Availability recorded. No assignment changed.':decision==='decline'?'Private offer declined.':
      'Availability withdrawn. The existing assignment did not change.');
  });
  return <details><summary>My private substitution offers</summary>
    <p>A private response tells the manager whether you are available. It does not replace anyone or confirm a duty.</p>
    <button type="button" disabled={working||disabled} onClick={()=>void run(async()=>{
      const tenant=getActiveTenantId();if(!tenant)throw Error('Sign in and select your organization first.');await load(tenant);
    })}>Load my substitution offers</button>
    {loaded&&offers.length===0&&<p>No current substitution offers.</p>}
    {offers.map(offer=><article key={offer.id}>
      <h2>{offer.service}: {offer.role}</h2><p>{offer.date} · {offer.time} · {offer.zone}</p>
      {offer.status==='available'?<>
        <p>Availability recorded. You can withdraw it until a manager assigns the duty.</p>
        <button type="button" disabled={working||disabled} onClick={()=>respond(offer,'withdraw-availability')}>Withdraw my substitution availability</button>
      </>:(['available','decline'] as const).map(decision=><button type="button"
        key={decision} disabled={working||disabled} onClick={()=>respond(offer,decision)}>{decision==='available'?'I am available for this substitution':'Decline substitution offer'}</button>)}
    </article>)}
    {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
  </details>;
}
