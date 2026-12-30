'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {getActiveTenantId} from '@/lib/auth';
import ConsignmentCreditReconciliation from './ConsignmentCreditReconciliation';
import ConsignmentCreditAccounts from './ConsignmentCreditAccounts';
import {exactCreditEntry,readCreditLedger,sameCreditLedger,type CreditCommand,type CreditEntry as Entry,type CreditLedger as Ledger} from './consignment-credit-proof';
type Attempt={account:string;command:CreditCommand};
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const money=(cents:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const asCents=(value:string)=>/^\d{1,5}(?:\.\d{1,2})?$/.test(value)?Number(value.split('.')[0])*100+Number((value.split('.')[1]??'').padEnd(2,'0')):0;
export default function ConsignmentStoreCredit({tenantId,canEdit}:{tenantId:string;canEdit:boolean}){
 const [code,setCode]=useState(''),[selected,setSelected]=useState(''),[ledger,setLedger]=useState<Ledger|null>(null);
 const [kind,setKind]=useState<Entry['kind']>('issue'),[amount,setAmount]=useState(''),[reference,setReference]=useState('');
 const [originalId,setOriginalId]=useState(''),[reviewed,setReviewed]=useState(false);
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [attempt,setAttempt]=useState<Attempt|null>(null);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 const original=ledger?.entries.find(entry=>entry.id===originalId);
 const cents=kind==='reverse'?original?.cents??0:asCents(amount);
 function clearDraft(){
   setKind('issue');setReference('');setAmount('');setOriginalId('');setReviewed(false);
 }
 async function send(account:string,action:'open'|'write'|'check',intent?:Attempt,originalLedger?:Ledger){
   if(request.current||(action!=='open'&&(!canEdit||!intent||intent.account!==account||selected!==account)))return;
   if(action==='write'&&intent)setAttempt(intent);
   setError('');setNotice('');
   const ctl=new AbortController();request.current=ctl;setPending(true);
   try{
     if(getActiveTenantId()!==tenantId)throw new Error('Reselect this shop to open its credit history.');
     const result=await fetch('/api/modules/consignment/industry-operations/store-credit/'+encodeURIComponent(account),{
       credentials:'same-origin',cache:'no-store',redirect:'error',signal:ctl.signal,
       headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},
       ...(action==='write'?{method:'POST',body:JSON.stringify(intent?.command)}:{})});
     if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
     if(result.status===401||result.status===403||result.status===404){
       setLedger(null);setSelected('');setAttempt(null);clearDraft();
       throw new Error('Current manager access is required to open this credit history.');
     }
     if(!result.ok){
       if(action==='write'&&(result.status===400||result.status===409)){
         setAttempt(null);setLedger(null);setReviewed(false);
         throw new Error('Credit changed or the evidence was not accepted. Reopen this account before recording anything.');
       }
       throw new Error(action==='open'?'Could not open this credit history.':'Could not verify the exact credit entry. Keep the original evidence reference.');
     }
     const body=await result.json();
     if(ctl.signal.aborted||getActiveTenantId()!==tenantId)return;
     const next=readCreditLedger(body,account);
     if(!next||(action==='open'&&originalLedger&&!sameCreditLedger(next,originalLedger))||(action==='write'&&(typeof body.replay!=='boolean'||!body.entry||!intent||!exactCreditEntry(next,intent.command,body.entry))))
       throw new Error('Could not verify the exact credit account or saved entry.');
     if(action==='check'&&(!intent||!exactCreditEntry(next,intent.command)))
       throw new Error('The exact entry is not confirmed. Retry only the original request or hold for manager review.');
     setSelected(account);setLedger(next);setReviewed(false);
     if(action!=='open'){
       clearDraft();setAttempt(null);
       setNotice(action==='check'||body.replay?'Existing entry recovered; no duplicate.':'Credit entry recorded.');
     }
   }catch(e){
     if(!ctl.signal.aborted){setError(e instanceof Error?e.message:'Could not load credit history.');if(action==='open')setLedger(null);}
   }finally{if(request.current===ctl){request.current=null;if(!ctl.signal.aborted)setPending(false);}}
 }
 function open(e:FormEvent){e.preventDefault();if(!attempt)void send(code,'open');}
 function record(e:FormEvent){
   e.preventDefault();
   if(!ledger||!reviewed||!cents||attempt||code!==selected)return;
   const command:CreditCommand={kind,reference,cents,revision:ledger.revision,reviewed:true,
     originalId:kind==='reverse'?originalId:null,reason:kind==='issue'?'approved_adjustment':kind==='redeem'?'external_credit_use':'recording_error'};
   void send(selected,'write',{account:selected,command});
 }
 const locked=pending||attempt!==null;
 return <section aria-label="Customer store credit" style={panel}>
   <h2>Customer store credit</h2><p>Internal records only. Use the exact assigned opaque paper or external account code. This tool does not issue a voucher, authorize a sale, move money, or change a consignor balance.</p>
   <ConsignmentCreditAccounts key={'accounts:'+tenantId} tenantId={tenantId} canEdit={canEdit} locked={locked} onOpen={account=>{if(locked)return;setCode(account);setLedger(null);setSelected('');clearDraft();void send(account,'open');}}/>
   <ConsignmentCreditReconciliation key={tenantId} tenantId={tenantId} locked={locked} onOpenAccount={(account,original)=>{if(locked)return;setCode(account);setLedger(null);setSelected('');clearDraft();void send(account,'open',undefined,original);}}/>
   <form onSubmit={open} style={panel}>
     <label>Customer credit account code <input required pattern="CR-[0-9A-F]{16}" placeholder="CR-0123456789ABCDEF" autoComplete="off" value={code} disabled={locked} onChange={e=>{setCode(e.target.value);setLedger(null);setSelected('');clearDraft();setError('');setNotice('');}}/></label>
     <button style={buttonStyles.secondary} disabled={locked}>Open credit history</button>
   </form>
   {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   {attempt&&canEdit&&<div style={panel}>
     <p>The original request is retained until its exact entry is confirmed. The balance below is from before this request.</p>
     <button type="button" style={buttonStyles.secondary} disabled={pending} onClick={()=>void send(attempt.account,'check',attempt)}>Check saved credit entry</button>
     <button type="button" style={buttonStyles.secondary} disabled={pending} onClick={()=>void send(attempt.account,'write',attempt)}>Retry original credit request</button>
   </div>}
   {ledger&&<><p aria-label="Recorded credit balance">Recorded credit balance: <strong>{money(ledger.balance)}</strong></p>
     {canEdit&&<form style={panel} onSubmit={record}>
       <label>Entry <select value={kind} onChange={e=>{setKind(e.target.value as Entry['kind']);setReviewed(false);}} disabled={locked}><option value="issue">Record approved issue</option><option value="redeem">Record external credit use</option><option value="reverse">Reverse recording error</option></select></label>
       {kind==='reverse'?<label>Original entry <select value={originalId} onChange={e=>{setOriginalId(e.target.value);setReviewed(false);}} required disabled={locked}>
         <option value="">Select an exact entry</option>{ledger.entries.filter(row=>row.kind!=='reverse'&&!ledger.entries.some(other=>other.originalId===row.id)&&(row.kind!=='issue'||row.revision===ledger.revision)).map(row=><option key={row.id} value={row.id}>#{row.revision} {row.kind} {money(row.cents)}</option>)}
       </select></label>:<label>Amount in USD <input inputMode="decimal" value={amount} required disabled={locked} onChange={e=>{setAmount(e.target.value);setReviewed(false);}}/></label>}
       <label>External evidence UUID <input value={reference} required autoComplete="off" disabled={locked} onChange={e=>{setReference(e.target.value);setReviewed(false);}}/></label>
       <label><input type="checkbox" checked={reviewed} disabled={locked} onChange={e=>setReviewed(e.target.checked)}/> I verified this account, the exact amount, and a unique external evidence reference. Do not enter names or contact details.</label>
       <button style={buttonStyles.primary} disabled={!reviewed||!cents||locked}>Record credit entry</button>
     </form>}
     <h3>Immutable entry history</h3>{!ledger.entries.length&&<p>No entries for this account.</p>}
     <ol>{[...ledger.entries].reverse().map(row=><li key={row.id}>#{row.revision} {row.kind} {money(row.delta)} ({row.recordedAt.slice(0,10)} UTC) · {row.reason.replaceAll('_',' ')} · {row.reference}</li>)}</ol>
   </>}
 </section>;
}
