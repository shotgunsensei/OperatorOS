'use client';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import PropertyAssessmentPendingDesk from './PropertyAssessmentPendingDesk';
import PropertyReceivableReviewEntry from './PropertyReceivableReviewEntry';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';

const root='/api/modules/hoa-property-management/assessment-reviews';
const card={...cardStyle,display:'grid',gap:space.sm,padding:space.md,minWidth:0} as const;
const field={display:'grid',gap:4,minWidth:0} as const;
const wrap={overflowWrap:'anywhere',whiteSpace:'pre-wrap'} as const;
const reference=(id:string)=>'/'+encodeURIComponent(id);
const printableCents=(c:number)=>'$'+Math.floor(c/100)+'.'+String(c%100).padStart(2,'0');
type Unit={id:string;name:string};
type NamedAssessment={id:string;label:string;effectiveOn:string};
type Pin={unitId:string;ownershipReceiptId:string};
const scopeReasons={outside_scope:'Outside this planning scenario',ownership_review_needed:'Ownership review needed',unit_record_review_needed:'Unit record review needed',separate_scenario:'Separate planning scenario'};
type ScopeReason=keyof typeof scopeReasons;
type Exclusion={unitId:string;reason:ScopeReason};
type PlanningScope={scopeDigest:string;excluded:(Exclusion&{unitVersion:number;unitLabel:string})[];planningOnly:true};
type Review={id:string;effectiveOn:string;label:string;centsPerUnit:number;totalCents:number;units:Pin[];state:'previewed'|'approved';
  reviewDigest:string;createdAt:string;approvedAt:string|null;receivableSourceReviewAvailable?:true;planningScope?:PlanningScope};
type Preview={label:string;effectiveOn:string;centsPerUnit:number;unitIds:string[];excludedUnits?:Exclusion[]};
type Pending={kind:'preview';id:string;body:Preview}|{kind:'confirm';id:string;body:{reviewDigest:string;scopeDigest?:string;internalOnlyConfirmed:true}};
class ReviewError extends Error{
  constructor(readonly status:number){super(({
    400:'Check the date, unit selection and dollar amount.',
    401:'Sign in again.',
    403:'Current HOA manager access is required.',
    404:'A selected unit or saved review is not available.',
    409:'Ownership changed or a selected unit has no qualifying owner on this date. Reload choices and create a fresh preview.',
  } as Record<number,string>)[status]??'Could not confirm the operation. Retry the same request.');}
}
function parseCents(value:string){
  if(!/^(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(value))return null;
  const [d,f='']=value.split('.');
  const cents=Number(d)*100+Number(f.padEnd(2,'0'));
  return Number.isInteger(cents)&&cents>=1&&cents<=1000000?cents:null;
}
async function request<T>(tenantId:string,path:string,signal:AbortSignal,body?:unknown):Promise<T>{
  if(getActiveTenantId()!==tenantId)throw new ReviewError(403);
  const result=await fetch(root+path,{method:body===undefined?'GET':'PUT',signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    headers:{'X-Tenant-Id':tenantId,...(body===undefined?{}:{'Content-Type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(getActiveTenantId()!==tenantId)throw new ReviewError(403);
  if(!result.ok)throw new ReviewError(result.status);
  return await result.json() as T;
}

async function downloadApprovedReceipt(tenantId:string,reviewId:string,signal:AbortSignal){
  // Obtain current authorization and the authoritative finalized receipt; never export stale component state.
  const receipt=await request<Review>(tenantId,reference(reviewId),signal);
  if(signal.aborted)return;
  if(receipt.state!=='approved'||!receipt.approvedAt)throw new ReviewError(409);
  const approved={kind:'HOA_INTERNAL_ASSESSMENT_REVIEW_RECEIPT',heading:'Internal review only. No billing or accounting posting.',
    id:receipt.id,label:receipt.label,effectiveOn:receipt.effectiveOn,centsPerUnit:receipt.centsPerUnit,totalCents:receipt.totalCents,
    approvedAt:receipt.approvedAt,reviewDigest:receipt.reviewDigest,
    units:receipt.units.map(unit=>({unitId:unit.unitId,ownershipReceiptId:unit.ownershipReceiptId})),...(receipt.planningScope?{planningScope:receipt.planningScope}:{})};
  const url=URL.createObjectURL(new Blob([JSON.stringify(approved,null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a');
  a.href=url;a.download='hoa-internal-review-'+receipt.id+'.json';document.body.append(a);a.click();a.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}

/** Mount only for a server-confirmed, unfenced HOA manager. */
export default function PropertyAssessmentReviewDesk({tenantId}:{tenantId:string}){
  return <Desk tenantId={tenantId} key={tenantId}/>;
}
function Desk({tenantId}:{tenantId:string}){
  const [agingChoices,setAgingChoices]=useState<{items:NamedAssessment[];more:boolean}>({items:[],more:false});
  const [units,setUnits]=useState<Unit[]|null>(null);
  const [selected,setSelected]=useState<string[]>([]);
  const [excluded,setExcluded]=useState<Record<string,ScopeReason>>({});
  const [current,setCurrent]=useState<Review|null>(null);
  const [stale,setStale]=useState(false);
  const [retry,setRetry]=useState<Pending|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const active=useRef<AbortController|null>(null);
  const pending=useRef<Pending|null>(null);
  const run=useCallback(async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(active.current)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setNotice('');
    try{await fn(controller.signal);}
    catch(cause){
      if(!controller.signal.aborted){
        if(cause instanceof ReviewError&&[401,403].includes(cause.status)){setCurrent(null);setUnits(null);setAgingChoices({items:[],more:false});setSelected([]);setExcluded({});setRetry(null);pending.current=null;}
        setError(cause instanceof ReviewError?cause.message:'Could not confirm the operation. Retry the same request.');
      }
    }finally{if(active.current===controller){active.current=null;if(!controller.signal.aborted)setBusy(false);}}
  },[]);
  const loadUnits=useCallback(()=>void run(async signal=>{
    const result=await request<{units:Unit[];agingAssessments?:NamedAssessment[];moreAgingAssessments?:boolean}>(tenantId,'/routing-options',signal);
    if(!signal.aborted){setUnits(result.units);setAgingChoices({items:result.agingAssessments??[],more:result.moreAgingAssessments===true});setSelected(ids=>ids.filter(id=>result.units.some(unit=>unit.id===id)));setExcluded(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>result.units.some(unit=>unit.id===id))));}
  }),[run,tenantId]);
  useEffect(()=>{loadUnits();return()=>{active.current?.abort();active.current=null;pending.current=null;};},[loadUnits]);
  function reset(){
    if(pending.current)return;
    setStale(false);setCurrent(null);loadUnits();
  }
  function save(draft:Pending){
    pending.current=draft;
    void run(async signal=>{
      try{
        const path=reference(draft.id)+(draft.kind==='confirm'?'/confirm':'');
        const review=await request<Review>(tenantId,path,signal,draft.body);
        if(signal.aborted)return;
        if(draft.kind==='preview'&&draft.body.excludedUnits){
          const scope=review.planningScope;
          if(review.id!==draft.id||!scope||scope.planningOnly!==true||!Array.isArray(scope.excluded)||
            scope.excluded.length!==draft.body.excludedUnits.length||!draft.body.excludedUnits.every(e=>scope.excluded.filter(p=>p.unitId===e.unitId&&p.reason===e.reason).length===1))
            throw Error('Exact planning scope not confirmed.');
        }
        if(draft.kind==='confirm'&&draft.body.scopeDigest&&review.planningScope?.scopeDigest!==draft.body.scopeDigest)throw Error('Exact planning scope approval not confirmed.');
        pending.current=null;setRetry(null);setStale(false);setCurrent(review);
        setNotice(review.state==='approved'?'Internal review approved. No charges or balances were created.':'Preview sealed. Review the inputs before approving.');
      }catch(cause){
        if(!signal.aborted){
          if(cause instanceof ReviewError&&[400,401,403,404,409].includes(cause.status)){
            pending.current=null;setRetry(null);
            if(draft.kind==='confirm'&&[404,409].includes(cause.status))setStale(true);
          }else setRetry(draft);
        }
        throw cause;
      }
    });
  }
  function preview(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(pending.current||!selected.length)return;
    const data=new FormData(event.currentTarget),centsPerUnit=parseCents(String(data.get('amount')??'').trim());
    if(centsPerUnit===null){setError('Enter a per-unit amount from $0.01 to $10,000.00 with no more than two decimal places.');return;}
    save({kind:'preview',id:crypto.randomUUID(),body:{
      label:String(data.get('label')??'').trim(),effectiveOn:String(data.get('effective')??''),centsPerUnit,unitIds:[...selected],
      ...(Object.keys(excluded).length?{excludedUnits:Object.entries(excluded).map(([unitId,reason])=>({unitId,reason}))}:{})
    }});
  }
  function confirm(event:FormEvent<HTMLFormElement>,review:Review){
    event.preventDefault();if(pending.current||stale||review.state!=='previewed')return;
    if(new FormData(event.currentTarget).get('internal')!=='on')return;
    save({kind:'confirm',id:review.id,body:{reviewDigest:review.reviewDigest,internalOnlyConfirmed:true,...(review.planningScope?{scopeDigest:review.planningScope.scopeDigest}:{})}});
  }
  function openExisting(id:string){
    if(!id||pending.current)return;
    void run(async signal=>{
      const saved=await request<Review>(tenantId,reference(id),signal);
      if(!signal.aborted){setCurrent(saved);setStale(false);}
    });
  }
  function recover(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    openExisting(String(new FormData(event.currentTarget).get('reference')??'').trim());
  }
  return <section style={card} aria-label="Internal HOA assessment reviews">
    <h2 style={{margin:0}}>Internal assessment review</h2>
    <p>This review does not bill anyone, change balances, post to accounting or send messages.</p>
    {units&&!current&&!retry&&<PropertyAssessmentPendingDesk tenantId={tenantId} units={units} onOpen={openExisting}/>}
    {busy&&<p role="status">Working…</p>}{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<div style={card}><p>The original request may have succeeded. Retry the same request rather than creating a duplicate.</p>
      <button type="button" disabled={busy} style={buttonStyles.primary} onClick={()=>save(retry)}>
        {retry.kind==='confirm'?'Retry the same approval':'Retry the same preview'}
      </button></div>}
    {!units&&!busy&&<button type="button" style={buttonStyles.secondary} disabled={Boolean(retry)} onClick={loadUnits}>Reload unit choices</button>}
    {units&&!current&&<form style={card} onSubmit={preview}>
      <label style={field}>Review title<input name="label" minLength={4} maxLength={120} required disabled={busy||Boolean(retry)}/></label>
      <label style={field}>Ownership effective date<input name="effective" type="date" min="2000-01-01" max="2099-12-31" required disabled={busy||Boolean(retry)}/></label>
      <label style={field}>Amount per selected unit (USD)<input name="amount" inputMode="decimal" required placeholder="42.67" disabled={busy||Boolean(retry)}/></label>
      <fieldset style={{minWidth:0}}><legend>Select units explicitly ({selected.length} selected, up to 100)</legend>
        {!units.length&&<p>No active property units are available.</p>}
        {units.map(unit=><label key={unit.id} style={{display:'block',marginBlock:6,overflowWrap:'anywhere'}}>
          <input type="checkbox" checked={selected.includes(unit.id)}
            disabled={busy||Boolean(retry)||(selected.length+Object.keys(excluded).length>=100&&!selected.includes(unit.id)&&!excluded[unit.id])}
            onChange={event=>{const checked=event.target.checked;setSelected(ids=>checked?[...ids,unit.id]:ids.filter(id=>id!==unit.id));if(checked)setExcluded(previous=>Object.fromEntries(Object.entries(previous).filter(([id])=>id!==unit.id)));}}/> {unit.name}
        </label>)}
      </fieldset>
      <details style={card}><summary>Explicit planning exclusions ({Object.keys(excluded).length})</summary>
        <p>Optional named units considered but excluded from this scenario only. These are not exemptions, waivers or decisions about liability.</p>
        {units.filter(unit=>!selected.includes(unit.id)).map(unit=><label key={unit.id} style={field}>{unit.name} planning reason
          <select value={excluded[unit.id]??''} disabled={busy||Boolean(retry)||selected.length+Object.keys(excluded).length>=100&&!excluded[unit.id]}
            onChange={e=>{const value=e.target.value as ScopeReason|'';setExcluded(previous=>value?{...previous,[unit.id]:value}:Object.fromEntries(Object.entries(previous).filter(([id])=>id!==unit.id)));}}>
            <option value="">Not part of this scenario</option>{Object.entries(scopeReasons).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </select></label>)}
        <small>Only explicitly selected planning exclusions are saved. No ownership or payment information is inferred for these units.</small>
      </details>
      <button style={buttonStyles.primary} disabled={busy||Boolean(retry)||!selected.length}>Create sealed preview</button>
    </form>}
    {!current&&agingChoices.items.length>0&&<div style={card}>
      <label style={field}>Approved assessments with reviewed source evidence
       <select style={{width:'100%',minWidth:0}} disabled={busy||Boolean(retry)} value=""
         onChange={event=>openExisting(event.target.value)}>
        <option value="">Select an approved assessment</option>
        {agingChoices.items.map(item=><option key={item.id} value={item.id}>{item.label} · {item.effectiveOn} · {item.id.slice(-6)}</option>)}
       </select>
      </label>
      {agingChoices.more&&<small>Showing the 50 most recent eligible reviewed assessments.</small>}
    </div>}
    {!current&&<details><summary>Open a saved review</summary>
      <form style={card} onSubmit={recover}>
        <label style={field}>Review reference<input name="reference" required disabled={busy||Boolean(retry)}/></label>
        <button style={buttonStyles.secondary} disabled={busy||Boolean(retry)}>Load saved review</button>
      </form>
    </details>}
    {current&&<section style={card} aria-label="Sealed review inputs">
      <h3 style={{margin:0,overflowWrap:'anywhere'}}>{current.label}</h3>
      <p><strong>{current.state==='approved'?'Approved internal review':stale?'Stale preview':'Sealed preview'}</strong></p>
      <p>Effective {current.effectiveOn} · {printableCents(current.centsPerUnit)} each · {printableCents(current.totalCents)} total</p>
      <p style={wrap}>Review reference: {current.id}</p>
      <p style={wrap}>Snapshot digest: {current.reviewDigest}</p>
      <ul style={{paddingInlineStart:18}}>{current.units.map(pin=><li key={pin.unitId} style={wrap}>
        {units?.find(unit=>unit.id===pin.unitId)?.name??pin.unitId}<br/>Ownership receipt: {pin.ownershipReceiptId}
      </li>)}</ul>
      {current.planningScope&&<section style={card} aria-label="Confirmed planning exclusions">
        <h4>Explicit planning exclusions only</h4><p>No legal exemption, amount owed or charge is inferred. This scoped planning scenario cannot enter receivable source review.</p>
        <ul>{current.planningScope.excluded.map(p=><li key={p.unitId}>{p.unitLabel}: {scopeReasons[p.reason]} (unit version {p.unitVersion})</li>)}</ul>
        <p style={wrap}>Planning scope digest: {current.planningScope.scopeDigest}</p>
      </section>}
      {current.state==='previewed'&&!stale&&<form style={field} onSubmit={event=>confirm(event,current)}>
        <label><input type="checkbox" name="internal" required disabled={busy||Boolean(retry)}/> I verified these selected units, ownership receipts and amounts{current.planningScope?', and the explicit planning exclusions':''}. Approval records an internal review only.</label>
        <button style={buttonStyles.primary} disabled={busy||Boolean(retry)}>Approve internal review</button>
      </form>}
      {stale&&<p>Approval is locked for this snapshot. Recheck the effective ownership before making a new preview.</p>}
      {current.state==='approved'&&<>
        <p>Approved at <time dateTime={current.approvedAt??undefined}>{current.approvedAt}</time></p>
        <button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void run(signal=>downloadApprovedReceipt(tenantId,current.id,signal))}>
          Download approved receipt (JSON)
        </button>
        {current.receivableSourceReviewAvailable===true&&current.approvedAt&&<PropertyReceivableReviewEntry
          key={current.id+':'+current.reviewDigest} tenantId={tenantId} reviewId={current.id}
          units={current.units.flatMap(pin=>{const label=units?.find(unit=>unit.id===pin.unitId)?.name.trim();
            return label?[{id:pin.unitId,label}]:[];})}/>}
      </>}
      <button type="button" style={buttonStyles.secondary} disabled={busy||Boolean(retry)} onClick={reset}>
        Reload choices and start a fresh preview
      </button>
    </section>}
  </section>;
}
