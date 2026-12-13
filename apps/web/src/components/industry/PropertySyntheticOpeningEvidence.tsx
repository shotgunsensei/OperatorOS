'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/synthetic-opening-evidence';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Intake={id:string;unitId:string;unitName:string;ownerReceiptId:string;asOf:string};
type Opening={id:string;unitId:string;ownerReceiptId:string;asOf:string;openingCents:number;sourceCode:string;note:string;digest:string;reviewedAt:string|null};
type Statement={id:string;unitId:string;ownerReceiptId:string;asOf:string;openingCents:number;reviewedAt:string;reviewHash:string;nonPosting:true};
type Detail={opening:Opening;statement:Statement|null;canReview:boolean};
type Overview={intakes:Intake[];openings:Array<{id:string;unitId:string;asOf:string;reviewedAt:string|null}>};
type Pending={id:string;path:string;body:unknown;kind:'open'|'review'};
const errors:Record<number,string>={400:'Check the exact signed amount and synthetic reference.',401:'Sign in again.',403:'Current HOA manager access is required.',
  404:'The synthetic opening view is unavailable.',409:'The exact evidence, owner designation, or independent reviewer did not qualify.'};
class OpeningError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
function parseCents(value:string){
  if(!/^-?(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value))return null;
  const [d,f='']=value.replace(/^-/,'').split('.');
  const unsigned=Number(d)*100+Number(f.padEnd(2,'0'));
  if(unsigned>100000000)return null;
  return value.startsWith('-')&&unsigned!==0?-unsigned:unsigned;
}
const display=(n:number)=>(n<0?'-':'')+'$'+Math.floor(Math.abs(n)/100)+'.'+String(Math.abs(n)%100).padStart(2,'0');
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new OpeningError(403);
  const res=await fetch(root+path,{method:body===undefined?'GET':'PUT',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new OpeningError(403);
  if(!res.ok)throw new OpeningError(res.status);
  return await res.json() as T;
}

/** Guarded synthetic/disposable-only manager desk. Never render in public or production. */
export default function PropertySyntheticOpeningEvidence({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Overview|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [intakeId,setIntakeId]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [retry,setRetry]=useState<Pending|null>(null);
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNote('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof OpeningError&&[401,403,404].includes(cause.status)){
          setOverview(null);setDetail(null);setIntakeId('');setRetry(null);pending.current=null;
        }
        if(cause instanceof OpeningError&&cause.status===409)setDetail(null);
        setError(cause instanceof OpeningError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const data=await request<Overview>(tenantId,'',signal);
    if(!signal.aborted){setOverview(data);setIntakeId(id=>data.intakes.some(row=>row.id===id)?id:'');}
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[run,load]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const item=await request<Detail>(tenantId,ref(id),signal);
    if(!signal.aborted)setDetail(item);
  }
  function choose(id:string){setDetail(null);if(id)void run(signal=>read(id,signal));}
  function save(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof OpeningError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setDetail(null);
      setNote(draft.kind==='open'?'Opening fact recorded for independent review.':'Approved synthetic opening statement. No ledger post.');
      await read(draft.id,signal);await load(signal);
    });
  }
  const selected=overview?.intakes.find(row=>row.id===intakeId),opening=detail?.opening,locked=busy||Boolean(retry);
  function propose(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!selected||pending.current)return;
    const data=new FormData(event.currentTarget);
    if(data.get('synthetic')!=='on')return;
    const n=parseCents(String(data.get('opening')??'').trim());
    if(n===null){setError('Use an exact signed dollar amount with up to two decimal places.');return;}
    const id=crypto.randomUUID();
    save({id,path:'/intakes'+ref(selected.id)+'/openings'+ref(id),kind:'open',body:{expectedOwnerReceiptId:selected.ownerReceiptId,
      openingCents:n,sourceCode:String(data.get('source')??'').trim(),note:String(data.get('note')??'').trim(),syntheticOnlyConfirmed:true}});
  }
  function approve(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!opening||!detail?.canReview||pending.current)return;
    if(new FormData(event.currentTarget).get('independent')!=='on')return;
    save({id:opening.id,path:ref(opening.id)+'/review',kind:'review',body:{digest:opening.digest,syntheticOnlyConfirmed:true}});
  }
  return <section aria-label="Synthetic historical opening cents" style={card}>
    <h2 style={{margin:0}}>Synthetic historical opening cents</h2>
    <p>Disposable test data only. An opening fact is not a fee, balance due, payment, or ledger posting. Never enter real data.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{note&&<p role="status">{note}</p>}
    {retry&&<button type="button" style={buttonStyles.primary} disabled={busy} onClick={()=>save(retry)}>Retry the same synthetic operation</button>}
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={refresh}>Reload synthetic opening list</button>
    {!!overview?.intakes.length&&<form style={card} onSubmit={propose}>
      <label style={field}>Verified unit and dated owner intake<select style={{width:'100%',minWidth:0}} value={intakeId} disabled={locked} required
        onChange={event=>setIntakeId(event.target.value)}>
        <option value="">Select a scoped synthetic intake</option>{overview.intakes.map(i=><option key={i.id} value={i.id}>{i.unitName} · {i.asOf}</option>)}
      </select></label>
      {selected&&<p style={wrap}>Owner designation receipt: {selected.ownerReceiptId}</p>}
      <label style={field}>Historical opening amount (signed USD)<input name="opening" placeholder="-125.07, 0, or 125.07" required disabled={locked}/></label>
      <label style={field}>Opaque synthetic source code<input name="source" minLength={4} maxLength={100} required disabled={locked}/></label>
      <label style={field}>Synthetic evidence note<textarea name="note" minLength={8} maxLength={500} rows={3} required disabled={locked}/></label>
      <label><input name="synthetic" type="checkbox" required disabled={locked}/> This exact opening fact is synthetic; nothing will be posted.</label>
      <button style={buttonStyles.primary} disabled={locked||!selected}>Record exact opening fact</button>
    </form>}
    <label style={field}>Open recorded opening evidence<select style={{width:'100%',minWidth:0}} value={opening?.id??''} disabled={locked}
      onChange={event=>choose(event.target.value)}>
      <option value="">Select a saved opening fact</option>{overview?.openings.map(r=><option key={r.id} value={r.id}>
        {r.asOf} · {r.reviewedAt?'Independently approved':'Awaiting independent review'} · {r.id}</option>)}
    </select></label>
    {opening&&detail&&<section aria-label="Opening evidence review" style={card}>
      <h3>{opening.reviewedAt?'Independently approved opening':'Awaiting independent review'}</h3>
      <p>Opening amount: {display(opening.openingCents)} · {opening.asOf}</p>
      <p style={wrap}>Internal source: {opening.sourceCode} · {opening.note}</p>
      <p style={wrap}>Exact evidence digest: {opening.digest}</p>
      {detail.canReview&&<form style={field} onSubmit={approve}>
        <label><input name="independent" type="checkbox" required disabled={locked}/> I independently reviewed this exact synthetic opening fact.</label>
        <button style={buttonStyles.primary} disabled={locked}>Approve synthetic opening statement</button>
      </form>}
      {!detail.statement&&<p>The redacted statement is unavailable until independent approval.</p>}
    </section>}
    {detail?.statement&&<section aria-label="Approved redacted opening statement" style={card}>
      <h3>Approved redacted opening statement</h3>
      <p>As of {detail.statement.asOf}: {display(detail.statement.openingCents)} ({detail.statement.openingCents} cents)</p>
      <p style={wrap}>Unit reference: {detail.statement.unitId} · Owner receipt: {detail.statement.ownerReceiptId}</p>
      <p style={wrap}>Independent review receipt: {detail.statement.reviewHash}</p>
      <small>Synthetic historical opening fact only. Not a balance due, charge, or current owner statement.</small>
    </section>}
  </section>;
}
