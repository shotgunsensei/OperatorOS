'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPrepIngredientPlan,type FoodPrepRun,type FoodPrepRunMeasurementInput,type FoodPrepRunMeasurement,type FoodPrepRunCancelInput} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} as const;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box'} as const;
const panel={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0,overflowWrap:'anywhere'} as const;
const hash=/^[a-f0-9]{64}$/;
const validQuantity=(raw:string|undefined,max:number)=>raw!==undefined&&/^\d{1,9}$/.test(raw)&&Number(raw)<=max;
function verifiedPlan(run:FoodPrepRun,station:string){
  const p=run.snapshot;
  return !!run&&run.stationId===station&&hash.test(run.basis)&&p?.stationId===station&&p.status==='recorded_balances'&&
    Array.isArray(p.lines)&&p.lines.length>0&&p.lines.length<=12&&p.lines.every(l=>l.status==='covered'&&Array.isArray(l.components)&&l.components.length>0)&&
    Array.isArray(p.ingredients)&&p.ingredients.length>0&&p.ingredients.length<=300&&(!run.cancellation||(!run.measurement&&run.cancellation.stationId===station&&run.cancellation.planId===run.id&&run.cancellation.input?.planBasis===run.basis&&run.cancellation.input.notStarted===true));
}
function verifiesMeasurement(m:FoodPrepRunMeasurement,run:FoodPrepRun,id:string,input:FoodPrepRunMeasurementInput){
  if(!m||m.id!==id||m.note!==input.note||!Number.isFinite(Date.parse(m.recordedAt))||!Array.isArray(m.outputs)||
    m.outputs.length!==input.outputs.length||!Array.isArray(m.ingredients)||m.ingredients.length!==input.consumed.length)return false;
  if(!input.outputs.every((o,index)=>{const row=m.outputs[index],planned=run.snapshot.lines[o.lineNo-1]?.quantity;
    return planned!==undefined&&row?.lineNo===o.lineNo&&row.quantity===o.quantity&&row.planned===planned&&row.variance===o.quantity-planned;}))return false;
  return input.consumed.every(c=>{
    const row=m.ingredients.find(x=>x.ingredientId===c.ingredientId),expected=run.snapshot.lines.reduce((sum,l,i)=>
      sum+(l.components?.find(x=>x.ingredientId===c.ingredientId)?.quantity??0)*input.outputs[i].quantity,0);
    return row?.unit===c.unit&&row.measured===c.quantity&&row.expected===expected&&row.variance===c.quantity-expected;
  });
}
export default function FoodTruckPrepRun({tenant,station,result,disabled}:{tenant:string;station:string;result:FoodPrepIngredientPlan|null;disabled:boolean}){
  const [runs,setRuns]=useState<FoodPrepRun[]|null>(null),[selected,setSelected]=useState<FoodPrepRun|null>(null),[more,setMore]=useState(false),
    [busy,setBusy]=useState(false),[fault,setFault]=useState(''),[notice,setNotice]=useState(''),[retry,setRetry]=useState<(()=>Promise<void>)|null>(null);
  const [outputs,setOutputs]=useState<Record<number,string>>({}),[consumed,setConsumed]=useState<Record<string,string>>({});
  const lock=useRef(false),blocked=disabled||busy||!!retry;
  const canSave=result?.status==='recorded_balances'&&typeof result.basis==='string'&&hash.test(result.basis)&&result.lines.every(l=>Array.isArray(l.components)&&l.components.length>0);
  const open=(run:FoodPrepRun)=>{setSelected(run);setOutputs({});setConsumed({});};
  const work=async(fn:()=>Promise<void>)=>{
    if(lock.current||disabled||getActiveTenantId()!==tenant)return;
    lock.current=true;setBusy(true);setFault('');setNotice('');
    try{await fn();}
    catch(e){const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
      if(['REGISTER_STOCK_CHANGED','REGISTER_STOCK_NOT_FOUND','REGISTER_RECIPE_MENU_CHANGED'].includes(code))setRetry(null);
      setFault(e instanceof Error?e.message:'Could not confirm the original prep run. Retry only the saved reference.');}
    finally{lock.current=false;setBusy(false);}
  };
  const refresh=()=>void work(async()=>{
    const data=await api.prepRuns(tenant,station);
    if(getActiveTenantId()!==tenant)return;
    if(!Array.isArray(data.runs)||data.runs.some(r=>!verifiedPlan(r,station)))throw Error('Could not verify the original prep runs.');
    setRuns(data.runs);setMore(data.more);
    if(selected){const current=data.runs.find(r=>r.id===selected.id);if(current)open(current);}
  });
  const nextUnfinished=()=>void work(async()=>{const data=await api.nextUnfinishedPrepRun(tenant,station);if(getActiveTenantId()!==tenant)return;
    if(data.run===null){setSelected(null);setNotice('No unfinished prep runs on this station.');return;}
    if(!verifiedPlan(data.run,station)||data.run.measurement||data.run.cancellation)throw Error('Could not verify the next unfinished run.');
    const run=data.run;setRuns(prior=>[run,...(prior??[]).filter(r=>r.id!==run.id)]);open(run);setNotice('Oldest unfinished prep run opened. Record actual measurements or cancel only if prep never began.');
  });
  function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!canSave||!result||blocked)return;
    const form=new FormData(e.currentTarget),reference=String(form.get('reference')??'').trim(),id=crypto.randomUUID();
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(reference))return;
    const input={menuId:result.menuId,basis:result.basis!,reference,internalOnly:true as const,
      lines:result.lines.map(({itemId,variantId,quantity,modifierIds})=>({itemId,variantId,quantity,...(modifierIds!==undefined?{modifierIds}:{})}))};
    const fn=async()=>{
      const saved=await api.savePrepRun(tenant,station,id,input);
      if(getActiveTenantId()!==tenant)return;
      if(!verifiedPlan(saved,station)||saved.id!==id||saved.basis!==input.basis||saved.reference!==reference)throw Error('Original plan receipt not confirmed.');
      setRetry(null);setRuns(prior=>[saved,...(prior??[]).filter(r=>r.id!==id)]);open(saved);setNotice('Exact prep run saved. No ingredients reserved or deducted.');
    };
    setRetry(()=>fn);void work(fn);
  }
  function finish(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const run=selected;if(blocked||!run||run.measurement||run.cancellation)return;
    if(!run.snapshot.lines.every((_,i)=>validQuantity(outputs[i+1],500))||!run.snapshot.ingredients.every(i=>validQuantity(consumed[i.ingredientId],999999999)))return;
    const note=String(new FormData(e.currentTarget).get('note')??'').trim();
    if(!note)return;
    const id=crypto.randomUUID(),input:FoodPrepRunMeasurementInput={planBasis:run.basis,measuredOnly:true,note,
      outputs:run.snapshot.lines.map((_,i)=>({lineNo:i+1,quantity:Number(outputs[i+1])})),
      consumed:run.snapshot.ingredients.map(i=>({ingredientId:i.ingredientId,unit:i.unit,quantity:Number(consumed[i.ingredientId])}))};
    const fn=async()=>{
      const m=await api.recordPrepRunMeasurement(tenant,station,run.id,id,input);
      if(getActiveTenantId()!==tenant)return;
      if(!verifiesMeasurement(m,run,id,input))throw Error('Original physical measurements were not confirmed.');
      const finished={...run,measurement:m};setSelected(finished);setRuns(prior=>prior?.map(r=>r.id===run.id?finished:r)??[finished]);
      setRetry(null);setNotice('Measured output and ingredient use recorded. Stock and sales were not changed.');
    };
    setRetry(()=>fn);void work(fn);
  }
  function cancel(e:FormEvent<HTMLFormElement>){e.preventDefault();const run=selected;if(blocked||!run||run.measurement||run.cancellation)return;
    const form=new FormData(e.currentTarget),reason=String(form.get('reason')??'').trim();if(reason.length<2||reason.length>160||form.get('notStarted')!=='on')return;
    const id=crypto.randomUUID(),input:FoodPrepRunCancelInput={planBasis:run.basis,reason,notStarted:true};const fn=async()=>{
      const saved=await api.cancelPrepRun(tenant,station,run.id,id,input);if(getActiveTenantId()!==tenant)return;
      if(saved.id!==id||saved.planId!==run.id||saved.stationId!==station||JSON.stringify(saved.input)!==JSON.stringify(input)||!Number.isFinite(Date.parse(saved.recordedAt)))throw Error('Original cancellation not confirmed.');
      const next={...run,cancellation:saved};setSelected(next);setRuns(prior=>prior?.map(r=>r.id===run.id?next:r)??[next]);setRetry(null);setNotice('Unstarted prep run cancelled. No measured output, stock or cash movement recorded.');
    };setRetry(()=>fn);void work(fn);
  }
  const complete=!!selected&&selected.snapshot.lines.every((_,i)=>validQuantity(outputs[i+1],500))&&selected.snapshot.ingredients.every(i=>validQuantity(consumed[i.ingredientId],999999999));
  return <section aria-label="Measured prep runs" style={panel}>
    <h3 style={{margin:0}}>Prep runs and actual yield</h3>
    <p>Save the exact reviewed ingredient plan, then record physical output and measured ingredient use. This does not deduct stock; paid receipts already handle that. Variance is not assumed waste or accounting cost.</p>
    {fault&&<p role="alert">{fault}</p>}{notice&&<p role="status">{notice}</p>}
    {retry&&<><p role="status">Original command unconfirmed. Retry only the original reference or reopen the saved run after reload.</p>
      <button type="button" style={button} disabled={busy||disabled} onClick={()=>void work(retry)}>Retry original prep run action</button></>}
    {canSave&&<form aria-label="Save reviewed prep run" onSubmit={save} style={{display:'grid',gap:8}}>
      <label>Prep run reference<input style={field} name="reference" maxLength={48} required disabled={blocked}/></label>
      <button type="submit" style={button} disabled={blocked}>Save reviewed prep run</button>
    </form>}
    <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={blocked} onClick={nextUnfinished}>Work next unfinished prep run</button>
    <button type="button" style={button} disabled={blocked} onClick={refresh}>Load saved prep runs</button>
    {runs?.length===0&&<p>No saved prep runs yet.</p>}{more&&<p>Showing the most recent 25 runs.</p>}
    {runs?.map(run=><button key={run.id} type="button" style={button} disabled={blocked} onClick={()=>open(run)}>{run.reference} | {run.cancellation?'Cancelled before prep':run.measurement?'Measured':'Awaiting actual counts'}</button>)}
    {selected&&<article aria-label="Original prep run" style={panel}>
      <h4 style={{margin:0}}>{selected.reference}</h4><small>Original plan {selected.createdAt} (historical recorded balances)</small>
      {selected.cancellation?<section aria-label="Cancelled prep run receipt"><strong>Cancelled before prep started</strong><p>{selected.cancellation.input.reason} | {selected.cancellation.recordedAt}</p><small>No measured output or stock movement was created.</small></section>:selected.measurement?<section aria-label="Measured prep run receipt" style={panel}>
        <p>Recorded {selected.measurement.recordedAt} | {selected.measurement.note}</p>
        {selected.measurement.outputs.map((o,i)=><p key={o.lineNo}>{selected.snapshot.lines[i]?.name} | Planned {o.planned}, measured {o.quantity}, difference {o.variance}</p>)}
        {selected.measurement.ingredients.map(i=><p key={i.ingredientId}>{selected.snapshot.ingredients.find(c=>c.ingredientId===i.ingredientId)?.name} | Expected for measured output {i.expected} {i.unit}, measured use {i.measured}, variance {i.variance}</p>)}
      </section>:<form aria-label="Record actual prep measurements" onSubmit={finish} style={{display:'grid',gap:8}}>
        <p>Enter every physical count. Zero is a measurement; blank is not. Measure ingredient use separately, not from the recipe estimate.</p>
        {selected.snapshot.lines.map((l,i)=><div key={i} style={{...panel,padding:8}}><label>Line {i+1}: {l.name} | {l.variantName} | Planned {l.quantity}
          <input style={field} inputMode="numeric" maxLength={3} aria-label={'Actual portions for line '+(i+1)} value={outputs[i+1]??''} disabled={blocked}
            onChange={e=>setOutputs(v=>({...v,[i+1]:e.target.value}))}/></label><div style={{display:'flex',gap:6,flexWrap:'wrap'}}><button type="button" style={button} disabled={blocked} onClick={()=>setOutputs(v=>({...v,[i+1]:'0'}))}>Observed zero</button><button type="button" style={button} disabled={blocked||!(validQuantity(outputs[i+1],500)&&Number(outputs[i+1])>0)} onClick={()=>setOutputs(v=>({...v,[i+1]:String(Number(v[i+1])-1)}))}>−1 portion</button><button type="button" style={button} disabled={blocked||!!outputs[i+1]&&(!validQuantity(outputs[i+1],500)||Number(outputs[i+1])>=500)} onClick={()=>setOutputs(v=>({...v,[i+1]:String(Number(v[i+1]||0)+1)}))}>+1 observed portion</button></div></div>)}
        {selected.snapshot.ingredients.map(i=><label key={i.ingredientId}>{i.name} | Planned {i.required} {i.unit} | Historical available {i.onHand}
          <input style={field} inputMode="numeric" maxLength={9} aria-label={'Measured ingredient use '+i.name} value={consumed[i.ingredientId]??''} disabled={blocked}
            onChange={e=>setConsumed(v=>({...v,[i.ingredientId]:e.target.value}))}/></label>)}
        <label>Measurement note<input style={field} name="note" required maxLength={160} disabled={blocked}/></label>
        <button type="submit" style={{...buttonStyles.primary,minHeight:46}} disabled={blocked||!complete}>Record measured prep completion</button>
      </form>}
      {!selected.measurement&&!selected.cancellation&&<details><summary>Cancel unstarted prep run</summary><form aria-label="Cancel unstarted prep run" onSubmit={cancel} style={{display:'grid',gap:8}}><p>Only cancel if no prep began and no ingredients were used. If prep started, record the actual measurements instead.</p><label>Cancellation reason<input style={field} name="reason" required maxLength={160} disabled={blocked}/></label><label><input type="checkbox" name="notStarted" required disabled={blocked}/> Confirm no physical prep began or ingredients were used.</label><button type="submit" style={button} disabled={blocked}>Record unstarted prep cancellation</button></form></details>}
    </article>}
  </section>;
}
