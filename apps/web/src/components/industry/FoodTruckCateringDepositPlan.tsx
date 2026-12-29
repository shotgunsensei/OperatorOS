'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodCateringDepositInput,type FoodCateringDepositPlan,type FoodCateringDepositRevision} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
import FoodTruckCateringTimeField from './FoodTruckCateringTimeField';

const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const utc=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';
type Pending={key:string;input:FoodCateringDepositInput};
const cents=(s:string)=>{
  const format=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  return format?Number(format[1])*100+Number((format[2]??'').padEnd(2,'0')):0;
};

export default function FoodTruckCateringDepositPlan({tenant,inquiry,quote,subtotal}:{tenant:string;inquiry:string;quote:string;subtotal:number}){
  const [report,setReport]=useState<FoodCateringDepositPlan|null>(null),[pending,setPending]=useState<Pending|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[confirmed,setConfirmed]=useState(false);
  const lock=useRef(false);
  const run=async(work:()=>Promise<void>)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not verify this internal plan.');}
    finally{lock.current=false;setBusy(false);}
  };
  const mismatch=()=>new Error('Could not verify the exact deposit target. Check the saved target before trying again.');
  const matches=(revision:FoodCateringDepositRevision|null,entry:Pending)=>{
    const input=entry.input;
    return Boolean(revision&&revision.quoteId===quote&&revision.quoteSubtotalCents===input.expectedSubtotalCents&&
      revision.revision===input.expectedRevision+1&&revision.depositTargetCents===input.depositTargetCents&&
      revision.postTargetSubtotalCents===input.expectedSubtotalCents-input.depositTargetCents&&
      revision.reference===input.reference&&revision.dueAt===input.dueAt&&Number.isFinite(Date.parse(revision.recordedAt)));
  };
  const load=async(entry?:Pending)=>{
    const record=await api.cateringDepositPlan(tenant,inquiry,quote);
    if(record.quoteId!==quote||record.quoteSubtotalCents!==subtotal||record.actualOutstandingCents!==null||record.recordedReceivedCents!==null)
      throw new Error('The plan does not match the approved quote.');
    if(entry&&![record.plan,...record.priorRevisions].some(revision=>matches(revision,entry)))throw mismatch();
    setReport(record);setConfirmed(false);
    if(entry){setPending(null);setNotice('Verified the saved deposit target. No funds were collected.');}
  };
  const save=(entry:Pending)=>run(async()=>{
    setPending(entry);
    try{
      const receipt=await api.reviewCateringDepositPlan(tenant,inquiry,quote,entry.key,entry.input);
      if(!matches(receipt,entry))throw mismatch();
    }
    catch(e){
      if(e&&typeof e==='object'&&'code' in e&&['DEPOSIT_PLAN_NOT_FOUND','DEPOSIT_PLAN_CHANGED','DEPOSIT_PLAN_CONFLICT','DEPOSIT_PLAN_DUE','CATERING_MANAGER_REQUIRED','CATERING_INVALID'].includes(String(e.code)))setPending(null);
      throw e;
    }
    await load(entry);
  });
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!report||pending||lock.current)return;
    const data=new FormData(event.currentTarget),get=(key:string)=>String(data.get(key)??'').trim();
    const depositTargetCents=cents(get('deposit')),reference=get('reference').toUpperCase(),raw=get('due');
    if(depositTargetCents<=0||depositTargetCents>subtotal||!/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(reference)
      ||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)||get('confirm')!=='yes'){
      setError('Enter a valid target, UTC deadline, internal reference and confirmation.');return;
    }
    void save({key:crypto.randomUUID(),input:{expectedRevision:report.plan?.revision??0,expectedSubtotalCents:subtotal,
      depositTargetCents,dueAt:raw+':00.000Z',reference,reviewOnly:true}});
  }
  return <details><summary>Internal deposit target</summary>
    <section aria-label="Internal deposit target" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
      <p>Planning only. Nothing is sent or collected; no receipt is recorded here. Actual balance is unknown.</p>
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(()=>load())}>Load deposit plan</button>
      {pending&&<>
        <button type="button" style={button} disabled={busy} onClick={()=>void run(()=>load(pending))}>Check saved deposit target</button>
        <button type="button" style={button} disabled={busy} onClick={()=>void save(pending)}>Retry original plan review</button>
      </>}
      {report&&<>
        <p>Approved quote subtotal {money(report.quoteSubtotalCents)} before tax or fees · Service {utc(report.serviceAt)}</p>
        {report.plan?<section aria-label="Reviewed deposit targets">
          <p>Deposit target {money(report.plan.depositTargetCents)} · Target time {utc(report.plan.dueAt)} · Revision {report.plan.revision}</p>
          <p>Subtotal after planned target {money(report.plan.postTargetSubtotalCents)} (not an outstanding balance)</p>
          <p>Internal reference: {report.plan.reference}{report.status==='target_passed'?' · Planning deadline passed':''}</p>
        </section>:<p>No internal deposit target reviewed.</p>}
        {report.priorRevisions.length>0&&<details><summary>Prior target revisions</summary><ul>
          {report.priorRevisions.map(row=><li key={row.revision}>Revision {row.revision} · {money(row.depositTargetCents)} · {utc(row.dueAt)} · {row.reference}</li>)}
        </ul></details>}
        <form aria-label="Review internal deposit target" key={report.plan?.revision??0} onSubmit={submit} style={{display:'grid',gap:8}}>
          <label>Deposit target (dollars) <input name="deposit" inputMode="decimal" required maxLength={10} onChange={()=>setConfirmed(false)}/></label>
          <FoodTruckCateringTimeField name="due" label="Target date/time (UTC, not local)" disabled={busy||!!pending} onChange={()=>setConfirmed(false)}/>
          <label>Internal review reference <input name="reference" minLength={6} maxLength={40} required autoComplete="off" onChange={()=>setConfirmed(false)}/></label>
          <label><input type="checkbox" name="confirm" value="yes" required checked={confirmed} onChange={e=>setConfirmed(e.currentTarget.checked)}/> Review this estimate only. Do not collect anything.</label>
          <button type="submit" style={button} disabled={busy||!!pending}>Save reviewed deposit target</button>
        </form>
      </>}
    </section>
  </details>;
}
