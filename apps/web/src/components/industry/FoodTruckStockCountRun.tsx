'use client';
import {useEffect,useId,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import FoodTruckStockMeasurePad from './FoodTruckStockMeasurePad';
import FoodTruckMeasuredConversion from './FoodTruckMeasuredConversion';
import type {MeasuredConversion} from './food-measured-unit';
import type {FoodStockIngredient} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const limit=12;
const panel={...cardStyle,color:semantic.text,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const field={boxSizing:'border-box',width:'100%',minHeight:44,background:semantic.bg,color:semantic.text} satisfies CSSProperties;
export type FoodCountRunBasis=Pick<FoodStockIngredient,'id'|'name'|'unit'|'revision'>;
type CountRun={items:FoodCountRunBasis[];index:number;priorRecorded:number;reason:string;stale:boolean;skipped:FoodCountRunBasis[]};
type Props={ingredients:FoodStockIngredient[];disabled:boolean;refresh:()=>void;
  spotCountRequest?:number; prepCountRequest?:{requestId:string;ingredients:FoodCountRunBasis[]}; reportDraft?:(hasDraft:boolean)=>void;
  record:(basis:FoodCountRunBasis,quantity:number,reason:string,accepted:()=>void,stale:()=>void)=>void};
const exactBasis=({id,name,unit,revision}:FoodStockIngredient):FoodCountRunBasis=>({id,name,unit,revision});

export default function FoodTruckStockCountRun({ingredients,disabled,refresh,record,spotCountRequest,prepCountRequest,reportDraft}:Props){
  const skipNote=useId();
  const [chosen,setChosen]=useState<string[]>([]);
  const [reason,setReason]=useState('');
  const [ingredientSearch,setIngredientSearch]=useState('');
  const [measured,setMeasured]=useState('');
  const [conversion,setConversion]=useState<MeasuredConversion|null>(null);
  function changeMeasured(value:string){setMeasured(value);setConversion(null);}
  const [run,setRun]=useState<CountRun|null>(null);
  const details=useRef<HTMLDetailsElement>(null);
  const summary=useRef<HTMLElement>(null);
  const heading=useRef<HTMLHeadingElement|null>(null);
  const focus=useRef(false);
  const current=run?.items[run.index];
  const recorded=run?run.priorRecorded+run.index-run.skipped.length:0;
  const measurementReason=run?run.reason+(conversion?' ['+conversion.note+']':''):'';
  const searchWords=ingredientSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const selected=new Set(chosen);
  const matches=ingredients.filter(item=>!selected.has(item.id)&&searchWords.every(word=>item.name.toLowerCase().includes(word)));
  const shownIngredients=searchWords.length?[...ingredients.filter(item=>selected.has(item.id)),...matches]:ingredients;
  const latest=current?ingredients.find(row=>row.id===current.id&&row.name===current.name&&row.unit===current.unit):undefined;
  const changed=Boolean(run?.stale||!latest||latest.revision!==current?.revision);
  const canAcceptBasis=Boolean(current&&latest&&latest.revision>current.revision);
  useEffect(()=>{
    if(!focus.current||disabled)return;
    focus.current=false;heading.current?.focus();
  },[disabled,current?.id,run?.index]);
  const hasDraft=Boolean(chosen.length||reason||run);
  useEffect(()=>{reportDraft?.(hasDraft);},[hasDraft,reportDraft]);
  const handledSpotCount=useRef(0);
  useEffect(()=>{
    if(disabled||!spotCountRequest||spotCountRequest===handledSpotCount.current)return;
    handledSpotCount.current=spotCountRequest;
    if(hasDraft||!details.current)return;
    details.current.open=true;
    summary.current?.focus();
  },[disabled,hasDraft,spotCountRequest]);
  const handledPrepCount=useRef('');
  useEffect(()=>{
    if(disabled||!prepCountRequest||prepCountRequest.requestId===handledPrepCount.current)return;
    handledPrepCount.current=prepCountRequest.requestId;
    if(hasDraft||!details.current)return;
    const expected=prepCountRequest.ingredients;
    if(!expected.length||expected.length>limit||new Set(expected.map(row=>row.id)).size!==expected.length||!expected.every(item=>ingredients.some(row=>row.id===item.id&&row.name===item.name&&row.unit===item.unit&&row.revision===item.revision)))return;
    setChosen(expected.map(row=>row.id));setReason('Physical recount from reviewed prep plan');setIngredientSearch('');
    details.current.open=true;summary.current?.focus();
  },[disabled,hasDraft,prepCountRequest,ingredients]);
  function start(){
    if(disabled||!reason.trim()||!chosen.length||chosen.length>limit)return;
    const items=chosen.flatMap(id=>ingredients.filter(row=>row.id===id).map(exactBasis));
    if(items.length!==chosen.length||new Set(items.map(row=>row.id)).size!==chosen.length)return;
    focus.current=true;changeMeasured('');setRun({items,index:0,priorRecorded:0,reason:reason.trim(),stale:false,skipped:[]});
  }
  function useFresh(){
    if(!run||!current||!latest||disabled||!canAcceptBasis)return;
    changeMeasured('');setRun({...run,stale:false,items:run.items.map((item,index)=>index===run.index?exactBasis(latest):item)});
  }
  function skipCurrent(){
    if(!run||!current||disabled)return;
    focus.current=true;changeMeasured('');
    setRun(previous=>previous===run
      ?{...previous,index:previous.index+1,stale:false,skipped:[...previous.skipped,current]}
      :previous);
  }
  function revisitSkipped(){
    if(!run||current||!run.skipped.length||disabled)return;
    focus.current=true;changeMeasured('');
    // Keep the original item revisions so a changed ingredient still requires an explicit fresh check.
    setRun({...run,items:run.skipped,index:0,priorRecorded:recorded,stale:false,skipped:[]});
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!run||!current||changed||disabled||!/^\d{1,9}$/.test(measured)||measurementReason.length>200||(conversion&&(conversion.quantity!==Number(measured)||conversion.target!==current.unit)))return;
    record(current,Number(measured),measurementReason,()=>{
      focus.current=true;changeMeasured('');
      setRun(previous=>previous===run?{...previous,index:previous.index+1,stale:false}:previous);
    },()=>{
      setRun(previous=>previous===run?{...previous,stale:true}:previous);
    });
  }
  return <details ref={details}><summary ref={summary}>Physical count run</summary><section aria-label="Physical count run" style={panel}>
    <p>Count up to {limit} loaded ingredients in sequence. Enter a real measurement for each item. Every confirmation records one count, never a purchase or delivery.</p>
    {spotCountRequest&&!hasDraft&&<p role="status">No ingredients are preselected because this modified order does not identify what was used. Choose items you can physically count.</p>}
    {!ingredients.length&&!run&&<p>No ingredients are loaded for this station.</p>}
    {!run?<div style={panel}>
      <label>Private count reason<input style={field} maxLength={200} value={reason} disabled={disabled}
        onChange={event=>setReason(event.currentTarget.value)} /></label>
      {ingredients.length>0&&<label>Find loaded ingredients<input type="search" style={field} maxLength={100} value={ingredientSearch}
        disabled={disabled} onChange={event=>setIngredientSearch(event.currentTarget.value)} /></label>}
      <fieldset style={{minWidth:0,margin:0}}><legend>Ingredients to count ({chosen.length}/{limit})</legend>
        {searchWords.length>0&&!matches.length&&<p role="status">No other loaded ingredients match.</p>}
        {shownIngredients.map(item=><label key={item.id} style={{display:'flex',alignItems:'center',minHeight:44,gap:8}}>
          <input type="checkbox" checked={chosen.includes(item.id)}
            disabled={disabled||(!chosen.includes(item.id)&&chosen.length>=limit)}
            onChange={()=>setChosen(previous=>previous.includes(item.id)?previous.filter(id=>id!==item.id):[...previous,item.id])}/>
          Count {item.name} · {item.unit}
        </label>)}
      </fieldset>
      <button type="button" style={button} disabled={disabled||!reason.trim()||!chosen.length} onClick={start}>Start count run</button>
    </div>:current?<form aria-label="Record physical count" style={panel} onSubmit={submit}>
      <h4 ref={heading} tabIndex={-1}>{current.name}</h4>
      <p>Item {run.index+1} of {run.items.length} · {recorded} recorded{run.skipped.length>0?` · ${run.skipped.length} skipped`:''} · {current.unit}</p>
      <p>Reason: {run.reason}</p>
      {changed&&<div style={panel}>
        <p role="alert">Recheck this item before recording a new count.</p>
        <button type="button" style={button} disabled={disabled} onClick={refresh}>Refresh ingredient basis</button>
        {canAcceptBasis&&<button type="button" style={button} disabled={disabled} onClick={useFresh}>Use refreshed basis</button>}
      </div>}
      <label>Measured quantity ({current.unit})<input style={field} value={measured} onChange={event=>changeMeasured(event.currentTarget.value)}
        required inputMode="numeric" maxLength={9} disabled={disabled||changed}/></label>
      <FoodTruckStockMeasurePad name={current.name} unit={current.unit} value={measured} change={changeMeasured} disabled={disabled||changed}/>
      {(current.unit==='g'||current.unit==='mL')&&<FoodTruckMeasuredConversion key={current.id+':'+current.revision} target={current.unit} disabled={disabled||changed} onUse={value=>{setMeasured(String(value.quantity));setConversion(value);}}/>}
      {conversion&&<p role="status">Count audit: {conversion.note}</p>}
      {measurementReason.length>200&&<p role="alert">The private count reason and observed measurement exceed 200 characters. End this count run and use a shorter reason, or enter an actual native-unit measurement.</p>}
      <button type="submit" style={button} disabled={disabled||changed||!/^\d{1,9}$/.test(measured)||measurementReason.length>200}>Record count and next</button>
      <button type="button" style={button} disabled={disabled} onClick={skipCurrent} aria-describedby={skipNote}>
        Skip ingredient without recording
      </button>
      <small id={skipNote}>Use this if you cannot count this item. Skipping discards any typed quantity and leaves stock unchanged.</small>
    </form>:<h4 ref={heading} tabIndex={-1} role="status">{recorded} physical count{recorded===1?'':'s'} recorded.{run.skipped.length>0?` ${run.skipped.length} ingredient${run.skipped.length===1?'':'s'} skipped.`:''}</h4>}
    {!!run?.skipped.length&&<ul aria-label="Skipped ingredients">
      {run.skipped.map(item=><li key={item.id}>{item.name} · {item.unit}</li>)}
    </ul>}
    {!!run?.skipped.length&&!current&&<button type="button" style={button} disabled={disabled} onClick={revisitSkipped}>
      Count skipped ingredients
    </button>}
    {run&&<button type="button" style={button} disabled={disabled} onClick={()=>{setRun(null);changeMeasured('');setChosen([]);setReason('');setIngredientSearch('');}}>
      {current?'End run without recording remaining items':'Start another count run'}
    </button>}
  </section></details>;
}
