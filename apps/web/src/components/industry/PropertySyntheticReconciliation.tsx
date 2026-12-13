'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/synthetic-reconciliation';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Candidate={intakeId:string;evidenceId:string;unitId:string;ownerReceiptId:string;evidenceCents:number;evidenceOn:string;sourceDigest:string};
type Row={id:string;rowToken:string;outcome:'exact'|'exception'|null};
type Comparison=Row & {unitId:string;ownerReceiptId:string;evidenceCents:number;evidenceOn:string;rowCents:number;rowOn:string;
  differenceCents:number;dateMatches:boolean;digest:string;reason:string|null;acknowledgmentHash:string|null};
type Snapshot={comparison:Comparison;sourceCurrent:boolean;canAcknowledge:boolean};
type Overview={candidates:Candidate[];comparisons:Row[]};
type Pending={id:string;path:string;body:unknown;kind:'compare'|'ack'};
const errors:Record<number,string>={400:'Use one synthetic row code, date and exact USD amount.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'The disposable comparison is unavailable.',409:'The evidence changed, the row was already used, or this review was not eligible.'};
class FixtureError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
const display=(n:number)=>(n<0?'-':'')+'$'+Math.floor(Math.abs(n)/100)+'.'+String(Math.abs(n)%100).padStart(2,'0');
function cents(value:string){
  if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value))return null;
  const [d,f='']=value.split('.'),n=Number(d)*100+Number(f.padEnd(2,'0'));
  return n>=1&&n<=100000000?n:null;
}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new FixtureError(403);
  const result=await fetch(root+path,{method:body===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new FixtureError(403);
  if(!result.ok)throw new FixtureError(result.status);
  return await result.json() as T;
}

/** Never mount outside explicitly guarded disposable synthetic training. */
export default function PropertySyntheticReconciliation({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Overview|null>(null);
  const [detail,setDetail]=useState<Snapshot|null>(null);
  const [candidateId,setCandidateId]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof FixtureError&&[401,403,404].includes(cause.status)){
          setOverview(null);setDetail(null);setCandidateId('');setRetry(null);pending.current=null;
        }
        if(cause instanceof FixtureError&&cause.status===409)setDetail(null);
        setError(cause instanceof FixtureError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const next=await request<Overview>(tenantId,'',signal);
    if(!signal.aborted){setOverview(next);setCandidateId(id=>next.candidates.some(row=>row.evidenceId===id)?id:'');}
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[run,load]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const next=await request<Snapshot>(tenantId,ref(id),signal);
    if(!signal.aborted)setDetail(next);
  }
  function choose(id:string){setDetail(null);if(id)void run(signal=>read(id,signal));}
  function save(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof FixtureError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setDetail(null);
      setNotice(draft.kind==='compare'?'Synthetic comparison saved for review.':'Independent synthetic acknowledgment recorded. No settlement or balancing.');
      await read(draft.id,signal);await load(signal);
    });
  }
  const candidate=overview?.candidates.find(row=>row.evidenceId===candidateId),comparison=detail?.comparison;
  const locked=busy||Boolean(retry);
  function compare(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!candidate||pending.current)return;
    const fields=new FormData(event.currentTarget),value=(k:string)=>String(fields.get(k)??'').trim();
    if(fields.get('synthetic')!=='on')return;
    const rowCents=cents(value('amount'));
    if(rowCents===null){setError('Use a positive synthetic amount with up to two decimal places.');return;}
    const id=crypto.randomUUID();
    save({id,path:ref(id),kind:'compare',body:{intakeId:candidate.intakeId,evidenceId:candidate.evidenceId,sourceDigest:candidate.sourceDigest,
      rowToken:value('token'),rowCents,rowOn:value('date'),syntheticOnlyConfirmed:true}});
  }
  const exact=Boolean(comparison&&comparison.differenceCents===0&&comparison.dateMatches);
  function acknowledge(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!comparison||!detail?.canAcknowledge||pending.current)return;
    const fields=new FormData(event.currentTarget);
    if(fields.get('independent')!=='on')return;
    save({id:comparison.id,path:ref(comparison.id)+'/acknowledge',kind:'ack',body:{digest:comparison.digest,outcome:exact?'exact':'exception',
      reason:exact?null:String(fields.get('reason')??'').trim(),syntheticOnlyConfirmed:true}});
  }
  return <section aria-label="Synthetic one-row reconciliation evidence" style={card}>
    <h2 style={{margin:0}}>Synthetic one-row reconciliation evidence</h2>
    <p>Compare a fictional statement row with sealed historical evidence. No accounts, CSV upload, connecting to a bank, settlement, balancing or posting.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same synthetic comparison operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Reload synthetic matching desk</button>
    {!!overview?.candidates.length&&<form style={card} onSubmit={compare}>
      <label style={field}>Sealed non-payment owner evidence<select style={{width:'100%',minWidth:0}} value={candidateId} required disabled={locked}
        onChange={event=>setCandidateId(event.target.value)}>
        <option value="">Select a sealed synthetic reference</option>{overview.candidates.map(row=><option key={row.evidenceId} value={row.evidenceId}>
          {row.evidenceOn} · {display(row.evidenceCents)} · {row.evidenceId}</option>)}
      </select></label>
      {candidate&&<p style={wrap}>Unit {candidate.unitId} · Dated owner receipt {candidate.ownerReceiptId}</p>}
      <label style={field}>No-PII fixture row code<input name="token" placeholder="FIXTURE-ROW-A01" required disabled={locked}/></label>
      <label style={field}>Fixture amount (USD)<input name="amount" inputMode="decimal" required disabled={locked}/></label>
      <label style={field}>Historical fixture row date<input name="date" type="date" required disabled={locked}/></label>
      <label><input name="synthetic" type="checkbox" required disabled={locked}/> I entered one fictional row only, with no account or personal data.</label>
      <button style={buttonStyles.primary} disabled={locked||!candidate}>Compare exact synthetic row</button>
    </form>}
    <label style={field}>Open saved row comparison<select style={{width:'100%',minWidth:0}} value={comparison?.id??''} disabled={locked}
      onChange={event=>choose(event.target.value)}>
      <option value="">Select recorded comparison</option>{overview?.comparisons.map(row=><option key={row.id} value={row.id}>{row.rowToken}</option>)}
    </select></label>
    {comparison&&detail&&<section aria-label="Exact comparison and acknowledgment" style={card}>
      <h3 style={wrap}>{comparison.rowToken}</h3>
      <p>Fixture: {display(comparison.rowCents)} · {comparison.rowOn}</p>
      <p>Sealed historical evidence: {display(comparison.evidenceCents)} · {comparison.evidenceOn}</p>
      <p>Difference (fixture minus evidence): {display(comparison.differenceCents)} ({comparison.differenceCents} cents)</p>
      <p>{comparison.dateMatches?'Dates match.':'Dates do not match.'}</p>
      <p style={wrap}>Comparison digest: {comparison.digest}</p>
      {!detail.sourceCurrent&&<p>The underlying evidence changed. A new acknowledgment is unavailable.</p>}
      {detail.canAcknowledge&&<form style={field} onSubmit={acknowledge}>
        {!exact&&<label style={field}>Exception reason<textarea name="reason" rows={3} minLength={8} maxLength={400} required disabled={locked}/></label>}
        <label><input name="independent" type="checkbox" required disabled={locked}/> I independently reviewed this exact synthetic comparison. This does not settle or post anything.</label>
        <button style={buttonStyles.primary} disabled={locked}>{exact?'Acknowledge exact comparison':'Acknowledge retained exception'}</button>
      </form>}
      {comparison.acknowledgmentHash&&<p style={wrap}>Internal {comparison.outcome==='exact'?'exact comparison':'exception'} receipt: {comparison.acknowledgmentHash}
        {comparison.reason&&' · '+comparison.reason}</p>}
    </section>}
  </section>;
}
