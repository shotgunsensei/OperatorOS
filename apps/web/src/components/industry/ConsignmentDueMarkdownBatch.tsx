'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import {consignmentLabelBatchDocument,consignmentWideCode128BatchDocument,matchConsignmentTag,stockTagCode128,stockTagBarcode,canPrintThermalStockTag,type BatchLabelFormat} from './consignment-label';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(n:number)=>usd.format(n/100);
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ids=(raw:unknown):string[]|null=>{try{const v=JSON.parse(String(raw));return Array.isArray(v)&&v.length>=2&&v.length<=8&&v.every(id=>typeof id==='string'&&idPattern.test(id))&&new Set(v).size===v.length?v:null;}catch{return null;}};
const day=(value:unknown)=>typeof value==='string'&&/^20\d\d-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
type Line={stockId:string;expectedVersion:number;oldCents:number;newCents:number};
type Policy={reference:string;version:number;percent:number;minimumCents:number};
type Basis={batch:IndustryRecord;planIds:string[];lines:Line[];policy?:Policy};
type Draft={batchId:string;expectedBatchVersion:number;requestId:string;effectiveOn:string;reference:string;expectedLines:string;expectedPlanIds:string;reviewed:true};
const parse=(batch:IndustryRecord):Basis|null=>{
  const planIds=ids(batch.data.planIds);
  if(!planIds||batch.kind!=='markdown_batch_plan'||batch.status!=='scheduled'||batch.version!==1||!day(batch.data.effectiveOn)||typeof batch.data.reference!=='string')return null;
  try{
    const lines=JSON.parse(String(batch.data.lines)) as Line[];
    if(!Array.isArray(lines)||lines.length!==planIds.length||new Set(lines.map(l=>l.stockId)).size!==lines.length||
      !lines.every(l=>l&&Object.keys(l).length===4&&idPattern.test(l.stockId)&&[l.expectedVersion,l.oldCents,l.newCents].every(n=>Number.isSafeInteger(n)&&n>0)&&l.newCents<l.oldCents))return null;
    let policy:Policy|undefined;
    if(Object.hasOwn(batch.data,'policy')){
      const p=JSON.parse(String(batch.data.policy)) as Policy;
      if(!p||Object.keys(p).length!==4||typeof p.reference!=='string'||!/^[A-Z0-9][A-Z0-9_.:-]{2,63}$/.test(p.reference)||
        !Number.isSafeInteger(p.version)||p.version<1||p.version!==batch.data.policyVersion||p.reference!==batch.data.policyReference||
        !Number.isSafeInteger(p.percent)||p.percent<1||p.percent>99||!Number.isSafeInteger(p.minimumCents)||p.minimumCents<1||
        !lines.every(l=>l.newCents===Math.floor((l.oldCents*(100-p.percent)+50)/100)&&l.newCents>=p.minimumCents))return null;
      policy=p;
    }
    return {batch,planIds,lines,policy};
  }catch{return null;}
};
const child=(records:IndustryRecord[],b:Basis,i:number)=>records.find(r=>r.id===b.planIds[i]&&r.tenantId===b.batch.tenantId&&r.kind==='markdown_plan');
function currentLines(records:IndustryRecord[],b:Basis,withdrawing=false){
  const children=b.lines.map((l,i)=>{
    const plan=child(records,b,i),stock=records.find(r=>r.id===l.stockId&&r.tenantId===b.batch.tenantId&&r.kind==='stock_item');
    const terminal=records.some(r=>r.tenantId===b.batch.tenantId&&['markdown_application','markdown_withdrawal'].includes(r.kind)&&r.data.planId===b.planIds[i]);
    if(!plan||plan.status!=='scheduled'||plan.version!==1||!stock||terminal||
      plan.data.stockId!==l.stockId||plan.data.expectedVersion!==l.expectedVersion||plan.data.oldCents!==l.oldCents||plan.data.newCents!==l.newCents||
      plan.data.effectiveOn!==b.batch.data.effectiveOn||plan.data.reference!==String(b.batch.data.reference)+'/'+(i+1)||plan.data.reason!==b.batch.data.reason||
      stock.status!=='on_floor'||stock.version!==l.expectedVersion||stock.data.askingPriceCents!==l.oldCents||stock.data.sku!==plan.data.sku)return null;
    const overlap=records.some(r=>r.kind==='markdown_plan'&&r.tenantId===b.batch.tenantId&&r.id!==plan.id&&r.status==='scheduled'&&
      r.data.stockId===stock.id&&r.data.expectedVersion===stock.version&&r.data.oldCents===l.oldCents&&
      !records.some(e=>e.tenantId===b.batch.tenantId&&['markdown_application','markdown_withdrawal'].includes(e.kind)&&e.data.planId===r.id));
    return overlap&&!withdrawing?null:{...l,tag:String(stock.data.sku)};
  });
  return children.every(row=>row!==null)?children as Array<Line&{tag:string}>:null;
}
function matchesReceipt(receipt:IndustryRecord,b:Basis,draft?:Draft){
  const {data}=receipt,applications=ids(data.applicationIds);
  return receipt.tenantId===b.batch.tenantId&&receipt.kind==='markdown_batch_application'&&receipt.status==='applied'&&receipt.version===1&&
    data.batchId===b.batch.id&&data.expectedBatchVersion===b.batch.version&&data.effectiveOn===b.batch.data.effectiveOn&&data.reference===b.batch.data.reference&&
    data.expectedLines===b.batch.data.lines&&data.expectedPlanIds===b.batch.data.planIds&&day(data.appliedOn)&&String(data.appliedOn)>=String(data.effectiveOn)&&
    !!applications&&applications.length===b.lines.length&&(!draft||(data.requestId===draft.requestId&&data.recordedByMe===true));
}
function completeHistory(records:IndustryRecord[],b:Basis,r:IndustryRecord){
  if(!matchesReceipt(r,b))return false;
  return ids(r.data.applicationIds)!.every((id,i)=>{
    const e=records.find(v=>v.id===id&&v.tenantId===b.batch.tenantId&&v.kind==='markdown_application'),l=b.lines[i];
    return !!e&&e.status==='applied'&&e.version===1&&e.data.planId===b.planIds[i]&&e.data.stockId===l.stockId&&
      e.data.oldCents===l.oldCents&&e.data.newCents===l.newCents&&e.data.priorVersion===l.expectedVersion&&e.data.newVersion===l.expectedVersion+1&&
      e.data.appliedOn===r.data.appliedOn&&e.data.reference===String(b.batch.data.reference)+'/'+(i+1);
  });
}
type ReplacementTag={id:string;version:number;sku:string;title:string;askingCents:number;applicationId:string};
function campaignTags(records:IndustryRecord[],b:Basis,applied:IndustryRecord):ReplacementTag[]|null{
 if(!completeHistory(records,b,applied))return null;const events=ids(applied.data.applicationIds)!;
 const stock=records.filter(r=>r.tenantId===b.batch.tenantId&&['stock_item','owned_stock_item'].includes(r.kind));
 const result:ReplacementTag[]=[];
 for(const [i,line] of b.lines.entries()){
  const plan=child(records,b,i);if(!plan||typeof plan.data.sku!=='string'||plan.data.stockId!==line.stockId||plan.data.oldCents!==line.oldCents||plan.data.newCents!==line.newCents||plan.data.expectedVersion!==line.expectedVersion||plan.data.reference!==String(b.batch.data.reference)+'/'+(i+1))return null;
  const matches=matchConsignmentTag(stock,plan.data.sku),r=matches[0];if(matches.length!==1||r.kind!=='stock_item'||r.id!==line.stockId||r.status!=='on_floor'||r.version!==line.expectedVersion+1||r.data.askingPriceCents!==line.newCents||r.data.sku!==plan.data.sku||(!stockTagBarcode(plan.data.sku)&&!stockTagCode128(plan.data.sku)))return null;
  result.push({id:r.id,version:r.version,sku:plan.data.sku,title:r.title,askingCents:line.newCents,applicationId:events[i]});
 }
 return result;
}
function CampaignReplacementLabels({b,receipt,ops,canEdit}:{b:Basis;receipt:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [format,setFormat]=useState<BatchLabelFormat|'wide128'>('thermal'),[reviewed,setReviewed]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[info,setInfo]=useState('');
 const running=useRef<AbortController|null>(null),latest=useRef(ops.records);latest.current=ops.records;useEffect(()=>()=>running.current?.abort(),[]);
 const tenant=b.batch.tenantId,tags=campaignTags(ops.records,b,receipt),basis=JSON.stringify([b.batch.id,receipt.id,format,tags]),fits=!!tags&&tags.every(t=>format==='wide128'?!!stockTagCode128(t.sku):format==='standard'?!!stockTagBarcode(t.sku):canPrintThermalStockTag(t.sku));
 const ready=canEdit&&!busy&&getActiveTenantId()===tenant&&!!tags&&fits&&reviewed===basis;
 async function download(){if(!ready||!tags||running.current)return;const ctl=new AbortController();running.current=ctl;setBusy(true);setError('');setInfo('');
  try{const response=await fetch('/api/modules/consignment/industry-operations/markdown-replacement-labels',{method:'POST',credentials:'same-origin',cache:'no-store',signal:ctl.signal,headers:{'Content-Type':'application/json','X-Tenant-Id':tenant},body:JSON.stringify({batchId:b.batch.id,applicationId:receipt.id,applicationVersion:receipt.version,reviewed:true,format})}),r=await response.json();
   if(ctl.signal.aborted||getActiveTenantId()!==tenant)return;
   if(!response.ok||r.batchId!==b.batch.id||r.applicationId!==receipt.id||r.applicationVersion!==receipt.version||r.format!==format||!Array.isArray(r.lines)||r.lines.length!==tags.length||!tags.every((p,i)=>{const l=r.lines[i];return l&&l.id===p.id&&l.version===p.version&&l.sku===p.sku&&l.title===p.title&&l.askingCents===p.askingCents&&l.applicationId===p.applicationId;})||JSON.stringify(campaignTags(latest.current,b,receipt))!==JSON.stringify(tags))throw Error('The original campaign or at least one current replacement tag changed. Nothing was downloaded.');
   const lines=tags.map(t=>({title:t.title.replace(/\s+/g,' ').trim().slice(0,42),sku:t.sku,price:money(t.askingCents)})),html=format==='wide128'?consignmentWideCode128BatchDocument(lines):consignmentLabelBatchDocument(lines,format);if(!html)throw Error('At least one tag does not fit the selected format.');
   const url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='consignment-applied-campaign-tags-'+receipt.id+'.html';document.body.append(a);try{a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}setInfo('Prepared '+tags.length+' exact replacement floor labels. Physically replace old shelf tags and verify scanner readability. No further price or stock change occurred.');
  }catch(e){if(!ctl.signal.aborted&&getActiveTenantId()===tenant)setError(e instanceof Error?e.message:'Original campaign replacement labels unavailable.');}finally{if(running.current===ctl)running.current=null;if(!ctl.signal.aborted)setBusy(false);}
 }
 return <section style={panel} aria-label="Replace original campaign shelf labels"><strong>Replace shelf tags for this applied campaign</strong><p>Download the actual verified replacement prices in the original campaign order. All tags must still be unique and on the floor at the exact applied revision; a later hold, move, sale or new price blocks this whole campaign. Use individual current label review for exceptions.</p>
 {!tags?<small>At least one original tag is no longer exact. No batch labels are available.</small>:<ul>{tags.map(t=><li key={t.id}>{t.sku} · {money(t.askingCents)}</li>)}</ul>}
 <label>Replacement label format<select value={format} disabled={busy||!canEdit} onChange={e=>{setFormat(e.target.value as BatchLabelFormat|'wide128');setReviewed('');}}><option value="thermal">4 × 2-inch thermal</option><option value="letter">US Letter cut sheet</option><option value="standard">Standard sheet</option><option value="wide128">Full-width Code 128 sheet (long/imported tags)</option></select></label>
 {tags&&!fits&&<small>At least one exact tag does not fit the selected format. Try the full-width Code 128 sheet for printable long or imported tags, or individually review unsupported tags.</small>}
 <label><input type="checkbox" checked={reviewed===basis} disabled={!canEdit||busy||!tags||!fits} onChange={e=>setReviewed(e.target.checked?basis:'')}/> I reviewed all current exact applied prices and will replace the original physical shelf labels.</label>
 <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!ready} onClick={()=>void download()}>Download reviewed campaign replacement labels</button>{error&&<p role="alert">{error}</p>}{info&&<p role="status">{info}</p>}</section>;
}
// Cancelling an exact original campaign is separate from applying its due prices.
function WithdrawCampaign({b,ops,canEdit,onResult}:{b:Basis;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;onResult:(text:string)=>void}){
 const [reference,setReference]=useState(''),[reason,setReason]=useState(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<(Draft&{withdrawalReference:string;reason:string})|null>(null),[error,setError]=useState('');
 const running=useRef(false),tenant=b.batch.tenantId,lines=currentLines(ops.records,b,true),active=()=>getActiveTenantId()===tenant;
 const valid=canEdit&&active()&&!ops.loading&&!ops.working&&!ops.refreshRequired&&!busy&&!pending&&!!lines&&checked&&/^[A-Z0-9][A-Z0-9_.:-]{2,63}$/.test(reference.trim().toUpperCase())&&reason.trim().length>=8;
 async function submit(recover=false){
  if(running.current||!active()||(recover?!pending:!valid))return;
  const c=pending??{batchId:b.batch.id,expectedBatchVersion:b.batch.version,requestId:crypto.randomUUID(),effectiveOn:String(b.batch.data.effectiveOn),reference:String(b.batch.data.reference),expectedLines:String(b.batch.data.lines),expectedPlanIds:String(b.batch.data.planIds),reviewed:true as const,withdrawalReference:reference.trim().toUpperCase(),reason:reason.trim()};
  setPending(c);setBusy(true);running.current=true;setError('');
  try{
   const path='/api/modules/consignment/industry-operations/markdown-batch-withdrawal',response=await fetch(path+(recover?'/receipt?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(c)}:{})}),value=await response.json();
   if(!active())return;
   if(!response.ok||!idPattern.test(String(value.receiptId))||value.requestId!==c.requestId||value.batchId!==c.batchId||value.withdrawalReference!==c.withdrawalReference||JSON.stringify(value.planIds)!==c.expectedPlanIds||!Array.isArray(value.withdrawalIds)||value.withdrawalIds.length!==b.planIds.length||!value.withdrawalIds.every((id:unknown)=>typeof id==='string'&&idPattern.test(id))||new Set(value.withdrawalIds).size!==b.planIds.length)throw Error('The exact original campaign withdrawal was not confirmed. Check the original request before taking another action.');
   setPending(null);setChecked(false);onResult('All '+b.planIds.length+' original markdown plans withdrawn. Current asking prices and sales history are unchanged.');ops.reload();
  }catch(e){if(active())setError(e instanceof Error?e.message:'Original campaign withdrawal unavailable.');}finally{running.current=false;setBusy(false);}
 }
 if(!lines&&!pending)return null;
 return <details style={panel}><summary>Cancel this unapplied markdown campaign</summary><p>Withdraw every exact original still-unapplied plan at once, including a future campaign. All current asking prices remain unchanged. A changed, applied, held or missing item blocks the whole withdrawal; review individual plans separately.</p>
 {lines&&<ul>{lines.map(l=><li key={l.stockId}>{l.tag} · keep {money(l.oldCents)} · cancel planned {money(l.newCents)}</li>)}</ul>}
 <label>Withdrawal evidence reference<input value={reference} maxLength={64} disabled={!canEdit||busy||!!pending} onChange={e=>{setReference(e.target.value);setChecked(false);}}/></label>
 <label>Reason campaign is withdrawn<textarea value={reason} maxLength={180} disabled={!canEdit||busy||!!pending} onChange={e=>{setReason(e.target.value);setChecked(false);}}/></label>
 <label><input type="checkbox" checked={checked} disabled={!canEdit||busy||!!pending||!lines} onChange={e=>setChecked(e.target.checked)}/> I reviewed every original plan and confirm the campaign should not take effect.</label>
 <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!valid} onClick={()=>void submit()}>Withdraw all {b.planIds.length} original markdown plans</button>
 {pending&&<><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void submit(true)}>Check original campaign withdrawal</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>{setPending(null);setChecked(false);ops.reload();}}>Refresh individual plan status before a new action</button></>}
 {error&&<p role="alert">{error}</p>}</details>;
}

type RescheduleDraft=Draft&{withdrawalReference:string;reason:string;nextEffectiveOn:string;nextReference:string};
function RescheduleCampaign({b,ops,canEdit,onResult}:{b:Basis;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;onResult:(text:string)=>void}){
 const [date,setDate]=useState(''),[reference,setReference]=useState(''),[reason,setReason]=useState(''),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[pending,setPending]=useState<RescheduleDraft|null>(null),[error,setError]=useState('');const running=useRef(false),tenant=b.batch.tenantId,tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10),lines=currentLines(ops.records,b),active=()=>getActiveTenantId()===tenant;
 const nextReference=reference.trim().toUpperCase(),withdrawalReference=nextReference+'-CANCEL',valid=canEdit&&active()&&!ops.loading&&!ops.working&&!ops.refreshRequired&&!busy&&!pending&&!!lines&&checked&&day(date)&&date>=tomorrow&&date!==b.batch.data.effectiveOn&&/^[A-Z0-9][A-Z0-9_.:-]{2,55}$/.test(nextReference)&&nextReference!==b.batch.data.reference&&withdrawalReference!==b.batch.data.reference&&reason.trim().length>=8;
 async function submit(recover=false){
 if(running.current||!active()||(recover?!pending:!valid))return;
 const c=pending??{batchId:b.batch.id,expectedBatchVersion:b.batch.version,requestId:crypto.randomUUID(),effectiveOn:String(b.batch.data.effectiveOn),reference:String(b.batch.data.reference),expectedLines:String(b.batch.data.lines),expectedPlanIds:String(b.batch.data.planIds),reviewed:true as const,withdrawalReference,reason:reason.trim(),nextEffectiveOn:date,nextReference};
 running.current=true;setPending(c);setBusy(true);setError('');
 try{const path='/api/modules/consignment/industry-operations/markdown-batch-reschedule',res=await fetch(path+(recover?'/receipt?requestId='+encodeURIComponent(c.requestId):''),{method:recover?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:{'X-Tenant-Id':tenant,'Content-Type':'application/json'},...(!recover?{body:JSON.stringify(c)}:{})}),data=await res.json();if(!active())return;
 if(!res.ok||!idPattern.test(String(data.receiptId))||data.requestId!==c.requestId||data.batchId!==c.batchId||data.nextEffectiveOn!==c.nextEffectiveOn||data.nextReference!==c.nextReference||data.expectedLines!==c.expectedLines||JSON.stringify(data.originalPlanIds)!==c.expectedPlanIds||!idPattern.test(String(data.newBatchId))||![data.withdrawalIds,data.newPlanIds].every(v=>Array.isArray(v)&&v.length===b.planIds.length&&new Set(v).size===v.length&&v.every((id:unknown)=>typeof id==='string'&&idPattern.test(id))))throw Error('Original campaign reschedule not confirmed. Recover the exact request before another action.');
 setPending(null);setChecked(false);onResult('The original '+b.planIds.length+' plans were withdrawn and a new exact campaign scheduled for '+c.nextEffectiveOn+' UTC. No current asking price changed.');ops.reload();
 }catch(e){if(active())setError(e instanceof Error?e.message:'Original reschedule could not be confirmed.');}finally{running.current=false;setBusy(false);}}
 if(!lines&&!pending)return null;
 return <details style={panel}><summary>Move the complete markdown campaign to a new date</summary><p>Preserve every original planned price and any original policy revision. Review a new future date; only if every original plan and floor price are still exact will the old campaign be withdrawn and its replacement scheduled together. Nothing applies a new price now.</p>
 {lines&&<ul>{lines.map(l=><li key={l.stockId}>{l.tag} · current {money(l.oldCents)} · planned {money(l.newCents)}</li>)}</ul>}
 <label>Replacement effective date UTC<input type="date" min={tomorrow} value={date} disabled={!canEdit||busy||!!pending} onChange={e=>{setDate(e.target.value);setChecked(false);}}/></label><label>New campaign reference<input value={reference} maxLength={56} disabled={!canEdit||busy||!!pending} onChange={e=>{setReference(e.target.value);setChecked(false);}}/></label>{nextReference&&<small>Original withdrawal evidence reference: {withdrawalReference}</small>}<label>Reason for rescheduling<textarea value={reason} maxLength={180} disabled={!canEdit||busy||!!pending} onChange={e=>{setReason(e.target.value);setChecked(false);}}/></label><label><input type="checkbox" checked={checked} disabled={!canEdit||busy||!!pending||!lines} onChange={e=>setChecked(e.target.checked)}/> I reviewed every original tag, unchanged planned price, and new future date.</label><button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!valid} onClick={()=>void submit()}>Reschedule complete campaign without changing current prices</button>{pending&&<><small>Original request {pending.requestId}</small><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>void submit(true)}>Recover exact original campaign reschedule</button></>}{error&&<p role="alert">{error}</p>}</details>;
}
export function ConsignmentDueMarkdownBatch({ops,canEdit,onResult}:{ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;onResult:(text:string)=>void}){
  const [selected,setSelected]=useState<string>(),[error,setError]=useState(''),[pending,setPending]=useState<{draft:Draft;basis:Basis;checking:boolean;checked:boolean}>(),[busy,setBusy]=useState(false);
  const inFlight=useRef(false);
  const locked=ops.loading||ops.working||ops.refreshRequired||busy;
  const batches=ops.records.filter(r=>r.kind==='markdown_batch_plan');
  const today=new Date().toISOString().slice(0,10);
  useEffect(()=>{
    if(!pending?.checking||ops.loading||ops.working||ops.refreshRequired)return;
    const receipts=ops.records.filter(r=>r.kind==='markdown_batch_application'&&r.data.batchId===pending.basis.batch.id&&r.tenantId===pending.basis.batch.tenantId);
    if(receipts.length===1&&matchesReceipt(receipts[0],pending.basis,pending.draft)&&completeHistory(ops.records,pending.basis,receipts[0])){
      setPending(undefined);setSelected(undefined);setError('');onResult('Exact saved batch receipt and every application confirmed. No write repeated.');
    }else{setPending({...pending,checking:false,checked:true});setError('The original batch receipt could not be confirmed. No write was repeated; verify the original plans before continuing.');}
  },[pending,ops.loading,ops.working,ops.refreshRequired,ops.records,onResult]);
  async function apply(event:FormEvent<HTMLFormElement>,basis:Basis){
    event.preventDefault();if(!canEdit||locked||inFlight.current||pending||new FormData(event.currentTarget).get('reviewed')!=='on'||!currentLines(ops.records,basis)||String(basis.batch.data.effectiveOn)>today)return;
    const draft:Draft={batchId:basis.batch.id,expectedBatchVersion:basis.batch.version,requestId:crypto.randomUUID(),effectiveOn:String(basis.batch.data.effectiveOn),reference:String(basis.batch.data.reference),
      expectedLines:String(basis.batch.data.lines),expectedPlanIds:String(basis.batch.data.planIds),reviewed:true};
    setError('');inFlight.current=true;setBusy(true);
    try{
      await ops.create({kind:'markdown_batch_application',title:'Applied due markdown batch',data:draft},saved=>matchesReceipt(saved,basis,draft));
      setSelected(undefined);onResult(basis.lines.length+' exact asking prices applied together. No payment or previous sale changed.');ops.reload();
    }catch(cause){setError((cause instanceof Error?cause.message:'Could not confirm the batch.')+' Check the saved original receipt before taking another action.');setPending({draft,basis,checking:false,checked:false});}
    finally{setBusy(false);inFlight.current=false;}
  }
  if(!batches.length&&!pending)return null;
  return <section aria-label="Apply scheduled markdown batches" style={panel}>
    <h3>Due markdown batches</h3><p>Apply all already reviewed due asking prices together. Any stale, held, partially applied, withdrawn or conflicting item blocks the entire batch. No automatic pricing or payment.</p>
    {error&&<p role="alert">{error}</p>}
    {pending&&<button type="button" style={buttonStyles.secondary} disabled={busy||ops.loading||ops.working} onClick={()=>{setPending({...pending,checking:true});ops.reload();}}>Check original saved batch without resubmitting</button>}
    {pending?.checked&&!pending.checking&&!ops.refreshRequired&&<button type="button" style={buttonStyles.secondary} disabled={locked} onClick={()=>{setPending(undefined);setSelected(undefined);setError('Unconfirmed review closed. Reopen exact current plans before any new action.');}}>Close unconfirmed review</button>}
    {batches.map(batch=>{
      const b=parse(batch);if(!b)return <p key={batch.id}>A scheduled batch could not be verified.</p>;
      const receipts=ops.records.filter(r=>r.kind==='markdown_batch_application'&&r.data.batchId===batch.id&&r.tenantId===batch.tenantId);
      const complete=receipts.length===1&&completeHistory(ops.records,b,receipts[0]);
      const lines=currentLines(ops.records,b),eligible=!!lines&&String(batch.data.effectiveOn)<=today&&receipts.length===0;
      return <article key={batch.id} style={panel}>
        <h4>{String(batch.data.reference)} · {b.lines.length} items</h4><p>Effective {String(batch.data.effectiveOn)} UTC</p>
        {b.policy&&<p>Policy {b.policy.reference} revision {b.policy.version}: {b.policy.percent}% discount, minimum {money(b.policy.minimumCents)}.</p>}
        {complete?<p>Exact applied batch receipt {receipts[0].id} · {String(receipts[0].data.appliedOn)} UTC; original item history preserved.</p>:
          receipts.length?<p>Saved batch evidence is incomplete. Reopen the original individual application history before relying on it.</p>:
          !eligible?<p>{lines?'Not due yet.':'One or more original plans are unavailable or no longer exact. Review individual history.'}</p>:
          <button type="button" style={buttonStyles.secondary} disabled={!canEdit||locked||!!pending} onClick={()=>setSelected(selected===batch.id?undefined:batch.id)}>{selected===batch.id?'Close batch review':'Review due batch '+String(batch.data.reference)}</button>}
        {complete&&<CampaignReplacementLabels key={'replacement:'+receipts[0].id} b={b} receipt={receipts[0]} ops={ops} canEdit={canEdit&&!locked&&!pending}/>}
        <WithdrawCampaign key={batch.id+':'+batch.version} b={b} ops={ops} canEdit={canEdit&&!locked&&!pending} onResult={onResult}/>
        <RescheduleCampaign key={'reschedule:'+batch.id+':'+batch.version} b={b} ops={ops} canEdit={canEdit&&!locked&&!pending} onResult={onResult}/>
        {eligible&&selected===batch.id&&lines&&<form style={panel} onSubmit={e=>void apply(e,b)}>
          <ul>{lines.map(l=><li key={l.stockId}>{l.tag}: {money(l.oldCents)} → {money(l.newCents)}</li>)}</ul>
          <label><input type="checkbox" name="reviewed" required/> I reviewed every exact current floor price and its scheduled replacement.</label>
          <button style={buttonStyles.primary} disabled={!canEdit||locked||!!pending}>Apply all {lines.length} reviewed due prices</button>
        </form>}
      </article>;
    })}
  </section>;
}
