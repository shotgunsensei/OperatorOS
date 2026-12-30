'use client';
import {useEffect,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {estimateDollarsToCents} from './field-service-reports';
type Line={requestId:string;commitmentId:string;amountCents:number;sourceReference:string;occurredOn:string};
type Draft={commitmentId:string;amount:string;sourceReference:string;occurredOn:string};
type Source={projectId:string;estimateId:string;estimateVersion:number;sourceSha256:string;budgetCents:number;actualCents:number;exposureCents:number;commitments:{id:string;title:string;amountCents:number;actualCents:number;released:boolean}[]};
type Review={projectId:string;estimateId:string;estimateVersion:number;sourceSha256:string;sha256:string;lines:Line[];budgetCents:number;priorActualCents:number;projectedActualCents:number;priorExposureCents:number;projectedExposureCents:number;projectedBudgetLeftCents:number;impacts:{commitmentId:string;title:string;priorActualCents:number;projectedActualCents:number;overCommitmentCents:number;released:boolean}[]};
const layout={...cardStyle,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const,padding:space.md},field={width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box' as const};
const money=(c:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
const today=()=>new Date().toISOString().slice(0,10);
export function ConstructionActualCostGroup({tenantId,projectId,estimateId,canWrite,onSaved}:{tenantId:string;projectId:string;estimateId:string;canWrite:boolean;onSaved:()=>void}){
 const [source,setSource]=useState<Source>(),[draft,setDraft]=useState<Draft[]>([]),[review,setReview]=useState<Review>(),[confirmed,setConfirmed]=useState(false),[pending,setPending]=useState<{sourceSha256:string;lines:Line[];expectedSha256:string;confirmedActualReferences:true}>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[tenantId,projectId,estimateId]);
 const path='/api/modules/permit-warranty/projects/'+encodeURIComponent(projectId)+'/estimates/'+encodeURIComponent(estimateId)+'/cost-controls/actual-cost-group';
 async function request(signal:AbortSignal,suffix='',body?:object){
  if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('Reopen the current organization.');
  const r=await fetch(path+suffix,{signal,method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const d=await r.json();if(signal.aborted||getActiveTenantId()!==tenantId)throw Error('The organization changed.');
  if(!r.headers.get('cache-control')?.includes('no-store'))throw Error('Exact private cost response not verified.');
  if(!r.ok){if([400,401,403,404,409].includes(r.status)){setSource(undefined);setReview(undefined);setPending(undefined);setConfirmed(false);throw Error(d.error??'The source ledger changed. Reload and review.');}throw Error('The original reviewed cost group is unconfirmed. Recover only the exact original request.');}return d;
 }
 async function run(fn:(signal:AbortSignal)=>Promise<void>){if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setError('');setNotice('');
  try{await fn(c.signal);}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:'Cost group could not be verified.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}}
 function load(){setSource(undefined);setReview(undefined);setConfirmed(false);void run(async signal=>{
  const d=await request(signal) as Source;
  if(d.projectId!==projectId||d.estimateId!==estimateId||!Number.isSafeInteger(d.estimateVersion)||!/^[a-f0-9]{64}$/.test(d.sourceSha256)||!Array.isArray(d.commitments)||d.commitments.length>300||d.commitments.some(c=>!c.id||!Number.isSafeInteger(c.amountCents)||!Number.isSafeInteger(c.actualCents)))throw Error('The exact accepted cost ledger could not be verified.');
  setSource(d);
 });}
 function change(i:number,k:keyof Draft,v:string){setDraft(old=>old.map((r,n)=>i===n?{...r,[k]:v}:r));setReview(undefined);setConfirmed(false);}
 function preview(){if(!source||!canWrite||pending||draft.length<1||draft.length>12)return;void run(async signal=>{
  const lines=draft.map(r=>({requestId:crypto.randomUUID(),commitmentId:r.commitmentId,amountCents:Number(estimateDollarsToCents(r.amount.trim())),sourceReference:r.sourceReference.trim(),occurredOn:r.occurredOn}));
  if(lines.some(r=>!r.commitmentId||!Number.isSafeInteger(r.amountCents)||r.amountCents<1||!r.sourceReference||!r.occurredOn))throw Error('Complete each actual cost line.');
  const data=await request(signal,'/review',{sourceSha256:source.sourceSha256,lines}),v=data.review as Review;
  if(v?.projectId!==projectId||v.estimateId!==estimateId||v.estimateVersion!==source.estimateVersion||v.sourceSha256!==source.sourceSha256||!/^[a-f0-9]{64}$/.test(v.sha256)||!Array.isArray(v.lines)||v.lines.length!==lines.length||
   lines.some((l,i)=>{const x=v.lines[i];return x?.requestId!==l.requestId||x.commitmentId!==l.commitmentId||x.amountCents!==l.amountCents||x.sourceReference!==l.sourceReference||x.occurredOn!==l.occurredOn;})||
   ![v.budgetCents,v.priorActualCents,v.projectedActualCents,v.priorExposureCents,v.projectedExposureCents,v.projectedBudgetLeftCents].every(Number.isSafeInteger)||!Array.isArray(v.impacts))throw Error('The exact projected cost review could not be verified.');
  setReview(v);setConfirmed(false);
 });}
 function apply(){if(!canWrite||(!pending&&(!review||!confirmed)))return;
  const c=pending??{sourceSha256:review!.sourceSha256,lines:review!.lines,expectedSha256:review!.sha256,confirmedActualReferences:true as const};setPending(c);
  void run(async signal=>{const d=await request(signal,'/apply',c);
   if(!Array.isArray(d.records)||d.records.length!==c.lines.length||new Set(d.records.map((r:{id:string})=>r.id)).size!==c.lines.length||c.lines.some((l,i)=>{const r=d.records[i],x=r?.data;return !r?.id||r.kind!=='actual_cost'||x?.projectId!==projectId||x.estimateId!==estimateId||x.commitmentId!==l.commitmentId||x.amountCents!==l.amountCents||x.sourceReference!==l.sourceReference||x.occurredOn!==l.occurredOn;}))throw Error('The original reviewed group is unconfirmed. Recover only the same exact request.');
   setPending(undefined);setSource(undefined);setDraft([]);setReview(undefined);setConfirmed(false);setNotice('Confirmed '+d.records.length+' native actual cost records. No payment, invoice verification or accounting posting occurred.');onSaved();
  });
 }
 return <section aria-label="Record reviewed actual cost lines" style={layout}>
  <h5>Record reviewed actual cost lines</h5><p>Enter actual documented incurred costs against their exact trade commitments. Review the projected exposure and variance before recording the native cost entries together. No payment or invoice approval is performed.</p>
  <button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={load}>Load current actual cost ledger</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {source&&<><p>Authorized budget {money(source.budgetCents)}; recorded actual {money(source.actualCents)}; exposure {money(source.exposureCents)}.</p>
   {source.commitments.length===0?<p>No native commitments. Record the actual written commitment first.</p>:<button type="button" style={buttonStyles.secondary} disabled={busy||!!pending||draft.length>=12} onClick={()=>{setReview(undefined);setConfirmed(false);setDraft(old=>[...old,{commitmentId:'',amount:'',sourceReference:'',occurredOn:''}]);}}>Add documented cost line</button>}
   {draft.map((r,i)=><fieldset key={i} style={{display:'grid',gap:8,minWidth:0}} disabled={busy||!!pending}><legend>Actual cost line {i+1}</legend>
    <label>Cost line {i+1} commitment<select style={field} value={r.commitmentId} onChange={e=>change(i,'commitmentId',e.target.value)}><option value="">Choose documented trade</option>{source.commitments.map(c=><option key={c.id} value={c.id}>{c.title} / {money(c.amountCents)} committed / {money(c.actualCents)} actual{c.released?' / released':''}</option>)}</select></label>
    <label>Cost line {i+1} amount (USD)<input style={field} inputMode="decimal" value={r.amount} onChange={e=>change(i,'amount',e.target.value)}/></label>
    <label>Cost line {i+1} actual source reference<input style={field} maxLength={240} value={r.sourceReference} onChange={e=>change(i,'sourceReference',e.target.value)}/></label>
    <label>Cost line {i+1} actual date<input style={field} type="date" max={today()} value={r.occurredOn} onChange={e=>change(i,'occurredOn',e.target.value)}/></label>
    <button type="button" style={buttonStyles.secondary} onClick={()=>{setDraft(old=>old.filter((_,n)=>n!==i));setReview(undefined);setConfirmed(false);}}>Remove cost line {i+1}</button>
   </fieldset>)}
   {draft.length>0&&<button type="button" style={buttonStyles.secondary} disabled={busy||!!pending} onClick={preview}>Review exact documented costs and exposure</button>}
  </>}
  {review&&<div style={{display:'grid',gap:8}}><strong>Reviewed internal figures</strong><p>Actual {money(review.priorActualCents)} to {money(review.projectedActualCents)}; exposure {money(review.priorExposureCents)} to {money(review.projectedExposureCents)}; remaining authorized budget {money(review.projectedBudgetLeftCents)}.</p>
   {review.impacts.map(x=><p key={x.commitmentId}>{x.title}: {money(x.priorActualCents)} to {money(x.projectedActualCents)}{x.overCommitmentCents?' / '+money(x.overCommitmentCents)+' over original commitment':''}{x.released?' / late costs retained after release':''}</p>)}
   {!pending&&<label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> I checked every actual source line and reviewed the exact projected figures, without approving or sending a payment.</label>}
   <button type="button" style={buttonStyles.primary} disabled={busy||!canWrite||!pending&&!confirmed} onClick={apply}>{pending?'Recover original reviewed cost group':'Record reviewed actual costs'}</button>
  </div>}
 </section>;
}
