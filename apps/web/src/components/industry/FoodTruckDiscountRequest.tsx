'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterDiscountRequest,type FoodRegisterOrder} from '@/lib/auth';
import {buttonStyles,semantic} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} as const;
const field={boxSizing:'border-box',width:'100%',minHeight:44,padding:8,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border,borderRadius:6} as const;
const usd=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
const problem=(e:unknown)=>e&&typeof e==='object'&&'error' in e&&typeof e.error==='string'?e.error:'Could not confirm the request. Check its saved status before trying again.';
export default function FoodTruckDiscountRequest({tenant,drawer,order,refresh}:{tenant:string;drawer:string;order:FoodRegisterOrder;refresh:()=>void}){
  const [saved,setSaved]=useState<FoodRegisterDiscountRequest|null|undefined>();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [kind,setKind]=useState<'discount'|'comp'>('discount');
  const compLines=order.quote.lines.flatMap((l,index)=>l.quantity===1&&l.lineCents>0&&l.lineCents<=5000&&order.quote.subtotalCents-l.lineCents>0?
    [{index,amountCents:l.lineCents,name:l.name,variantName:l.variantName??null}]:[]);
  const attempt=useRef<{id:string;command:{expectedVersion:number;reason:string}&({amountCents:number}|{compLineIndex:number})}|null>(null);
  const lock=useRef(false);
  const run=async(f:()=>Promise<void>)=>{if(lock.current||getActiveTenantId()!==tenant)return;lock.current=true;setBusy(true);setError('');
    try{await f();}catch(e){setError(problem(e));}finally{lock.current=false;setBusy(false);}};
  const exact=(r:FoodRegisterDiscountRequest)=>r.drawerId===drawer&&r.orderId===order.id&&typeof r.id==='string'&&r.requesterId;
  const check=()=>void run(async()=>{
    const {request}=await api.discountRequest(tenant,drawer,order.id);
    if(getActiveTenantId()!==tenant)return;
    if(request&&!exact(request))throw new Error('Wrong request');
    if(request&&attempt.current?.id===request.id)attempt.current=null;
    if(!request)attempt.current=null;
    setSaved(request);
  });
  const submit=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();if(attempt.current||saved?.status==='pending')return;
    const form=new FormData(e.currentTarget),m=/^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(String(form.get('amount')??'').trim());
    const amountCents=m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):0,reason=String(form.get('reason')??'').trim();
    if(amountCents<1||amountCents>5000||!reason){setError('Enter a discount of $0.01–$50 and an operational reason.');return;}
    const request={id:crypto.randomUUID(),command:{expectedVersion:order.version,amountCents,reason}};
    void run(async()=>{
      attempt.current=request;
      const result=await api.createDiscountRequest(tenant,drawer,order.id,request.id,request.command);
      if(getActiveTenantId()!==tenant)return;
      if(!exact(result)||result.id!==request.id||result.expectedVersion!==request.command.expectedVersion||result.amountCents!==expectedAmount||result.compLineIndex!==('compLineIndex' in request.command?request.command.compLineIndex:undefined)||result.reason!==reason||result.status!=='pending')throw new Error('Wrong request');
      attempt.current=null;setSaved(result);
    });
  };
  return <details><summary>Request manager discount</summary>
    <section aria-label="Cashier discount request" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
      <p>Ask a manager to review a discount or an eligible individual item comp on this exact unpaid ticket. Requesting never changes its balance or records cash. Wait for approval or take the unadjusted amount deliberately.</p>
      <button type="button" style={button} disabled={busy} onClick={check}>{saved===undefined?'Check for existing request':'Refresh request status'}</button>
      {error&&<p role="alert">{error}</p>}
      {saved&&<div role="status">
        <p>Requested {usd(saved.amountCents)} on original {usd(saved.totalCents)} · {saved.status==='stale'?'No longer eligible':saved.status}</p>
        <p>{saved.compLineIndex!==undefined?'Requested item comp: '+saved.compLineName+(saved.compVariantName?' - '+saved.compVariantName:''):''}</p><p>Reason: {saved.reason}</p>
        {saved.declineReason&&<p>Manager decision: {saved.declineReason}</p>}
        {saved.status==='approved'&&<button type="button" style={button} onClick={refresh}>Refresh approved ticket price</button>}
      </div>}
      {saved!==undefined&&!attempt.current&&(!saved||saved.status==='declined')&&<form aria-label="Request ticket discount" onSubmit={submit} style={{display:'grid',gap:8}}>
        {compLines.length>0&&<label>Request type<select style={field} value={kind} onChange={e=>setKind(e.currentTarget.value==='comp'?'comp':'discount')}><option value="discount">Standard discount</option><option value="comp">Comp one item</option></select></label>}
        {kind==='comp'?<label>Requested comp item<select name="compLine" required style={field} defaultValue=""><option value="">Choose one item</option>{compLines.map(l=><option key={l.index} value={l.index}>Line {l.index+1}: {l.name}{l.variantName?' - '+l.variantName:''} - {usd(l.amountCents)}</option>)}</select></label>:
        <label>Requested discount amount<input name="amount" inputMode="decimal" maxLength={5} required style={field}/></label>}
        <label>Discount request reason<input name="reason" maxLength={240} required style={field} placeholder="No personal details"/></label>
        <button style={button} disabled={busy}>{kind==='comp'?'Send item comp request':'Send discount request'}</button>
      </form>}
    </section>
  </details>;
}
