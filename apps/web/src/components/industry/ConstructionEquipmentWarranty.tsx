'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {dueWarrantyDateReviews,isCurrentWarrantyDateReview,latestWarrantyEditions} from './construction-warranty-date-review';

type Packet={id:string;digest:string;serial:number;attestedAt:string;format:string};
type Edition={id:string;recordedAt:string;data:{assetTag:string;equipment:string;startsOn:string;endsOn:string;
  warrantyReference:string;reviewNote:string;edition:number;sourceId:string;sourceSerial:number;sourceAttestedAt:string;sourceSha256:string}};
const formStyle={display:'grid',gap:space.sm,maxWidth:'36rem'};
export function ConstructionEquipmentWarranty({tenantId,projectId,canWrite}:{tenantId:string;projectId:string;canWrite:boolean}){
  const [editions,setEditions]=useState<Edition[]>([]);
  const [packets,setPackets]=useState<Packet[]>([]);
  const [current,setCurrent]=useState<Edition>();
  const [ready,setReady]=useState(false);
  const [working,setWorking]=useState(false);
  const [feedback,setFeedback]=useState('');
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const request=useRef<{id:string;fingerprint:string}>();
  const busy=useRef(false);
  const sourceRequest=useRef<AbortController>();
  const [sourceReview,setSourceReview]=useState<{id:string;state:'checking'|'current'|'unavailable'}>();
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId);
  async function api<T>(path:string,options:RequestInit={}):Promise<T>{
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
    const response=await fetch(base+path,{...options,cache:'no-store',credentials:'include',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'}});
    const result=await response.json();
    if(getActiveTenantId()!==tenantId)throw new Error('Your organization changed. Reopen this job.');
    if(!response.ok)throw new Error(typeof result.error==='string'?result.error:'The equipment register could not be confirmed.');
    return result as T;
  }
  useEffect(()=>{
    const c=new AbortController();setReady(false);setError('');setSourceReview(undefined);
    void Promise.all([api<{editions:Edition[]}>('/equipment-warranty-register',{signal:c.signal}),
      api<{packets:Packet[]}>('/closeout-packets',{signal:c.signal})]).then(([records,sources])=>{
        if(!c.signal.aborted){setEditions(records.editions);setPackets(sources.packets.filter(p=>p.format==='operatoros-permit-closeout-v2'));setReady(true);}
      }).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'Equipment records did not load.');});
    return ()=>{c.abort();sourceRequest.current?.abort();};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tenantId,projectId,refresh]);
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!ready||busy.current||!canWrite)return;
    const form=e.currentTarget,f=new FormData(form),val=(name:string)=>String(f.get(name)??'').trim();
    const source=packets.find(p=>p.id===val('source'));
    if(!source)return;
    const payload={assetTag:current?.data.assetTag??val('assetTag'),equipment:val('equipment'),warrantyReference:val('reference'),
      startsOn:val('starts'),endsOn:val('ends'),sourceId:source.id,sourceSha256:source.digest,reviewNote:val('note'),
      expectedVersion:current?.data.edition??0};
    const fingerprint=JSON.stringify(payload);
    if(request.current?.fingerprint!==fingerprint)request.current={id:crypto.randomUUID(),fingerprint};
    sourceRequest.current?.abort();setSourceReview(undefined);
    busy.current=true;setWorking(true);setError('');setFeedback('');
    try{
      const saved=await api<{edition:Edition}>('/equipment-warranty-register',{method:'POST',body:JSON.stringify({...payload,requestId:request.current.id})});
      setEditions(prev=>[saved.edition,...prev.filter(item=>item.id!==saved.edition.id)]);setCurrent(undefined);form.reset();request.current=undefined;
      setFeedback('Recorded '+saved.edition.data.assetTag+' edition '+saved.edition.data.edition+'.');
    }catch(e){setError(e instanceof Error?e.message:'The review could not be confirmed. Retry the same details or reload.');}
    finally{busy.current=false;setWorking(false);}
  }
  const latest=latestWarrantyEditions(editions);
  const today=new Date().toISOString().slice(0,10);
  const due=dueWarrantyDateReviews(latest.values(),today);
  async function openDateReview(entry:Edition){
    if(!ready||working||getActiveTenantId()!==tenantId)return;
    sourceRequest.current?.abort();
    const ctrl=new AbortController();sourceRequest.current=ctrl;
    setSourceReview({id:entry.id,state:'checking'});
    document.getElementById('permit-equipment-date-'+entry.id)?.focus();
    try{
      const saved=await api<{state:string;version:number;digest:string}>('/closeout-packets/'+encodeURIComponent(entry.data.sourceId)+
        '/handoff?digest='+encodeURIComponent(entry.data.sourceSha256),{signal:ctrl.signal});
      const fresh=await api<{editions:Edition[]}>('/equipment-warranty-register',{signal:ctrl.signal});
      if(ctrl.signal.aborted)return;
      const confirmed=isCurrentWarrantyDateReview(entry,fresh.editions,saved);
      setEditions(fresh.editions);
      setSourceReview({id:entry.id,state:confirmed?'current':'unavailable'});
    }catch{if(!ctrl.signal.aborted)setSourceReview({id:entry.id,state:'unavailable'});}
  }
  return <section style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}}>
    <h3>Equipment warranty register</h3>
    <p>Record the calendar dates stated in the written warranty against an exact internally attested turnover packet. Dates are for reference only, not a coverage decision.</p>
    {error&&<p role="alert">{error}</p>}
    {feedback&&<p role="status">{feedback}</p>}
    <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>{setCurrent(undefined);setRefresh(n=>n+1);}}>Reload equipment history</button>
    {!ready&&!error&&<p>Loading equipment and attested turnover sources…</p>}
    {ready&&!packets.length&&<p>Attest a verified turnover manifest in Closeout before recording warranty dates.</p>}
    {ready&&canWrite&&packets.length>0&&<form key={current?.id??'new'} style={formStyle} onSubmit={e=>void submit(e)}>
      <h4>{current?'Correct '+current.data.assetTag+' after edition '+current.data.edition:'Register an equipment warranty'}</h4>
      <label>Asset tag <input name="assetTag" required maxLength={64} defaultValue={current?.data.assetTag} readOnly={!!current}/></label>
      <label>Equipment name <input name="equipment" required minLength={2} maxLength={160} defaultValue={current?.data.equipment}/></label>
      <label>Written warranty reference <input name="reference" required maxLength={160} defaultValue={current?.data.warrantyReference}/></label>
      <label>Stated warranty start <input name="starts" type="date" required defaultValue={current?.data.startsOn}/></label>
      <label>Stated warranty end <input name="ends" type="date" required defaultValue={current?.data.endsOn}/></label>
      <label>Attested turnover packet <select name="source" required defaultValue={current?.data.sourceId??''}>
        <option value="">Select the exact version</option>{packets.map(p=><option key={p.id} value={p.id}>Version {p.serial} · {p.attestedAt}</option>)}</select></label>
      <label>{current?'Correction reason':'Manager review note'} <textarea name="note" required minLength={4} maxLength={750}/></label>
      <label><input type="checkbox" required/> I reviewed the written terms and the selected turnover packet. This is not a claim approval.</label>
      <button style={buttonStyles.primary} disabled={working}>{current?'Record corrected edition':'Record reviewed dates'}</button>
      {current&&<button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setCurrent(undefined)}>Cancel correction</button>}
    </form>}
    {ready&&due.length>0&&<section aria-label="Upcoming stated end dates">
      <h4>Stated end dates in the next 30 days (UTC)</h4>
      <p>Review the recorded asset date and its exact turnover source. This does not determine coverage or send a notice.</p>
      <ul>{due.map(entry=><li key={entry.id}>
        <button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>void openDateReview(entry)}>
          Review {entry.data.assetTag} · {entry.data.endsOn}
        </button>
      </li>)}</ul>
    </section>}
    {ready&&sourceReview?.state==='unavailable'&&<p role="status">This exact asset edition or its current turnover source could not be confirmed. Review the equipment history before relying on the recorded date.</p>}
    {ready&&latest.size===0&&<p>No equipment warranty dates recorded for this job.</p>}
    {ready&&[...latest.values()].map(entry=><article key={entry.data.assetTag}>
      <h4 id={'permit-equipment-date-'+entry.id} tabIndex={-1}>{entry.data.assetTag} · {entry.data.equipment}</h4>
      {sourceReview?.id===entry.id&&sourceReview.state==='checking'&&<p role="status">Checking the recorded date and exact turnover version…</p>}
      {sourceReview?.id===entry.id&&sourceReview.state==='current'&&<p role="status">
        Turnover version {entry.data.sourceSerial} verified for asset edition {entry.data.edition}. Written date source: {entry.data.warrantyReference}.
      </p>}
      <p>Stated dates {entry.data.startsOn} to {entry.data.endsOn} · Edition {entry.data.edition}</p>
      {canWrite&&<button type="button" style={buttonStyles.secondary} disabled={working} onClick={()=>setCurrent(entry)}>Correct {entry.data.assetTag}</button>}
      <details><summary>Reviewed editions for {entry.data.assetTag}</summary>
        <ol>{editions.filter(e=>e.data.assetTag===entry.data.assetTag).sort((a,b)=>b.data.edition-a.data.edition).map(e=><li key={e.id}>
          Edition {e.data.edition} · {e.data.equipment} · {e.data.startsOn} through {e.data.endsOn}. Reviewed at {e.recordedAt}. Written warranty: {e.data.warrantyReference}.
          Turnover version {e.data.sourceSerial} attested {e.data.sourceAttestedAt}, SHA-256 {e.data.sourceSha256}. {e.data.reviewNote}
        </li>)}</ol>
      </details>
    </article>)}
  </section>;
}
