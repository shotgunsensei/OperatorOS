'use client';

import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';

type Block={id:string;version:number;from:string;through:string;canWithdraw:boolean;canReplace?:boolean};
type Impact={id:string;title:string;service:string;date:string;status:string};
type Review={from:string;through:string;digest:string;conflicts:Impact[];requestId:string};
type Withdrawal={row:Block;requestId:string};
type WithdrawalBatch={requestId:string;confirmed:true;entries:{blockId:string;expectedVersion:number;from:string;through:string}[]};
type Receipt={id:string;action:'block'|'withdraw';blockId:string;blockVersion:number};
const base='/api/modules/church-ops/industry-operations/volunteer-self/availability';
export default function ChurchSelfAvailability({disabled}:{disabled:boolean}){
  const [blocks,setBlocks]=useState<Block[]|null>(null),[review,setReview]=useState<Review|null>(null);
  const [withdrawal,setWithdrawal]=useState<Withdrawal|null>(null),[checked,setChecked]=useState(false);
  const [batchOpen,setBatchOpen]=useState(false);
  const [withdrawOpen,setWithdrawOpen]=useState(false),[withdrawSelected,setWithdrawSelected]=useState<string[]>([]),[withdrawPending,setWithdrawPending]=useState<WithdrawalBatch|null>(null);
  function clearWithdrawBatch(){setWithdrawOpen(false);setWithdrawSelected([]);setWithdrawPending(null);}
  const [replacement,setReplacement]=useState<Block|null>(null);
  const [replacementReview,setReplacementReview]=useState<{facts:{blockId:string;expectedVersion:number;oldFrom:string;oldThrough:string;from:string;through:string;conflicts:Impact[]};digest:string}|null>(null);
  const [replacementCommand,setReplacementCommand]=useState<{blockId:string;expectedVersion:number;from:string;through:string;digest:string;requestId:string;confirmed:true}|null>(null);
  const [replacementChecked,setReplacementChecked]=useState(false);
  function clearReplacement(){setReplacement(null);setReplacementReview(null);setReplacementCommand(null);setReplacementChecked(false);}
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const busy=useRef(false),scope=useRef<string|null>(null);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      scope.current=null;setBlocks(null);setReview(null);setWithdrawal(null);setBatchOpen(false);clearWithdrawBatch();clearReplacement();setNotice('');setError('');
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[]);
  async function api<T>(path:string,body?:unknown){
    const tenant=getActiveTenantId();
    if(!tenant||tenant!==scope.current)throw new Error('Load your availability for the currently selected organization first.');
    const result=await fetch(base+path,{method:body?'POST':'GET',cache:'no-store',credentials:'same-origin',redirect:'error',
      headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Load your availability again.');
    const data=await result.json();
    if(scope.current!==tenant||getActiveTenantId()!==tenant)throw new Error('Organization changed. Load your availability again.');
    if(!result.ok)throw new Error(typeof data.error==='string'?data.error:'Availability could not be verified.');
    return data as T;
  }
  async function run(work:()=>Promise<void>){
    if(disabled||busy.current)return;
    busy.current=true;setWorking(true);setError('');setNotice('');
    try{await work();}
    catch(e){setError(e instanceof Error?e.message:'Availability could not be verified.');}
    finally{busy.current=false;setWorking(false);}
  }
  async function readBlocks(){const result=await api<{blocks:Block[]}>('');
    if(!Array.isArray(result.blocks))throw new Error('Active date blocks could not be verified.');
    return result.blocks;
  }
  async function fetchBlocks(){setBlocks(await readBlocks());}
  function prepare(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const values=new FormData(e.currentTarget),from=String(values.get('from')),through=String(values.get('through'));
    setReview(null);setChecked(false);
    void run(async()=>{const preview=await api<{digest:string;conflicts:Impact[]}>('/review',{from,through});
      setReview({from,through,requestId:crypto.randomUUID(),...preview});});
  }
  async function commit(){
    if(!review||!checked)return;
    const {from,through,digest,requestId}=review;
    const {receipt}=await api<{receipt:Receipt}>('/block',{from,through,digest,requestId,confirmed:true});
    const current=await readBlocks();
    if(!receipt?.id||receipt.action!=='block'||!current.some(row=>row.id===receipt.blockId&&
      row.version===receipt.blockVersion&&row.from===from&&row.through===through&&row.canWithdraw===true))
      throw new Error('Could not verify the exact saved date block. Retry this same request or reload your active dates.');
    setBlocks(current);setReview(null);setChecked(false);setNotice('Unavailable dates saved · Receipt '+receipt.id);
  }
  async function withdraw(){
    if(!withdrawal)return;
    const {receipt}=await api<{receipt:Receipt}>('/withdraw',{blockId:withdrawal.row.id,expectedVersion:withdrawal.row.version,
      requestId:withdrawal.requestId,confirmed:true});
    if(!receipt?.id||receipt.action!=='withdraw'||receipt.blockId!==withdrawal.row.id||receipt.blockVersion!==withdrawal.row.version+1)
      throw new Error('Could not verify the exact withdrawal. Retry this same request or reload your active dates.');
    const current=await readBlocks();
    if(current.some(row=>row.id===withdrawal.row.id))throw new Error('Could not verify the exact withdrawal. Reload your active dates.');
    setBlocks(current);setWithdrawal(null);setNotice('My date block withdrawn · Receipt '+receipt.id);
  }
  async function saveWithdrawalBatch(command:WithdrawalBatch){
    const r=await api<{requestId:string;entries:(WithdrawalBatch['entries'][number]&{blockVersion:number;receiptId:string})[]}>('/withdraw-batch',command);
    if(r.requestId!==command.requestId||!Array.isArray(r.entries)||r.entries.length!==command.entries.length||
      command.entries.some(e=>!r.entries.some(v=>v.blockId===e.blockId&&v.expectedVersion===e.expectedVersion&&v.from===e.from&&v.through===e.through&&v.blockVersion===e.expectedVersion+1&&v.receiptId)))throw Error('Exact withdrawal batch not verified. Retry the same request.');
    const current=await readBlocks();
    if(current.some(b=>command.entries.some(e=>e.blockId===b.id)))throw Error('One original block is still active. Reload and verify the original request.');
    setBlocks(current);clearWithdrawBatch();setNotice('Withdrawn '+command.entries.length+' individually selected date blocks. Existing assignments are unchanged.');
  }
  function confirmWithdrawalBatch(){
    if(!blocks||disabled||working||withdrawPending||withdrawSelected.length<2)return;
    const command:WithdrawalBatch={requestId:crypto.randomUUID(),confirmed:true,entries:blocks.filter(b=>b.canReplace&&withdrawSelected.includes(b.id)).map(b=>({blockId:b.id,expectedVersion:b.version,from:b.from,through:b.through}))};
    if(command.entries.length!==withdrawSelected.length||command.entries.length>12)return;
    setWithdrawPending(command);void run(()=>saveWithdrawalBatch(command));
  }
  return <details>
    <summary>My private unavailable dates</summary>
    <p>Date ranges include both days. Recording dates does not cancel any existing assignment and does not send a message.</p>
    <button type="button" disabled={disabled||working||batchOpen||withdrawOpen||!!replacement} onClick={()=>void run(async()=>{
      scope.current=getActiveTenantId()??null;clearReplacement();setBlocks(null);setReview(null);setWithdrawal(null);setChecked(false);await fetchBlocks();
    })}>Load my unavailable dates</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {blocks&&<>
      <ul aria-label="My active date blocks">{blocks.map(block=><li key={block.id}>
        {block.from} through {block.through}{' · '}{block.canWithdraw?
          <button type="button" disabled={disabled||working||!!review||!!withdrawal||batchOpen||withdrawOpen||!!replacement} onClick={()=>setWithdrawal({row:block,requestId:crypto.randomUUID()})}>
            Review withdrawal of my block</button>:'Managed by your roster coordinator'}
        {block.canReplace&&<button type="button" disabled={disabled||working||!!review||!!withdrawal||batchOpen||withdrawOpen||!!replacement} onClick={()=>{clearReplacement();setReplacement(block);}}>Change my exact unavailable dates</button>}
      </li>)}</ul>
      {blocks.length===0&&<p>No active date blocks are recorded for you.</p>}
      {!review&&!withdrawal&&!batchOpen&&!replacement&&blocks.filter(b=>b.canReplace).length>=2&&!withdrawOpen&&
        <button type="button" disabled={disabled||working} onClick={()=>setWithdrawOpen(true)}>Review several of my unavailable date blocks</button>}
      {withdrawOpen&&<section aria-label="Withdraw several private date blocks" style={{display:'grid',gap:8,minWidth:0}}>
        <p>Changed availability? Select 2 to 12 dates you originally recorded with your current account. No coordinator-owned block, existing assignment or qualification is changed.</p>
        {!withdrawPending&&<>{blocks.filter(b=>b.canReplace).map(b=><label key={b.id} style={{display:'block',minHeight:44}}>
          <input type="checkbox" disabled={disabled||working||(!withdrawSelected.includes(b.id)&&withdrawSelected.length>=12)} checked={withdrawSelected.includes(b.id)}
            onChange={e=>setWithdrawSelected(old=>e.target.checked?[...old,b.id]:old.filter(id=>id!==b.id))}/> {b.from} through {b.through}</label>)}
          <button type="button" disabled={disabled||working||withdrawSelected.length<2} onClick={confirmWithdrawalBatch}>Withdraw {withdrawSelected.length} individually selected date blocks</button>
          <button type="button" disabled={working} onClick={clearWithdrawBatch}>Keep my date blocks</button></>}
        {withdrawPending&&<><p>Original withdrawal request awaits verification.</p><button type="button" disabled={disabled||working} onClick={()=>void run(()=>saveWithdrawalBatch(withdrawPending))}>Check or retry original withdrawal batch</button></>}
      </section>}
      {!review&&!withdrawal&&!batchOpen&&!withdrawOpen&&!replacement&&<form aria-label="Review my unavailable dates" onSubmit={prepare}>
        <label>Unavailable from <input type="date" name="from" required/></label>
        <label>Unavailable through <input type="date" name="through" required/></label>
        <button type="submit" disabled={disabled||working}>Check dates and my assignments</button>
      </form>}
    </>}
    {blocks&&!review&&!withdrawal&&!withdrawOpen&&!replacement&&<><button type="button" disabled={disabled||working||batchOpen} onClick={()=>setBatchOpen(true)}>Plan repeated unavailable weekdays</button>
      {batchOpen&&scope.current&&<RepeatedAvailability tenantId={scope.current} disabled={disabled||working}
        onClose={()=>{setBatchOpen(false);void run(fetchBlocks);}}
        onSaved={message=>{setBatchOpen(false);void run(async()=>{await fetchBlocks();setNotice(message);});}}/>}</>}
    {review&&<section aria-label="Confirm my unavailable dates">
      <p>{review.from} through {review.through}. These dates prevent future staffing on those days. Any existing duty below is not cancelled.</p>
      {review.conflicts.length>0?<ul>{review.conflicts.map(role=><li key={role.id}>{role.title} · {role.service} · {role.date} · {role.status}</li>)}</ul>:
        <p>No existing assigned duties intersect these dates.</p>}
      <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed these dates and understand existing duties stay assigned.</label>
      <button type="button" disabled={disabled||working||!checked} onClick={()=>void run(commit)}>Save exact unavailable dates</button>
      <button type="button" disabled={working} onClick={()=>{setReview(null);setChecked(false);}}>Go back</button>
    </section>}
    {replacement&&<section aria-label="Review replacement unavailable dates"><p>Replace {replacement.from} through {replacement.through}. The original stays in history; existing assignments are not cancelled.</p>
      {!replacementCommand&&<form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget),from=String(f.get('from')),through=String(f.get('through'));setReplacementReview(null);setReplacementChecked(false);
        void run(async()=>{const r=await api<NonNullable<typeof replacementReview>>('/replace/review',{blockId:replacement.id,expectedVersion:replacement.version,from,through});
          if(r.facts?.blockId!==replacement.id||r.facts.expectedVersion!==replacement.version||r.facts.oldFrom!==replacement.from||r.facts.oldThrough!==replacement.through||r.facts.from!==from||r.facts.through!==through||!Array.isArray(r.facts.conflicts)||!/^[0-9a-f]{64}$/.test(r.digest))throw Error('Exact replacement review unavailable.');setReplacementReview(r);});}}>
        <label>Replacement unavailable from <input type="date" name="from" defaultValue={replacement.from} required onChange={()=>{setReplacementReview(null);setReplacementChecked(false);}}/></label>
        <label>Replacement unavailable through <input type="date" name="through" defaultValue={replacement.through} required onChange={()=>{setReplacementReview(null);setReplacementChecked(false);}}/></label>
        <button type="submit" disabled={disabled||working}>Review changed dates and existing duties</button></form>}
      {replacementReview&&<><p>New range {replacementReview.facts.from} through {replacementReview.facts.through}.</p>{replacementReview.facts.conflicts.length?<ul>{replacementReview.facts.conflicts.map(r=><li key={r.id}>{r.title} - {r.service} - {r.date} - {r.status}</li>)}</ul>:<p>No current assigned duty intersects.</p>}
      {!replacementCommand&&<label><input type="checkbox" checked={replacementChecked} onChange={e=>setReplacementChecked(e.target.checked)}/> I reviewed the changed dates and retained assignments.</label>}
      <button type="button" disabled={disabled||working||(!replacementCommand&&!replacementChecked)} onClick={()=>{const c=replacementCommand??{blockId:replacement.id,expectedVersion:replacement.version,from:replacementReview.facts.from,through:replacementReview.facts.through,digest:replacementReview.digest,requestId:crypto.randomUUID(),confirmed:true as const};setReplacementCommand(c);void run(async()=>{
        const r=await api<{requestId:string;oldBlockId:string;oldVersion:number;oldFrom:string;oldThrough:string;blockId:string;blockVersion:number;from:string;through:string;receiptId:string}>('/replace/confirm',c);
        const current=await readBlocks();if(r.requestId!==c.requestId||r.oldBlockId!==c.blockId||r.oldVersion!==c.expectedVersion+1||r.oldFrom!==replacement.from||r.oldThrough!==replacement.through||r.from!==c.from||r.through!==c.through||!r.receiptId||
          current.some(b=>b.id===c.blockId)||!current.some(b=>b.id===r.blockId&&b.version===r.blockVersion&&b.from===c.from&&b.through===c.through&&b.canReplace===true))throw Error('Exact replacement unconfirmed. Retry the same request or reload.');
        setBlocks(current);clearReplacement();setNotice('Your exact unavailable dates were replaced. Existing duties remain assigned.');
      });}}>{replacementCommand?'Retry same date replacement':'Confirm exact replacement date range'}</button></>}
      <button type="button" disabled={working} onClick={()=>{clearReplacement();void run(fetchBlocks);}}>Keep or reload my date blocks</button>
    </section>}
    {withdrawal&&<section aria-label="Confirm withdrawal of my block">
      <p>Withdraw {withdrawal.row.from} through {withdrawal.row.through}? This does not change an assignment or withdraw a coordinator’s block.</p>
      <button type="button" disabled={disabled||working} onClick={()=>void run(withdraw)}>Withdraw my exact date block</button>
      <button type="button" disabled={working} onClick={()=>setWithdrawal(null)}>Keep date block</button>
    </section>}
  </details>;
}

type BatchReview={dates:string[];conflicts:Impact[];digest:string};
type BatchReceipt={id:string;requestId:string;digest:string;dates:string[];entries:{date:string;blockId:string;blockVersion:number;receiptId:string;currentVersion:number;currentStatus:string}[]};
function RepeatedAvailability({tenantId,disabled,onClose,onSaved}:{tenantId:string;disabled:boolean;onClose:()=>void;onSaved:(message:string)=>void}){
 const [from,setFrom]=useState(''),[through,setThrough]=useState(''),[weekday,setWeekday]=useState('0');
 const [days,setDays]=useState<string[]>([]),[review,setReview]=useState<BatchReview|null>(null),[checked,setChecked]=useState(false);
 const [pending,setPending]=useState<{dates:string[];digest:string;requestId:string;confirmed:true}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const controller=useRef<AbortController|null>(null),blocked=disabled||busy;
 useEffect(()=>{const wipe=()=>{controller.current?.abort();controller.current=null;setBusy(false);setReview(null);setDays([]);setChecked(false);setMessage('Reload and review exact dates before another action.');};
  const hide=()=>{if(document.visibilityState!=='visible')wipe();};window.addEventListener('storage',wipe);window.addEventListener('offline',wipe);document.addEventListener('visibilitychange',hide);
  return()=>{controller.current?.abort();window.removeEventListener('storage',wipe);window.removeEventListener('offline',wipe);document.removeEventListener('visibilitychange',hide);};},[]);
 const clear=()=>{setDays([]);setReview(null);setChecked(false);setMessage('');};
 async function run(work:(request:<T>(suffix:string,body?:unknown)=>Promise<T>)=>Promise<void>){
  if(blocked||controller.current||getActiveTenantId()!==tenantId||!navigator.onLine||document.visibilityState!=='visible')return;
  const c=new AbortController();controller.current=c;setBusy(true);setMessage('');
  async function request<T>(suffix:string,body?:unknown):Promise<T>{
   const r=await fetch(base+suffix,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,
    headers:{'X-Tenant-Id':tenantId,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
   if(c.signal.aborted||getActiveTenantId()!==tenantId||document.visibilityState!=='visible'||!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact availability reply could not be verified.');
   const v=await r.json();if(!r.ok)throw Error(typeof v.error==='string'?v.error:'Availability batch could not be verified.');return v;
  }
  try{await work(request);}catch(e){if(!c.signal.aborted)setMessage(e instanceof Error?e.message:'Exact dates could not be verified.');}
  finally{if(controller.current===c){controller.current=null;setBusy(false);}}
 }
 function generate(){
  clear();const start=Date.parse(from+'T00:00:00Z'),end=Date.parse(through+'T00:00:00Z');
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start||end-start>=90*86400000){setMessage('Choose an ordered date range of up to 90 days.');return;}
  const selected=[];for(let at=start;at<=end;at+=86400000){const d=new Date(at);if(d.getUTCDay()===Number(weekday))selected.push(d.toISOString().slice(0,10));}
  if(selected.length<2||selected.length>12){setMessage('Choose a range containing two to twelve dates of that weekday.');return;}setDays(selected);
 }
 function prepare(){setReview(null);setChecked(false);void run(async request=>{const result=await request<BatchReview>('/batch/review',{dates:days});
   if(result.dates.join()!==[...days].sort().join()||!Array.isArray(result.conflicts)||!/^[a-f0-9]{64}$/.test(result.digest))throw Error('Wrong exact date batch returned.');setReview(result);});}
 function commit(receiptOnly=false){
  const cmd=pending??(review&&checked?{dates:review.dates,digest:review.digest,requestId:crypto.randomUUID(),confirmed:true as const}:null);if(!cmd)return;setPending(cmd);
  void run(async request=>{
   let r:BatchReceipt|undefined;if(!receiptOnly)try{r=(await request<{batch:BatchReceipt}>('/batch/confirm',cmd)).batch;}catch{/* verify exact original receipt */}
   if(!r)r=(await request<{batch:BatchReceipt}>('/batch/receipt/'+cmd.requestId)).batch;
   if(!r?.id||r.requestId!==cmd.requestId||r.digest!==cmd.digest||r.dates.join()!==cmd.dates.join()||!Array.isArray(r.entries)||r.entries.length!==cmd.dates.length||
     new Set(r.entries.map(e=>e.date)).size!==cmd.dates.length||r.entries.some(e=>!cmd.dates.includes(e.date)||!e.blockId||!e.receiptId||e.blockVersion!==1))
      throw Error('Original date batch not confirmed. Check its exact receipt before starting another.');
   onSaved(r.entries.length+' exact unavailable dates recorded. Existing duties were not cancelled. Batch receipt '+r.id);
  });
 }
 return <section aria-label="Repeated unavailable weekdays" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
  <h3>Repeated unavailable weekdays</h3><p>Generate a short series of exact dates, remove any date you do not want blocked, and review your existing duties. No indefinite recurrence, future assignment release or message.</p>
  {!pending&&<><label>First date <input type="date" value={from} disabled={blocked} onChange={e=>{clear();setFrom(e.target.value);}}/></label>
   <label>Last date <input type="date" value={through} disabled={blocked} onChange={e=>{clear();setThrough(e.target.value);}}/></label>
   <label>Unavailable weekday <select value={weekday} disabled={blocked} onChange={e=>{clear();setWeekday(e.target.value);}}>{['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map((label,i)=><option key={i} value={i}>{label}</option>)}</select></label>
   <button type="button" disabled={blocked||!from||!through} onClick={generate}>Generate exact dates</button>
   {days.map(day=><p key={day}>{day} <button type="button" disabled={blocked} onClick={()=>{setReview(null);setChecked(false);setDays(v=>v.filter(d=>d!==day));}}>Remove {day}</button></p>)}
   {days.length>=2&&<button type="button" disabled={blocked} onClick={prepare}>Review repeated dates and duties</button>}
   {review&&<section aria-label="Reviewed repeated dates"><p>{review.dates.join(', ')}. Existing duties stay assigned.</p>
    {review.conflicts.length?review.conflicts.map(c=><p key={c.id}>{c.title} - {c.service} - {c.date} - {c.status}</p>):<p>No existing duty intersects the selected dates.</p>}
    <label><input type="checkbox" checked={checked} disabled={blocked} onChange={e=>setChecked(e.target.checked)}/> I reviewed every selected date and understand my existing assignments remain.</label>
    <button type="button" disabled={blocked||!checked} onClick={()=>commit()}>Save all reviewed unavailable dates</button>
   </section>}</>}
  {pending&&<><p>Original unavailable date batch awaits verification.</p><button type="button" disabled={blocked} onClick={()=>commit(true)}>Check original date batch receipt</button>
   <button type="button" disabled={busy} onClick={()=>commit()}>Retry same exact date batch</button></>}
  {message&&<p role="alert">{message}</p>}
  <button type="button" disabled={busy} onClick={onClose}>{pending?'Close uncertain review and reload dates':'Close repeated date review'}</button>
 </section>;
}
