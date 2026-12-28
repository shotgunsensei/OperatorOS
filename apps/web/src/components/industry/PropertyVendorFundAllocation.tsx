'use client';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
type Source={id:string;reviewId:string;amountCents:number;verificationHash:string|null};
type Basis={evidenceId:string;reviewId:string;amountCents:number;verificationHash:string;sourceSeal:string};
type Allocation={id:string;version:number;state:'draft'|'reviewed';evidenceId:string;reviewId:string;sourceSeal:string;amountCents:number;
  operatingCents:number;reserveCents:number;reason:string;digest:string;reviewHash:string|null;canRevise:boolean;canReview:boolean};
type View={basis:Basis;allocation:Allocation|null};
const root='/api/modules/hoa-property-management/vendor-historical-refs/';
const field={display:'grid',gap:4,minWidth:0} as const;
const money=(cents:number)=>'$'+(cents/100).toFixed(2);
function amount(value:string){if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value.trim()))return null;
 const [integer,fraction='']=value.trim().split('.'),n=Number(integer)*100+Number(fraction.padEnd(2,'0'));return n<=100000000?n:null;}
async function request<T>(tenant:string,id:string,signal:AbortSignal,body?:unknown,review=false):Promise<T>{
  if(getActiveTenantId()!==tenant)throw new Error('Select the correct organization.');
  const res=await fetch(root+encodeURIComponent(id)+'/fund-allocation'+(review?'/review':''),{signal,cache:'no-store',credentials:'same-origin',redirect:'error',
    method:body?'PUT':'GET',headers:{'X-Tenant-Id':tenant,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(getActiveTenantId()!==tenant)throw new Error('Organization changed.');
  if(!res.ok)throw new Error('The exact verified source or allocation is unavailable or changed. Reopen before continuing.');
  return await res.json() as T;
}
export default function PropertyVendorFundAllocation({tenantId,source,disabled}:{tenantId:string;source:Source;disabled:boolean}){
  const [view,setView]=useState<View|null>(null);
  const [operating,setOperating]=useState('');
  const [reserve,setReserve]=useState('');
  const [reason,setReason]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>active.current?.abort(),[]);
  const locked=disabled||busy;
  const valid=(data:View)=>data.basis.evidenceId===source.id&&data.basis.reviewId===source.reviewId&&data.basis.amountCents===source.amountCents&&
    data.basis.verificationHash===source.verificationHash&&/^[a-f0-9]{64}$/.test(data.basis.sourceSeal)&&
    (!data.allocation||(data.allocation.evidenceId===source.id&&data.allocation.reviewId===source.reviewId&&
      data.allocation.sourceSeal===data.basis.sourceSeal&&data.allocation.amountCents===source.amountCents&&data.allocation.operatingCents+data.allocation.reserveCents===source.amountCents));
  function load(next:View){
    if(!valid(next))throw new Error('The exact historical source did not match.');
    setView(next);setOperating(next.allocation?(next.allocation.operatingCents/100).toFixed(2):'');
    setReserve(next.allocation?(next.allocation.reserveCents/100).toFixed(2):'');setReason(next.allocation?.reason??'');setConfirmed(false);
  }
  function run(action:(signal:AbortSignal)=>Promise<void>){
    if(active.current||disabled)return;
    const controller=new AbortController();active.current=controller;setBusy(true);setError('');setMessage('');
    void action(controller.signal).catch(e=>{if(!controller.signal.aborted){setView(null);setError(e instanceof Error?e.message:'Could not verify allocation.');}})
      .finally(()=>{if(active.current===controller){active.current=null;setBusy(false);}});
  }
  function open(){run(async signal=>{const next=await request<View>(tenantId,source.id,signal);if(!signal.aborted)load(next);});}
  const op=amount(operating),rs=amount(reserve);
  function save(event:FormEvent){
    event.preventDefault();if(!view||locked||!confirmed||op===null||rs===null||op+rs!==source.amountCents)return;
    const expectedVersion=view.allocation?.version??0,sourceSeal=view.basis.sourceSeal,note=reason.trim();
    run(async signal=>{
      try{await request<Allocation>(tenantId,source.id,signal,{expectedVersion,sourceSeal,operatingCents:op,reserveCents:rs,reason:note,planningOnlyConfirmed:true});}
      catch{/* Fresh exact readback only, no automatic repeat. */}
      const next=await request<View>(tenantId,source.id,signal);
      if(signal.aborted)return;
      const a=next.allocation;
      if(!valid(next)||!a||a.version!==expectedVersion+1||a.state!=='draft'||a.operatingCents!==op||a.reserveCents!==rs||a.reason!==note)
        throw new Error('The original allocation save is not confirmed. Reopen before trying again.');
      load(next);setMessage('Internal fund allocation saved for independent review.');
    });
  }
  function review(){
    const selected=view?.allocation;if(!selected?.canReview||!confirmed||locked)return;
    run(async signal=>{
      try{await request<Allocation>(tenantId,source.id,signal,{expectedVersion:selected.version,digest:selected.digest,planningOnlyConfirmed:true},true);}
      catch{/* Fresh exact readback, never a repeated review. */}
      const next=await request<View>(tenantId,source.id,signal);
      if(signal.aborted)return;
      const a=next.allocation;
      if(!valid(next)||!a||a.id!==selected.id||a.version!==selected.version+1||a.state!=='reviewed'||a.digest!==selected.digest||
        !a.reviewHash||!/^[a-f0-9]{64}$/.test(a.reviewHash))throw new Error('Could not verify the independent allocation review.');
      load(next);setMessage('Independent internal fund allocation reviewed. No funds moved.');
    });
  }
  return <section style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0,padding:space.md}} aria-label="Internal vendor fund allocation">
    <h4>Operating / reserve allocation</h4><p>Classify this exact independently verified invoice for internal planning. This is not proof of payment, a bank balance, a reserve transfer or a posting.</p>
    <button type="button" style={buttonStyles.secondary} disabled={locked} onClick={open}>Open verified fund allocation</button>
    {busy&&<p role="status">Checking allocation.</p>}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
    {view&&<><p>Verified invoice {money(view.basis.amountCents)} · Allocation {view.allocation?.state??'not recorded'}</p>
      {(!view.allocation||view.allocation.canRevise)?<form style={field} onSubmit={save}>
        <label style={field}>Operating allocation (USD)<input inputMode="decimal" required value={operating} disabled={locked} onChange={e=>{setOperating(e.target.value);setConfirmed(false);}}/></label>
        <label style={field}>Reserve allocation (USD)<input inputMode="decimal" required value={reserve} disabled={locked} onChange={e=>{setReserve(e.target.value);setConfirmed(false);}}/></label>
        {op!==null&&rs!==null&&<p>Allocated {money(op+rs)} of {money(source.amountCents)}.</p>}
        <label style={field}>Internal allocation reason<textarea required minLength={8} maxLength={300} rows={3} value={reason} disabled={locked} onChange={e=>{setReason(e.target.value);setConfirmed(false);}}/></label>
        <label><input type="checkbox" required checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I verified the exact split for planning only.</label>
        <button style={buttonStyles.primary} disabled={locked||!confirmed||op===null||rs===null||op+rs!==source.amountCents}>Save internal allocation</button>
      </form>:view.allocation&&<><p>Operating {money(view.allocation.operatingCents)} · Reserve {money(view.allocation.reserveCents)}</p><p style={{overflowWrap:'anywhere'}}>{view.allocation.reason}</p></>}
      {view.allocation?.canReview&&<><label><input type="checkbox" checked={confirmed} disabled={locked} onChange={e=>setConfirmed(e.target.checked)}/> I independently reviewed this exact fund split and source. No posting authorized.</label>
        <button type="button" disabled={locked||!confirmed} style={buttonStyles.primary} onClick={review}>Review internal allocation</button></>}
      {view.allocation?.reviewHash&&<small style={{overflowWrap:'anywhere'}}>Independent planning review receipt: {view.allocation.reviewHash}</small>}
    </>}
  </section>;
}
