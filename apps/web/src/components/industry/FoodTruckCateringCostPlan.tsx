'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodCateringCostInput,type FoodCateringCostPlan} from '@/lib/auth';
import {buttonStyles} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} as const;
const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
function cents(raw:string){
  if(!raw)return null;
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(raw))throw new Error('Use a dollar amount with no more than two decimal places.');
  const [d,c='']=raw.split('.');
  const n=Number(d)*100+Number(c.padEnd(2,'0'));
  if(n>100000000)throw new Error('A line estimate cannot exceed $1,000,000.');
  return n;
}
type Pending={line:number;key:string;input:FoodCateringCostInput};
export default function FoodTruckCateringCostPlan({tenant,inquiry,quote}:{tenant:string;inquiry:string;quote:string}){
  const [plan,setPlan]=useState<FoodCateringCostPlan|null>(null),[pending,setPending]=useState<Pending|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  const load=async()=>{setPlan(null);setPlan(await api.cateringCostPlan(tenant,inquiry,quote));};
  const run=async(work:()=>Promise<void>)=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not verify the worksheet.');}
    finally{lock.current=false;setBusy(false);}
  };
  const save=(entry:Pending)=>run(async()=>{
    setPending(entry);
    try{await api.recordCateringCostPlan(tenant,inquiry,quote,entry.line,entry.key,entry.input);}
    catch(e){
      if(e&&typeof e==='object'&&'code' in e&&['COST_CHANGED','COST_CONFLICT','COST_NOT_FOUND','CATERING_INVALID','CATERING_MANAGER_REQUIRED'].includes(String(e.code)))setPending(null);
      throw e;
    }
    setPending(null);await load();
  });
  function submit(event:FormEvent<HTMLFormElement>,line:FoodCateringCostPlan['lines'][number]){
    event.preventDefault();
    const values=new FormData(event.currentTarget),get=(key:string)=>String(values.get(key)??'').trim();
    try{
      const laborCents=cents(get('labor')),materialCents=cents(get('material'));
      if(laborCents===null&&materialCents===null)throw new Error('Add at least one estimate.');
      const sourceRef=get('reference').toUpperCase();
      if(!/^[A-Z0-9][A-Z0-9-]{5,39}$/.test(sourceRef)||get('confirm')!=='yes')throw new Error('Confirm the estimate and enter an internal reference.');
      void save({line:line.lineNo,key:crypto.randomUUID(),input:{laborCents,materialCents,sourceRef,sourceDate:get('date'),
        expectedRevision:line.estimate?.revision??0,plannedQty:line.quantity,estimateOnly:true}});
    }catch(e){setError(e instanceof Error?e.message:'Check the estimate.');}
  }
  return <details><summary>Internal catering cost worksheet</summary>
    <section aria-label="Internal catering cost worksheet" style={{display:'grid',gap:8,overflowWrap:'anywhere'}}>
      <p>Use total estimates for each approved line, not per-serving amounts. Blank means unknown. These are not paid balances or profit.</p>
      {error&&<p role="alert">{error}</p>}
      <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(load)}>Load cost estimates</button>
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>void save(pending)}>Retry original estimate</button>}
      {plan&&<>
        {plan.totals?<p>Estimated labor {money(plan.totals.laborCents)} · Estimated materials {money(plan.totals.materialCents)}</p>
          :<p>Totals unavailable until labor and materials are known for every line.</p>}
        {plan.lines.map(line=><form key={line.lineNo+':'+(line.estimate?.revision??0)} aria-label={'Plan estimated costs for '+line.item}
          style={{display:'grid',gap:6,minWidth:0}} onSubmit={e=>submit(e,line)}>
          <strong>{line.quantity} × {line.item}</strong>
          {line.estimate&&<p>Estimate revision {line.estimate.revision} · {line.estimate.sourceRef} · {line.estimate.sourceDate}</p>}
          <label>Estimated labor (dollars) <input name="labor" inputMode="decimal" maxLength={10}
            defaultValue={line.estimate?.laborCents!=null?(line.estimate.laborCents/100).toFixed(2):''}/></label>
          <label>Estimated materials (dollars) <input name="material" inputMode="decimal" maxLength={10}
            defaultValue={line.estimate?.materialCents!=null?(line.estimate.materialCents/100).toFixed(2):''}/></label>
          <label>Internal source reference <input name="reference" required maxLength={40} autoComplete="off"/></label>
          <label>Source date (UTC) <input name="date" type="date" required/></label>
          <label><input name="confirm" value="yes" type="checkbox" required/> These are planning estimates only.</label>
          <button type="submit" style={button} disabled={busy||!!pending}>Save line estimate</button>
        </form>)}
      </>}
    </section>
  </details>;
}
