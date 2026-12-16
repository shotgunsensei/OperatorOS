'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
type Entry={id:string;kind:'issue'|'redeem'|'reverse';reference:string;cents:number;delta:number;revision:number;reason:string;recordedAt:string;originalId:string|null};
type Ledger={balance:number;revision:number;entries:Entry[]};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const asCents=(value:string)=>/^\d{1,5}(?:\.\d{1,2})?$/.test(value)?Number(value.split('.')[0])*100+Number((value.split('.')[1]??'').padEnd(2,'0')):0;
export default function ConsignmentStoreCredit({tenantId,canEdit}:{tenantId:string;canEdit:boolean}){
 const [code,setCode]=useState(''),[selected,setSelected]=useState(''),[ledger,setLedger]=useState<Ledger|null>(null);
 const [kind,setKind]=useState<Entry['kind']>('issue'),[amount,setAmount]=useState(''),[reference,setReference]=useState('');
 const [originalId,setOriginalId]=useState(''),[reviewed,setReviewed]=useState(false);
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 const original=ledger?.entries.find(entry=>entry.id===originalId);
 const cents=kind==='reverse'?original?.cents??0:asCents(amount);
 async function send(account:string,write=false){
   if(request.current||write&&(!canEdit||!ledger||!reviewed||!cents||selected!==account))return;
   setError('');setNotice('');
   const ctl=new AbortController();request.current=ctl;setPending(true);
   try{
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop to open its credit history.');
     const result=await fetch('/api/modules/consignment/industry-operations/store-credit/'+encodeURIComponent(account),{
       credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},
       ...(write?{method:'POST',body:JSON.stringify({kind,reference,cents,revision:ledger?.revision,reviewed:true,
         originalId:kind==='reverse'?originalId:null,reason:kind==='issue'?'approved_adjustment':kind==='redeem'?'external_credit_use':'recording_error'})}:{})});
     const body=await result.json();
     if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
     if(!result.ok)throw new Error(typeof body.error==='string'?body.error:'Could not open this credit account.');
     setSelected(account);setLedger(body);setReviewed(false);
     if(write){setReference('');setAmount('');setOriginalId('');setNotice(body.replay?'Existing entry recovered; no duplicate.':'Credit entry recorded.');}
   }catch(e){
     if(!ctl.signal.aborted){setError(e instanceof Error?e.message:'Could not load credit history.');if(!write)setLedger(null);}
   }finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setPending(false);}}
 }
 function open(e:FormEvent){e.preventDefault();void send(code);}
 return <section aria-label="Customer store credit" style={panel}>
   <h2>Customer store credit</h2><p>Internal records only. Use the exact assigned opaque paper or external account code. This tool does not issue a voucher, authorize a sale, move money, or change a consignor balance.</p>
   <form onSubmit={open} style={panel}>
     <label>Customer credit account code <input required pattern="CR-[0-9A-F]{16}" placeholder="CR-0123456789ABCDEF" autoComplete="off" value={code} disabled={pending} onChange={e=>{setCode(e.target.value);setLedger(null);setReviewed(false);setNotice('');}}/></label>
     <button style={buttonStyles.secondary} disabled={pending}>Open credit history</button>
   </form>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   {ledger&&<><p aria-label="Recorded credit balance">Recorded credit balance: <strong>{money(ledger.balance)}</strong></p>
     {canEdit&&<form style={panel} onSubmit={e=>{e.preventDefault();void send(selected,true);}}>
       <label>Entry <select value={kind} onChange={e=>{setKind(e.target.value as Entry['kind']);setReviewed(false);}} disabled={pending}><option value="issue">Record approved issue</option><option value="redeem">Record external credit use</option><option value="reverse">Reverse recording error</option></select></label>
       {kind==='reverse'?<label>Original entry <select value={originalId} onChange={e=>{setOriginalId(e.target.value);setReviewed(false);}} required disabled={pending}>
         <option value="">Select an exact entry</option>{ledger.entries.filter(row=>row.kind!=='reverse'&&!ledger.entries.some(other=>other.originalId===row.id)&&(row.kind!=='issue'||row.revision===ledger.revision)).map(row=><option key={row.id} value={row.id}>#{row.revision} {row.kind} {money(row.cents)}</option>)}
       </select></label>:<label>Amount in USD <input inputMode="decimal" value={amount} required disabled={pending} onChange={e=>{setAmount(e.target.value);setReviewed(false);}}/></label>}
       <label>External evidence UUID <input value={reference} required autoComplete="off" disabled={pending} onChange={e=>{setReference(e.target.value);setReviewed(false);}}/></label>
       <label><input type="checkbox" checked={reviewed} disabled={pending} onChange={e=>setReviewed(e.target.checked)}/> I verified this account, the exact amount, and a unique external evidence reference. Do not enter names or contact details.</label>
       <button style={buttonStyles.primary} disabled={!reviewed||!cents||pending}>Record credit entry</button>
     </form>}
     <h3>Immutable entry history</h3>{!ledger.entries.length&&<p>No entries for this account.</p>}
     <ol>{[...ledger.entries].reverse().map(row=><li key={row.id}>#{row.revision} {row.kind} {money(row.delta)} ({row.recordedAt.slice(0,10)} UTC) · {row.reason.replaceAll('_',' ')} · {row.reference}</li>)}</ol>
   </>}
 </section>;
}
