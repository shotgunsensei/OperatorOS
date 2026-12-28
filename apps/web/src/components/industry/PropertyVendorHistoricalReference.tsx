'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyVendorFundAllocation from './PropertyVendorFundAllocation';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
const root='/api/modules/hoa-property-management/vendor-historical-refs';
const card={...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const ref=(id:string)=>'/'+encodeURIComponent(id);
type Source={id:string;invoiceReference:string;quoteCents:number;invoiceCents:number;sourceDigest:string};
type Entry={id:string;reviewId:string;referenceCode:string;amountCents:number;occurredOn:string;digest:string;verifiedAt:string|null;
  verificationHash:string|null;verificationNote:string|null};
type Detail={reference:Entry;canVerify:boolean};
type Overview={reviewedInvoices:Source[];refs:Entry[]};
type Pending={id:string;path:string;body:unknown;kind:'record'|'verify'};
const money=(cents:number)=>'$'+Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0');
const errors:Record<number,string>={400:'Check the opaque reference, amount and historical date.',401:'Sign in again.',
  403:'Current HOA manager access is required.',404:'This historical evidence is not available.',
  409:'The source, amount, date or independent reviewer did not qualify. Reload recent evidence.'};
class HistoryError extends Error{constructor(readonly status:number){super(errors[status]??'Could not confirm the operation.');}}
function parseCents(value:string){
  if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value))return null;
  const [d,f='']=value.split('.');
  const cents=Number(d)*100+Number(f.padEnd(2,'0'));
  return cents>=1&&cents<=100000000?cents:null;
}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new HistoryError(403);
  const res=await fetch(root+path,{method:body===undefined?'GET':'PUT',signal,credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new HistoryError(403);
  if(!res.ok)throw new HistoryError(res.status);
  return await res.json() as T;
}

/** Private history evidence. Mount only after the unfenced HOA manager gate. */
export default function PropertyVendorHistoricalReference({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [overview,setOverview]=useState<Overview|null>(null);
  const [detail,setDetail]=useState<Detail|null>(null);
  const [sourceId,setSourceId]=useState('');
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
        if(cause instanceof HistoryError&&[401,403].includes(cause.status)){
          setOverview(null);setDetail(null);setSourceId('');setRetry(null);pending.current=null;
        }
        if(cause instanceof HistoryError&&[404,409].includes(cause.status))setDetail(null);
        setError(cause instanceof HistoryError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const load=useCallback(async(signal:AbortSignal)=>{
    const data=await request<Overview>(tenantId,'',signal);
    if(!signal.aborted){setOverview(data);setSourceId(prior=>data.reviewedInvoices.some(item=>item.id===prior)?prior:'');}
  },[tenantId]);
  const refresh=useCallback(()=>void run(load),[run,load]);
  useEffect(()=>{refresh();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[refresh]);
  async function read(id:string,signal:AbortSignal){
    const next=await request<Detail>(tenantId,ref(id),signal);
    if(!signal.aborted)setDetail(next);
  }
  function choose(id:string){setDetail(null);if(id)void run(signal=>read(id,signal));}
  function save(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      try{await request(tenantId,draft.path,signal,draft.body);}
      catch(cause){
        if(!signal.aborted){
          if(cause instanceof HistoryError&&[400,401,403,404,409].includes(cause.status)){pending.current=null;setRetry(null);}
          else setRetry(draft);
        }
        throw cause;
      }
      if(signal.aborted)return;
      pending.current=null;setRetry(null);setDetail(null);
      setNotice(draft.kind==='record'?'Historical reference recorded; independent review is pending.':'Independent historical evidence verification recorded. No funds moved.');
      await read(draft.id,signal);await load(signal);
    });
  }
  const locked=busy||Boolean(retry),source=overview?.reviewedInvoices.find(item=>item.id===sourceId);
  const selected=detail?.reference;
  function propose(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!source||pending.current)return;
    const fields=new FormData(event.currentTarget),readString=(key:string)=>String(fields.get(key)??'').trim();
    if(fields.get('evidence')!=='on')return;
    const amountCents=parseCents(readString('amount'));
    if(amountCents!==source.invoiceCents){setError('Enter the exact reviewed invoice amount. This workflow does not handle partial references.');return;}
    const id=crypto.randomUUID();
    save({id,path:ref(id),kind:'record',body:{reviewId:source.id,sourceDigest:source.sourceDigest,referenceCode:readString('reference'),
      amountCents,occurredOn:readString('date'),evidenceOnlyConfirmed:true}});
  }
  function verify(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!selected||!detail?.canVerify||pending.current)return;
    const data=new FormData(event.currentTarget);
    if(data.get('independent')!=='on')return;
    save({id:selected.id,path:ref(selected.id)+'/verify',kind:'verify',
      body:{digest:selected.digest,note:String(data.get('note')??'').trim(),evidenceOnlyConfirmed:true}});
  }
  return <section style={card} aria-label="Historical vendor reference review">
    <h2 style={{margin:0}}>Historical vendor payment evidence</h2>
    <p>Record a reference that already exists. This does not confirm bank or provider settlement, move money, or post to a financial ledger.</p>
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<button style={buttonStyles.primary} disabled={busy} type="button" onClick={()=>save(retry)}>Retry this exact historical operation</button>}
    <button style={buttonStyles.secondary} type="button" disabled={locked} onClick={refresh}>Reload eligible invoices and evidence</button>
    {overview&&<form style={card} onSubmit={propose}>
      <label style={field}>Reviewed invoice<select style={{width:'100%',minWidth:0}} value={sourceId} required disabled={locked}
        onChange={event=>setSourceId(event.target.value)}>
        <option value="">Select an accepted and internally reviewed invoice</option>
        {overview.reviewedInvoices.map(item=><option key={item.id} value={item.id}>{item.invoiceReference} · {money(item.invoiceCents)}</option>)}
      </select></label>
      {source&&<p>Quote {money(source.quoteCents)} · Reviewed invoice {money(source.invoiceCents)}</p>}
      <label style={field}>Opaque internal reference<input name="reference" required minLength={4} maxLength={100} disabled={locked}/></label>
      <small>No bank, card, check or account numbers. Use a verified internal reference code only.</small>
      <label style={field}>Historical amount (USD)<input name="amount" inputMode="decimal" required disabled={locked}/></label>
      <label style={field}>Historical occurrence date<input name="date" type="date" min="2000-01-01" max={new Date().toISOString().slice(0,10)}
        required disabled={locked}/></label>
      <label><input name="evidence" type="checkbox" required disabled={locked}/> I checked an existing historical reference. This records evidence only.</label>
      <button style={buttonStyles.primary} disabled={locked||!source}>Record historical reference</button>
    </form>}
    <label style={field}>Open saved historical reference<select style={{width:'100%',minWidth:0}} value={selected?.id??''}
      disabled={locked} onChange={event=>choose(event.target.value)}>
      <option value="">Select recorded evidence</option>
      {overview?.refs.map(row=><option key={row.id} value={row.id}>{row.referenceCode} · {row.verifiedAt?'Internally verified':'Awaiting independent reviewer'}</option>)}
    </select></label>
    {selected&&<section aria-label="Historical reference evidence detail" style={card}>
      <h3 style={{margin:0}}>{selected.verifiedAt?'Internally verified evidence':'Awaiting independent reviewer'}</h3>
      <p style={wrap}>Reference {selected.referenceCode} · {money(selected.amountCents)} · {selected.occurredOn}</p>
      <p style={wrap}>Evidence digest: {selected.digest}</p>
      {selected.verificationHash&&<p style={wrap}>Verification receipt: {selected.verificationHash} · {selected.verificationNote}</p>}
      {!selected.verifiedAt&&!detail?.canVerify&&<p>A different eligible manager who did not record the quote or invoice must verify this evidence.</p>}
      {detail?.canVerify&&<form style={field} onSubmit={verify}>
        <label style={field}>Independent verification note<textarea name="note" rows={3} required minLength={8} maxLength={300} disabled={locked}/></label>
        <label><input name="independent" type="checkbox" required disabled={locked}/> I separately reviewed the exact historical reference. No bank status is confirmed.</label>
        <button style={buttonStyles.primary} disabled={locked}>Verify historical evidence</button>
      </form>}
      {selected.verifiedAt&&selected.verificationHash&&<PropertyVendorFundAllocation key={selected.id+':'+selected.verificationHash} tenantId={tenantId} source={selected} disabled={locked}/>}
      <button style={buttonStyles.secondary} type="button" disabled={locked} onClick={()=>choose(selected.id)}>Reload historical reference</button>
    </section>}
  </section>;
}
