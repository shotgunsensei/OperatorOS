'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api} from '@/lib/auth';
import type {FoodRefundSplit,FoodRefundSplitInput} from '@/lib/food-refund-split';
import {buttonStyles} from '@/lib/design-tokens';

const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const categories={itemsCents:'Items',taxCents:'Tax',tipCents:'Tip'} as const;
const keys=Object.keys(categories) as (keyof typeof categories)[];
const strictCents=(value:string)=>{
  const v=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value);
  return v?Number(v[1])*100+Number((v[2]??'').padEnd(2,'0')):null;
};
type Pending={key:string;input:FoodRefundSplitInput};

export default function FoodTruckRefundSplit({tenant,station,drawer,receipt,refund,amount}:{
  tenant:string;station:string;drawer:string;receipt:string;refund:string;amount:number;
}){
  const [report,setReport]=useState<FoodRefundSplit|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [pending,setPending]=useState<Pending|null>(null);
  const lock=useRef(false);
  async function run(work:()=>Promise<void>){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:
      e&&typeof e==='object'&&'error' in e?String(e.error):'Could not verify the allocation evidence.');}
    finally{lock.current=false;setBusy(false);}
  }
  async function load(){
    setReport(null);
    const x=await api.refundSplitEvidence(tenant,station,drawer,receipt,refund);
    if(x.refundId!==refund||x.receiptId!==receipt||x.amountCents!==amount||x.evidenceOnly!==true)
      throw new Error('The evidence does not match this exact refund. Refresh the receipt.');
    setReport(x);
  }
  const save=(entry:Pending)=>run(async()=>{
    setPending(entry);
    try{await api.recordRefundSplitEvidence(tenant,station,drawer,receipt,refund,entry.key,entry.input);}
    catch(e){
      if(e&&typeof e==='object'&&'code' in e&&['REFUND_SPLIT_NOT_FOUND','REFUND_SPLIT_UNVERIFIED','REFUND_SPLIT_CHANGED','REFUND_SPLIT_EXCEEDS','REFUND_SPLIT_CONFLICT','REGISTER_REFUND_MANAGER_REQUIRED'].includes(String(e.code)))setPending(null);
      throw e;
    }
    setPending(null);await load();
  });
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!report||report.split)return;
    const data=new FormData(e.currentTarget),get=(name:string)=>String(data.get(name)??'').trim();
    const itemsCents=strictCents(get('itemsCents')),taxCents=strictCents(get('taxCents')),tipCents=strictCents(get('tipCents'));
    const sourceRef=get('reference').toUpperCase();
    if(itemsCents===null||taxCents===null||tipCents===null||itemsCents+taxCents+tipCents!==amount||
      !/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(sourceRef)||get('confirm')!=='yes'){
      setError('Enter the documented categories and source. They must add to the exact refund amount.');return;
    }
    void save({key:crypto.randomUUID(),input:{itemsCents,taxCents,tipCents,sourceRef,sourceDate:get('date'),expectedRefundCents:amount,evidenceConfirmed:true}});
  }
  return <details><summary>Refund category evidence</summary>
    <section aria-label="Refund category evidence" style={{display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
      <p>Internal evidence only. No refund, tax remittance, or receipt change. Leave this unclassified if the source does not identify every category.</p>
      {error&&<p role="alert">{error}</p>}
      <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(load)}>Load category evidence</button>
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void save(pending)}>Retry original evidence reference</button>}
      {report&&<>
        <p>Originally paid categories: {keys.map(k=>categories[k]+' '+money(report.original[k])).join(' · ')}</p>
        <p>Receipt refunds classified {report.classifiedCount} of {report.refundCount}. {report.allRefundCategories?
          'Documented category totals: '+keys.map(k=>categories[k]+' '+money(report.allRefundCategories![k])).join(' · '):'Receipt category totals are unknown.'}</p>
        {report.split?<p>Documented split: {keys.map(k=>categories[k]+' '+money(report.split![k])).join(' · ')} · {report.split.sourceRef}</p>
          :<form aria-label="Record documented refund categories" style={{display:'grid',gap:6}} onSubmit={submit}>
            {keys.map(k=><label key={k}>{categories[k]} refunded (dollars) <input name={k} inputMode="decimal" maxLength={10} required/></label>)}
            <label>Internal source reference <input name="reference" required minLength={6} maxLength={40} autoComplete="off"/></label>
            <label>Source date (UTC) <input name="date" required type="date"/></label>
            <label><input name="confirm" type="checkbox" value="yes" required/> This source separately documents each amount, including any zeros.</label>
            <button type="submit" style={button} disabled={busy||!!pending}>Save category evidence</button>
          </form>}
      </>}
    </section>
  </details>;
}
