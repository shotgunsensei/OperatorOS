'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(v:unknown)=>usd.format(Number(v)/100);
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
const inputMoney=(value:string)=>{
  if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(value))throw new Error('Use a USD price with at most two decimal places.');
  const [whole,fraction='']=value.split('.');
  return Number(whole)*100+Number(fraction.padEnd(2,'0'));
};
export default function ConsignmentMarkdowns({ops,canEdit,appliedNotice,onAppliedNotice}:{ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;appliedNotice:string;onAppliedNotice:(text:string)=>void}){
  const stock=ops.records.filter(row=>row.kind==='stock_item');
  const floor=stock.filter(item=>item.status==='on_floor');
  const [selected,setSelected]=useState('');
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const item=floor.find(row=>row.id===selected);
  const plans=ops.records.filter(row=>row.kind==='markdown_plan');
  const events=ops.records.filter(row=>row.kind==='markdown_application');
  const withdrawals=ops.records.filter(row=>row.kind==='markdown_withdrawal');
  const today=new Date().toISOString().slice(0,10);
  const tomorrow=new Date(Date.now()+86_400_000).toISOString().slice(0,10);
  async function schedule(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setNotice('');onAppliedNotice('');
    if(!item)return;
    const form=event.currentTarget, data=new FormData(form);
    try{
      const newCents=inputMoney(String(data.get('price')??'').trim()),oldCents=Number(item.data.askingPriceCents);
      if(newCents<1||newCents>=oldCents)throw new Error('Choose a positive price below the current asking price.');
      await ops.create({kind:'markdown_plan',title:'Scheduled markdown',data:{
        stockId:item.id,expectedVersion:item.version,oldCents,newCents,effectiveOn:String(data.get('due')??''),
        reference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      }});
      form.reset();setSelected('');setNotice('Markdown scheduled. No stock price changed.');
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the markdown plan.');}
  }
  async function apply(event:FormEvent<HTMLFormElement>,planId:string){
    event.preventDefault();setError('');setNotice('');onAppliedNotice('');
    const reviewed=new FormData(event.currentTarget).get('reviewed')==='on';
    try{
      await ops.create({kind:'markdown_application',title:'Applied markdown',data:{planId,reviewed}});
      onAppliedNotice('Markdown applied to the current asking price. No payment or previous sale changed.');
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the markdown application.');}
  }
  async function withdraw(event:FormEvent<HTMLFormElement>,plan:typeof plans[number]){
    event.preventDefault();setError('');setNotice('');onAppliedNotice('');
    const form=new FormData(event.currentTarget);
    try{
      await ops.create({kind:'markdown_withdrawal',title:'Withdrawn markdown plan',data:{
        planId:plan.id,stockId:String(plan.data.stockId),expectedVersion:Number(plan.data.expectedVersion),
        oldCents:Number(plan.data.oldCents),newCents:Number(plan.data.newCents),effectiveOn:String(plan.data.effectiveOn),
        reference:String(form.get('reference')??''),reason:String(form.get('reason')??''),reviewed:form.get('reviewed')==='on',
      }});
      setNotice('Markdown withdrawn. Stock price and sales history were not changed.');
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the markdown withdrawal.');}
  }
  return <section aria-label="Inventory markdowns" style={panel}>
    <h2>Inventory markdowns</h2>
    <p>Schedule a lower price for a future UTC date. Nothing changes automatically. Apply a due plan only if the original on-floor price and version are still current.</p>
    {(notice||appliedNotice)&&<p role="status">{notice||appliedNotice}</p>}
    {error&&<p role="alert">{error}</p>}
    <form aria-label="Schedule markdown" onSubmit={schedule} style={{display:'grid',gap:space.sm}}>
      <label>On-floor item <select value={selected} required onChange={event=>setSelected(event.target.value)}>
        <option value="">Choose stock</option>
        {floor.map(row=><option key={row.id} value={row.id}>{String(row.data.sku)} · {row.title}</option>)}
      </select></label>
      {item&&<p>Current asking price: {money(item.data.askingPriceCents)}</p>}
      <label>New lower price (USD) <input name="price" inputMode="decimal" maxLength={9} required/></label>
      <label>Effective date (UTC) <input name="due" type="date" min={tomorrow} required/></label>
      <label>Markdown reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>Why mark this item down? <textarea name="reason" minLength={5} maxLength={180} required/></label>
      <label><input type="checkbox" name="reviewed" required/> I reviewed the original price, new price and effective date.</label>
      <button style={buttonStyles.primary} disabled={!canEdit||!item}>Schedule reviewed markdown</button>
    </form>
    <section aria-label="Markdown history">
      <h3>Markdown history</h3>
      {!plans.length&&<p>No markdowns are scheduled.</p>}
      {plans.map(plan=>{
        const applied=events.find(event=>event.data.planId===plan.id);
        const withdrawn=withdrawals.find(event=>event.data.planId===plan.id);
        const current=stock.find(row=>row.id===plan.data.stockId);
        const stale=current?.status!=='on_floor'||current?.version!==plan.data.expectedVersion||current?.data.askingPriceCents!==plan.data.oldCents;
        const due=String(plan.data.effectiveOn)<=today;
        return <details key={plan.id} style={panel}>
          <summary>{String(plan.data.reference)} · {String(plan.data.sku)} · {money(plan.data.oldCents)} to {money(plan.data.newCents)}</summary>
          <p>{String(plan.data.stockTitle)} · Effective {String(plan.data.effectiveOn)} UTC</p>
          <p>{String(plan.data.reason)}</p>
          {withdrawn?<p>Withdrawn {String(withdrawn.data.withdrawnOn)} UTC · {String(withdrawn.data.reference)} · {String(withdrawn.data.reason)} · Audit {withdrawn.id}</p>:
            applied?<p>Applied {String(applied.data.appliedOn)} UTC · Audit {applied.id}</p>:
            stale?<p>Original floor price or version changed. This plan cannot be applied.</p>:
            due?<form aria-label={'Apply markdown '+String(plan.data.reference)} onSubmit={event=>void apply(event,plan.id)}>
              <label><input type="checkbox" name="reviewed" required/> Apply the reviewed price to current on-floor stock.</label>{' '}
              <button style={buttonStyles.secondary} disabled={!canEdit}>Apply due markdown</button>
            </form>:<p>Not due yet. No price has changed.</p>}
          {!withdrawn&&!applied&&!stale&&<details style={panel}>
            <summary>Withdraw unapplied markdown</summary>
            <form aria-label={'Withdraw markdown '+String(plan.data.reference)} style={panel} onSubmit={event=>void withdraw(event,plan)}>
              <label>Withdrawal evidence reference <input name="reference" required minLength={3} maxLength={80}/></label>
              <label>Why withdraw this plan? <textarea name="reason" required minLength={8} maxLength={180}/></label>
              <label><input type="checkbox" name="reviewed" required/> I verified the original plan and current asking price. Withdrawal does not change stock price.</label>
              <button style={buttonStyles.secondary} disabled={!canEdit}>Record markdown withdrawal</button>
            </form>
          </details>}
        </details>;
      })}
    </section>
  </section>;
}
