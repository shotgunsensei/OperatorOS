'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
type Entry={title:string;trade:string;assigneeId:string;beforeEvidenceId:string;instructions:string};
type Input={location:string;items:Entry[]};
type Review={projectId:string;location:string;sha256:string;rows:(Entry&{proof:{reference:string;observed:string}})[]};
type Receipt={id:string;requestId:string;location:string;assigned:{id:string;title:string;version:number;location:string;trade:string;assigneeId:string;beforeEvidenceId:string}[]};
const blank=():Entry=>({title:'',trade:'',assigneeId:'',beforeEvidenceId:'',instructions:''});
export function ConstructionPunchWalkthrough({tenantId,projectId,team,evidence,disabled,onBusy,onRefresh}:{
  tenantId:string;projectId:string;team:{id:string;name:string}[];evidence:{id:string;title:string;data:Record<string,string|number|boolean|null>}[];
  disabled:boolean;onBusy:(busy:boolean)=>void;onRefresh:()=>Promise<void>;
}){
  const [opened,setOpened]=useState(false);
  const [location,setLocation]=useState(''),[rows,setRows]=useState<Entry[]>([blank(),blank()]);
  const [review,setReview]=useState<Review>(),[receipt,setReceipt]=useState<Receipt>(),[pending,setPending]=useState<{input:Input;requestId:string;expectedSha256:string}>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [lookup,setLookup]=useState('');
  const controller=useRef(new AbortController()),running=useRef(false);
  useEffect(()=>{const ctrl=new AbortController();controller.current=ctrl;return()=>ctrl.abort();},[]);
  const base='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/punch-list';
  const label=(id:string)=>team.find(t=>t.id===id)?.name??id;
  const edit=(ix:number,name:keyof Entry,value:string)=>{setRows(v=>v.map((r,i)=>i===ix?{...r,[name]:value}:r));setReview(undefined);setReceipt(undefined);};
  async function perform<T>(path:string,body?:unknown):Promise<T>{
    const signal=controller.current.signal;
    if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');
    const response=await fetch(base+path,{method:body?'POST':'GET',cache:'no-store',credentials:'include',signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenantId},...(body?{body:JSON.stringify(body)}:{})});
    const packet=await response.json();
    if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Organization changed. Reopen the job.');
    if(!response.ok)throw Object.assign(Error(packet.error??'Walkthrough request did not complete.'),{httpStatus:response.status});
    return packet;
  }
  async function run(fn:()=>Promise<void>){
    if(disabled||running.current)return;
    running.current=true;setBusy(true);onBusy(true);setError('');
    try{await fn();}catch(e){if(!controller.current.signal.aborted)setError(e instanceof Error?e.message:'Walkthrough could not be confirmed.');}
    finally{running.current=false;if(!controller.current.signal.aborted){setBusy(false);onBusy(false);}}
  }
  function prepare(e:FormEvent){e.preventDefault();void run(async()=>{
    const input={location:location.trim(),items:rows.map(r=>({...r,title:r.title.trim(),trade:r.trade.trim(),instructions:r.instructions.trim()}))};
    setReceipt(undefined);setReview(undefined);
    const result=await perform<{review:Review}>('/walkthrough-review',input);
    if(result.review.projectId!==projectId||result.review.location!==input.location||result.review.rows.length!==input.items.length||
      !input.items.every((item,i)=>Object.entries(item).every(([k,v])=>result.review.rows[i][k as keyof Entry]===v)))throw Error('Review did not match the exact room and issues.');
    setReview(result.review);
  });}
  function apply(){void run(async()=>{
    if(!review&&!pending)return;
    const command=pending??{input:{location:review!.location,items:review!.rows.map(({proof:_,...item})=>item)},requestId:crypto.randomUUID(),expectedSha256:review!.sha256};
    setPending(command);setLookup(command.requestId);
    let result:{receipt:Receipt};
    try{result=await perform<{receipt:Receipt}>('/walkthrough-apply',command);}
    catch(e){
      if(!pending&&[400,403,404,409].includes((e as {httpStatus?:number}).httpStatus??0)){setPending(undefined);setReview(undefined);throw e;}
      try{result=await perform<{receipt:Receipt}>('/walkthrough-receipts/'+command.requestId);}
      catch{throw e;}
    }
    if(result.receipt.requestId!==command.requestId||result.receipt.location!==command.input.location||result.receipt.assigned.length!==command.input.items.length||
      !command.input.items.every((item,i)=>result.receipt.assigned[i].title===item.title&&result.receipt.assigned[i].assigneeId===item.assigneeId&&result.receipt.assigned[i].beforeEvidenceId===item.beforeEvidenceId&&result.receipt.assigned[i].trade===item.trade))throw Error('Assignment receipt did not match the exact walkthrough.');
    await onRefresh();setReceipt(result.receipt);setPending(undefined);setReview(undefined);setRows([blank(),blank()]);
  });}
  const field={minHeight:44,width:'100%',boxSizing:'border-box' as const};
  return <div><button type="button" style={buttonStyles.secondary} aria-expanded={opened} disabled={busy} onClick={()=>setOpened(v=>!v)}>Assign a complete room walkthrough</button>
    {opened&&<section aria-label="Room walkthrough punch assignment" style={{display:'grid',gap:space.sm,maxWidth:'42rem'}}>
      <p>Record multiple issues in one room, give each distinct existing before-work proof and an eligible worker, then assign them all together. Every item remains a normal native punch task.</p>
      {error&&<p role="alert">{error}</p>}
      <form onSubmit={prepare} style={{display:'grid',gap:space.sm}}>
        <fieldset disabled={disabled||busy||!!pending} style={{display:'grid',gap:space.sm,minWidth:0,border:0,padding:0}}>
          <label>Walkthrough room or location<input required maxLength={180} style={field} value={location} onChange={e=>{setLocation(e.target.value);setReview(undefined);}}/></label>
          {rows.map((r,i)=><fieldset key={i} style={{display:'grid',gap:space.xs,minWidth:0}}><legend>Issue {i+1}</legend>
            <label>Issue title<input required minLength={2} maxLength={160} style={field} value={r.title} onChange={e=>edit(i,'title',e.target.value)}/></label>
            <label>Trade<input aria-label={'Issue '+(i+1)+' trade'} required maxLength={120} style={field} value={r.trade} onChange={e=>edit(i,'trade',e.target.value)}/></label>
            <label>Worker<select aria-label={'Issue '+(i+1)+' worker'} required style={field} value={r.assigneeId} onChange={e=>edit(i,'assigneeId',e.target.value)}><option value="">Choose worker</option>{team.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
            <label>Before-work evidence<select aria-label={'Issue '+(i+1)+' before-work evidence'} required style={field} value={r.beforeEvidenceId} onChange={e=>edit(i,'beforeEvidenceId',e.target.value)}><option value="">Choose proof</option>{evidence.map(ev=><option key={ev.id} value={ev.id} disabled={rows.some((other,j)=>j!==i&&other.beforeEvidenceId===ev.id)}>{ev.title} - {String(ev.data.reference)}</option>)}</select></label>
            <label>Work instructions<textarea required maxLength={750} style={field} value={r.instructions} onChange={e=>edit(i,'instructions',e.target.value)}/></label>
            {rows.length>2&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setRows(v=>v.filter((_,j)=>j!==i));setReview(undefined);}}>Remove issue {i+1}</button>}
          </fieldset>)}
          <button type="button" style={buttonStyles.secondary} disabled={rows.length>=20} onClick={()=>{setRows(v=>[...v,blank()]);setReview(undefined);}}>Add another issue</button>
          <button type="submit" style={buttonStyles.secondary}>Review room assignments</button>
        </fieldset>
      </form>
      {review&&<section aria-label="Reviewed room assignments"><h4>{review.location}: {review.rows.length} issues</h4>
        {review.rows.map((r,i)=><p key={i}><strong>{r.title}</strong> - {r.trade} / {label(r.assigneeId)}<br/>Before: {r.proof.reference} ({r.proof.observed})<br/>{r.instructions}</p>)}
      </section>}
      {(review||pending)&&<button type="button" disabled={busy||disabled} style={buttonStyles.primary} onClick={apply}>{pending?'Retry exact room assignment':'Assign all reviewed room issues'}</button>}
      {pending&&<p>Assignment is awaiting confirmation. Keep the same request ID: {pending.requestId}. Retrying does not create another set.</p>}
      <label>Recover assignment request ID<input style={field} value={lookup} onChange={e=>setLookup(e.target.value)} disabled={busy||!!pending}/></label>
      <button type="button" style={buttonStyles.secondary} disabled={busy||disabled||!!pending||!lookup.trim()} onClick={()=>void run(async()=>{const result=await perform<{receipt:Receipt}>('/walkthrough-receipts/'+encodeURIComponent(lookup.trim()));await onRefresh();setReceipt(result.receipt);})}>Load room assignment receipt</button>
      {receipt&&<section role="status"><strong>{receipt.assigned.length} native punch items assigned in {receipt.location}.</strong><p>Request ID: {receipt.requestId}</p>{receipt.assigned.map(r=><p key={r.id}><a href={'#construction-record-'+r.id}>{r.title}</a> - {label(r.assigneeId)}</p>)}</section>}
    </section>}
  </div>;
}
