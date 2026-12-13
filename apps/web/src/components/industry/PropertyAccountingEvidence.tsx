'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/accounting-evidence';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Kind='obligation'|'historical_credit'|'reversal';
type Intake={id:string;unitId:string|null;ownerReceiptId:string;asOf:string};
type Redacted={id:string;kind:Kind;relatedId:string|null;amountCents:number;method:'cash'|'check'|null;recordedOn:string;sealedAt:string;sealHash:string};
type Entry=Redacted & {sourceRef:string;note:string;digest:string;canSeal:boolean};
type Detail={intake:Intake;entries:Entry[];statement:{obligationEvidenceCents:number;historicalCreditCents:number;reversalEvidenceCents:number;unmatchedEvidenceCents:number;entries:Redacted[]}};
type Choice={id:string;name:string};
type Draft={id:string;path:string;body:unknown;kind:'open'|'propose'|'seal'};
const labels={obligation:'Fixed synthetic obligation',historical_credit:'Historical cash/check evidence',reversal:'Reversal of evidence'};
const dollars=(value:number)=>'$'+Math.floor(value/100)+'.'+String(value%100).padStart(2,'0');
function cents(value:string){
  if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value))return null;
  const [d,f='']=value.split('.');
  const result=Number(d)*100+Number(f.padEnd(2,'0'));
  return Number.isInteger(result)&&result>=1&&result<=100000000?result:null;
}
const messages:Record<number,string>={400:'Check the synthetic evidence fields.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'Intake or evidence not available.',409:'The owner record or evidence changed, the credit exceeds the comparison, or the reviewer is ineligible.'};
class IntakeError extends Error{constructor(readonly status:number){super(messages[status]??'Could not confirm the operation.');}}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new IntakeError(403);
  const response=await fetch(root+path,{method:body===undefined?'GET':'PUT',signal,credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new IntakeError(403);
  if(!response.ok)throw new IntakeError(response.status);
  return await response.json() as T;
}

/** Standalone synthetic-only desk; only a current unfenced manager can mount it. */
export default function PropertyAccountingEvidence({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<{units:Choice[];intakes:Intake[]}|null>(null);
  const [activeIntake,setActiveIntake]=useState<Detail|null>(null);
  const [unit,setUnit]=useState('');
  const [asOf,setAsOf]=useState('');
  const [pin,setPin]=useState<{receiptId:string|null;asOf:string}|null>(null);
  const [kind,setKind]=useState<Kind>('obligation');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retry,setRetry]=useState<Draft|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Draft|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof IntakeError&&[401,403].includes(cause.status)){
          setOverview(null);setActiveIntake(null);setPin(null);setRetry(null);pending.current=null;
        }
        setError(cause instanceof IntakeError?cause.message:'Could not confirm the operation. Retry this exact request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const loadOverview=useCallback(async(signal:AbortSignal)=>{
    const data=await request<{units:Choice[];intakes:Intake[]}>(tenantId,'',signal);
    if(!signal.aborted)setOverview(data);
  },[tenantId]);
  const refresh=useCallback(()=>void run(loadOverview),[loadOverview,run]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function detail(id:string,signal:AbortSignal){
    const data=await request<Detail>(tenantId,ref(id),signal);
    if(!signal.aborted)setActiveIntake(data);
  }
  function choose(id:string){
    setActiveIntake(null);setKind('obligation');
    if(id)void run(signal=>detail(id,signal));
  }
  function designation(){
    setPin(null);
    void run(async signal=>{
      const data=await request<{receiptId:string|null;asOf:string}>(tenantId,'/designation'+ref(unit)+'?asOf='+encodeURIComponent(asOf),signal);
      if(!signal.aborted)setPin(data);
    });
  }
  function save(draft:Draft){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof IntakeError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if([404,409].includes(cause.status)){setPin(null);setActiveIntake(null);}
          }else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setActiveIntake(null);
      setNotice(draft.kind==='open'?'Synthetic evidence intake opened.':draft.kind==='propose'?'Evidence proposed; not included in the statement yet.':'Independent evidence seal recorded. No ledger post or payment.');
      await detail(draft.id,signal);if(draft.kind==='open')await loadOverview(signal);
    });
  }
  function open(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(pending.current||!pin?.receiptId||pin.asOf!==asOf||new FormData(event.currentTarget).get('synthetic')!=='on')return;
    const id=crypto.randomUUID();
    save({id,path:ref(id),kind:'open',body:{unitId:unit,asOf,receiptId:pin.receiptId,syntheticOnlyConfirmed:true}});
  }
  function propose(event:FormEvent<HTMLFormElement>,id:string){
    event.preventDefault();if(pending.current)return;
    const form=new FormData(event.currentTarget),text=(k:string)=>String(form.get(k)??'').trim();
    if(form.get('synthetic')!=='on')return;
    const amountCents=kind==='reversal'?null:cents(text('amount'));
    if(kind!=='reversal'&&amountCents===null){setError('Enter a positive USD amount with no more than two decimals.');return;}
    save({id,path:ref(id)+'/entries'+ref(crypto.randomUUID()),kind:'propose',body:{
      kind,amountCents,relatedId:kind==='obligation'?null:text('related'),method:kind==='historical_credit'?text('method'):null,
      sourceRef:text('reference'),recordedOn:text('date'),note:text('note'),syntheticOnlyConfirmed:true,
    }});
  }
  function seal(event:FormEvent<HTMLFormElement>,id:string,entry:Entry){
    event.preventDefault();
    if(!entry.canSeal||pending.current||new FormData(event.currentTarget).get('internal')!=='on')return;
    save({id,path:ref(id)+'/entries'+ref(entry.id)+'/seal',kind:'seal',body:{digest:entry.digest,internalOnlyConfirmed:true}});
  }
  const locked=busy||Boolean(retry);
  const related=activeIntake?.entries.filter(e=>e.sealedAt&&e.kind===(kind==='historical_credit'?'obligation':'historical_credit'));
  return <section aria-label="Synthetic internal accounting evidence" style={card}>
    <h2 style={{margin:0}}>Synthetic accounting evidence</h2>
    <p>Training evidence only. Do not enter real account data, checks or payments. Nothing is billed, deposited or posted. Comparison totals are not balances due.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same evidence operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Reload evidence intake list</button>
    <label style={field}>Open saved intake<select style={{width:'100%',minWidth:0}} value={activeIntake?.intake.id??''} disabled={locked}
      onChange={event=>choose(event.target.value)}>
      <option value="">Select verified intake</option>
      {overview?.intakes.map(i=><option key={i.id} value={i.id}>{overview.units.find(u=>u.id===i.unitId)?.name??'Verified unit'} · {i.asOf}</option>)}
    </select></label>
    {!activeIntake&&overview&&<form style={card} onSubmit={open}>
      <label style={field}>Exact property unit<select required value={unit} disabled={locked}
        onChange={event=>{setUnit(event.target.value);setPin(null);}}>
        <option value="">Select an active unit</option>{overview.units.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
      </select></label>
      <label style={field}>Owner designation as of<input required type="date" value={asOf} disabled={locked}
        onChange={event=>{setAsOf(event.target.value);setPin(null);}}/></label>
      <button type="button" style={buttonStyles.secondary} disabled={locked||!unit||!asOf} onClick={designation}>Verify designation receipt</button>
      {pin?.receiptId?<p style={wrap}>Verified designation: {pin.receiptId}</p>:pin?<p>No verified owner designation on this date.</p>:null}
      <label><input type="checkbox" name="synthetic" required disabled={locked}/> I am entering synthetic training evidence only.</label>
      <button style={buttonStyles.primary} disabled={locked||!pin?.receiptId}>Open synthetic intake</button>
    </form>}
    {activeIntake&&<div style={card}>
      <p style={wrap}>Owner designation receipt: {activeIntake.intake.ownerReceiptId} · As of {activeIntake.intake.asOf}</p>
      <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>choose(activeIntake.intake.id)}>Reload this evidence intake</button>
      <form key={activeIntake.intake.id+':'+activeIntake.entries.length+':'+kind} style={card} onSubmit={event=>propose(event,activeIntake.intake.id)}>
        <label style={field}>Evidence type<select value={kind} disabled={locked} onChange={event=>setKind(event.target.value as Kind)}>
          {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        </select></label>
        {kind!=='obligation'&&<label style={field}>Related sealed evidence<select name="related" required defaultValue="" disabled={locked}>
          <option value="">Select sealed evidence</option>{related?.map(e=><option key={e.id} value={e.id}>{e.sourceRef} · {dollars(e.amountCents)}</option>)}
        </select></label>}
        {kind!=='reversal'&&<label style={field}>Synthetic evidence amount (USD)<input name="amount" inputMode="decimal" required disabled={locked}/></label>}
        {kind==='historical_credit'&&<label style={field}>Historical method<select name="method" defaultValue="" required disabled={locked}>
          <option value="">Select a recorded method</option><option value="cash">Cash reference</option><option value="check">Check reference</option>
        </select></label>}
        <label style={field}>Synthetic source reference<input name="reference" required minLength={4} maxLength={100} disabled={locked}/></label>
        <label style={field}>Historical evidence date<input name="date" type="date" required disabled={locked}/></label>
        <label style={field}>Internal evidence notes<textarea name="note" required minLength={8} maxLength={600} rows={3} disabled={locked}/></label>
        <label><input name="synthetic" type="checkbox" required disabled={locked}/> This evidence is synthetic and will not be posted.</label>
        <button style={buttonStyles.primary} disabled={locked}>Propose evidence for independent review</button>
      </form>
      <section aria-label="Evidence review queue" style={card}>
        <h3>Evidence review queue</h3>
        {activeIntake.entries.map(entry=><article key={entry.id} style={card}>
          <p style={wrap}>{labels[entry.kind]} · {dollars(entry.amountCents)} · {entry.sourceRef}</p>
          <p style={wrap}>{entry.note}</p>
          <p style={wrap}>{entry.sealHash?'Sealed evidence: '+entry.sealHash:'Pending evidence digest: '+entry.digest}</p>
          {entry.canSeal&&<form style={field} onSubmit={event=>seal(event,activeIntake.intake.id,entry)}>
            <label><input name="internal" required type="checkbox" disabled={locked}/> I independently reviewed this exact synthetic evidence.</label>
            <button style={buttonStyles.primary} disabled={locked}>Seal internal evidence</button>
          </form>}
        </article>)}
      </section>
      <section aria-label="Redacted synthetic statement" style={card}>
        <h3>Redacted synthetic statement</h3>
        <p>Obligation evidence: {dollars(activeIntake.statement.obligationEvidenceCents)}</p>
        <p>Historical credit evidence: {dollars(activeIntake.statement.historicalCreditCents)}</p>
        <p>Reversal evidence: {dollars(activeIntake.statement.reversalEvidenceCents)}</p>
        <p>Unmatched evidence: {dollars(activeIntake.statement.unmatchedEvidenceCents)} (not a balance due)</p>
        <ul style={{paddingInlineStart:20}}>{activeIntake.statement.entries.map(row=><li key={row.id} style={wrap}>
          {labels[row.kind]} · {row.recordedOn} · {dollars(row.amountCents)} · Seal {row.sealHash}</li>)}</ul>
      </section>
    </div>}
  </section>;
}
