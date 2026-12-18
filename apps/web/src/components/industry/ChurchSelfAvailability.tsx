'use client';

import { useEffect,useRef,useState,type FormEvent } from 'react';
import { getActiveTenantId } from '@/lib/auth';

type Block={id:string;version:number;from:string;through:string;canWithdraw:boolean};
type Impact={id:string;title:string;service:string;date:string;status:string};
type Review={from:string;through:string;digest:string;conflicts:Impact[];requestId:string};
type Withdrawal={row:Block;requestId:string};
type Receipt={id:string;action:'block'|'withdraw';blockId:string;blockVersion:number};
const base='/api/modules/church-ops/industry-operations/volunteer-self/availability';
export default function ChurchSelfAvailability({disabled}:{disabled:boolean}){
  const [blocks,setBlocks]=useState<Block[]|null>(null),[review,setReview]=useState<Review|null>(null);
  const [withdrawal,setWithdrawal]=useState<Withdrawal|null>(null),[checked,setChecked]=useState(false);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const busy=useRef(false),scope=useRef<string|null>(null);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!=='activeTenantId')return;
      scope.current=null;setBlocks(null);setReview(null);setWithdrawal(null);setNotice('');setError('');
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
  return <details>
    <summary>My private unavailable dates</summary>
    <p>Date ranges include both days. Recording dates does not cancel any existing assignment and does not send a message.</p>
    <button type="button" disabled={disabled||working} onClick={()=>void run(async()=>{
      scope.current=getActiveTenantId()??null;setBlocks(null);setReview(null);setWithdrawal(null);setChecked(false);await fetchBlocks();
    })}>Load my unavailable dates</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {blocks&&<>
      <ul aria-label="My active date blocks">{blocks.map(block=><li key={block.id}>
        {block.from} through {block.through}{' · '}{block.canWithdraw?
          <button type="button" disabled={disabled||working||!!review||!!withdrawal} onClick={()=>setWithdrawal({row:block,requestId:crypto.randomUUID()})}>
            Review withdrawal of my block</button>:'Managed by your roster coordinator'}
      </li>)}</ul>
      {blocks.length===0&&<p>No active date blocks are recorded for you.</p>}
      {!review&&!withdrawal&&<form aria-label="Review my unavailable dates" onSubmit={prepare}>
        <label>Unavailable from <input type="date" name="from" required/></label>
        <label>Unavailable through <input type="date" name="through" required/></label>
        <button type="submit" disabled={disabled||working}>Check dates and my assignments</button>
      </form>}
    </>}
    {review&&<section aria-label="Confirm my unavailable dates">
      <p>{review.from} through {review.through}. These dates prevent future staffing on those days. Any existing duty below is not cancelled.</p>
      {review.conflicts.length>0?<ul>{review.conflicts.map(role=><li key={role.id}>{role.title} · {role.service} · {role.date} · {role.status}</li>)}</ul>:
        <p>No existing assigned duties intersect these dates.</p>}
      <label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I reviewed these dates and understand existing duties stay assigned.</label>
      <button type="button" disabled={disabled||working||!checked} onClick={()=>void run(commit)}>Save exact unavailable dates</button>
      <button type="button" disabled={working} onClick={()=>{setReview(null);setChecked(false);}}>Go back</button>
    </section>}
    {withdrawal&&<section aria-label="Confirm withdrawal of my block">
      <p>Withdraw {withdrawal.row.from} through {withdrawal.row.through}? This does not change an assignment or withdraw a coordinator’s block.</p>
      <button type="button" disabled={disabled||working} onClick={()=>void run(withdraw)}>Withdraw my exact date block</button>
      <button type="button" disabled={working} onClick={()=>setWithdrawal(null)}>Keep date block</button>
    </section>}
  </details>;
}
