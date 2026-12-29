'use client';
import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPrepIngredientPlan,type FoodPrepPlanLine,type FoodRegisterMenu} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import FoodTruckPrepCostSources from './FoodTruckPrepCostSources';
import FoodTruckPrepRun from './FoodTruckPrepRun';
import {prepAvailabilityCandidates,type FoodPrepAvailabilityHandoff} from './food-prep-availability-handoff';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const control={width:'100%',boxSizing:'border-box',minHeight:44,padding:8,borderRadius:6,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const primary={...buttonStyles.primary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const row={display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'} satisfies CSSProperties;
const pairReference=(line:Pick<FoodPrepPlanLine,'itemId'|'variantId'>)=>JSON.stringify([line.itemId,line.variantId]);
const reference=(line:Pick<FoodPrepPlanLine,'itemId'|'variantId'|'modifierIds'>)=>JSON.stringify([line.itemId,line.variantId,line.modifierIds??null]);
const whole=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=999_999_999;
const labels={covered:'Base recipe found',missing_recipe:'No complete published recipe',unsupported_modifiers:'No complete exact recipe for selected modifiers',quantity_limit:'Recipe quantity exceeds supported limits'} as const;

function validPlan(result:FoodPrepIngredientPlan,station:string,menu:string,lines:FoodPrepPlanLine[]){
  if(!result||result.stationId!==station||result.menuId!==menu||!Number.isFinite(Date.parse(result.observedAt))||
    !['coverage_unknown','balance_unknown','recorded_balances'].includes(result.status)||!Array.isArray(result.lines)||
    result.lines.length!==lines.length||!Array.isArray(result.ingredients)||result.ingredients.length>300)return false;
  if(!lines.every((line,index)=>{const read=result.lines[index];return read&&reference(read)===reference(line)&&read.quantity===line.quantity&&
    typeof read.name==='string'&&typeof read.variantName==='string'&&Object.hasOwn(labels,read.status)&&
    (read.status!=='covered'||typeof read.recipeId==='string'&&whole(read.recipeRevision)&&read.recipeRevision>0&&(!line.modifierIds?.length||read.recipeKind==='exact_modifier'));}))return false;
  if(result.status==='coverage_unknown')return result.ingredients.length===0;
  if(!result.ingredients.length||result.lines.some(line=>line.status!=='covered')||new Set(result.ingredients.map(i=>i.ingredientId)).size!==result.ingredients.length)return false;
  if(!result.ingredients.every(i=>typeof i.name==='string'&&['g','mL','each'].includes(i.unit)&&whole(i.required)&&i.required>0&&whole(i.revision)&&
    (i.onHand===null?i.shortage===null:whole(i.onHand)&&i.shortage===Math.max(0,i.required-i.onHand))))return false;
  return (result.status==='balance_unknown')===result.ingredients.some(i=>i.onHand===null);
}

export default function FoodTruckPrepIngredientPlan({tenant,station,disabled,onAvailabilityReview,onCountReview,onReorderReview}:{tenant:string;station:string;disabled:boolean;onAvailabilityReview?:(handoff:FoodPrepAvailabilityHandoff)=>void;onCountReview?:(ingredients:FoodPrepIngredientPlan['ingredients'])=>void;onReorderReview?:(ingredient:FoodPrepIngredientPlan['ingredients'][number])=>void}){
  const [menu,setMenu]=useState<FoodRegisterMenu|null>(null),[pick,setPick]=useState(''),[amount,setAmount]=useState('');
  const [lines,setLines]=useState<FoodPrepPlanLine[]>([]),[result,setResult]=useState<FoodPrepIngredientPlan|null>(null);
  const [chosen,setChosen]=useState<string[]>([]),[noOptions,setNoOptions]=useState(false);
  const [countSelection,setCountSelection]=useState<string[]>([]);
  useEffect(()=>setCountSelection([]),[result]);
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState('');
  const request=useRef<AbortController|null>(null),locked=useRef(false);
  useEffect(()=>()=>{request.current?.abort();request.current=null;},[tenant,station]);
  const options=menu?.definition.items.flatMap(item=>item.variants.map(variant=>({itemId:item.id,variantId:variant.id,name:item.name,variantName:variant.name,groups:item.modifierGroups})))??[];
  const select=options.find(x=>pairReference(x)===pick),quantity=/^[1-9][0-9]{0,2}$/.test(amount)?Number(amount):0;
  const selectionValid=!!select&&select.groups.every(g=>{const n=g.options.filter(o=>chosen.includes(o.id)).length;return n>=g.minimum&&n<=g.maximum;});
  const explicit=chosen.length>0?[...chosen].sort():noOptions?[]:undefined;
  const candidate=select?{itemId:select.itemId,variantId:select.variantId,quantity,...(explicit!==undefined?{modifierIds:explicit}:{})}:null;
  const duplicate=!!candidate&&lines.some(line=>reference(line)===reference(candidate));
  const run=async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(locked.current||disabled||getActiveTenantId()!==tenant)return;
    request.current?.abort();const controller=new AbortController();request.current=controller;locked.current=true;
    setBusy(true);setProblem('');setResult(null);
    try{await fn(controller.signal);}catch(e){if(!controller.signal.aborted&&getActiveTenantId()===tenant)setProblem(e&&typeof e==='object'&&'error' in e?String(e.error):'Unable to verify this prep plan. Refresh the menu and try again.');}
    finally{if(request.current===controller){locked.current=false;setBusy(false);}}
  };
  const open=()=>void run(async signal=>{setMenu(null);setLines([]);setPick('');setAmount('');setChosen([]);setNoOptions(false);const saved=await api.menu(tenant,station,signal);
    if(signal.aborted||getActiveTenantId()!==tenant)return;setMenu(saved);});
  const add=(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(disabled||busy||!candidate||!quantity||quantity>500||lines.length>=12||duplicate||explicit!==undefined&&!selectionValid)return;
    setLines(current=>[...current,candidate]);setResult(null);setPick('');setAmount('');setChosen([]);setNoOptions(false);setProblem('');
  };
  const calculate=()=>{if(!menu||!lines.length)return;void run(async signal=>{
    const data=await api.prepIngredientPlan(tenant,station,menu.id,lines,signal);
    if(signal.aborted||getActiveTenantId()!==tenant)return;
    if(!validPlan(data,station,menu.id,lines))throw new Error('Unverified prep plan');setResult(data);
  });};
  const candidates=result?prepAvailabilityCandidates(result):null;
  return <section aria-label="Ingredient prep plan" style={panel}>
    <h3 style={{margin:0}}>Plan ingredients for prep</h3>
    <p style={{margin:0}}>Combine planned portions across up to 12 menu configurations, including separately published exact modifier choices. This is an internal estimate against the latest recorded balances, not physical availability, stock reservation, purchase or deduction. Recheck after any delivery, count, sale or recipe change.</p>
    <button type="button" style={button} disabled={disabled||busy} onClick={open}>{menu?'Reload current menu (clears plan)':'Open current prep menu'}</button>
    {problem&&<p role="alert">{problem}</p>}
    {menu&&<>
      <strong>{menu.definition.label}</strong>
      <form onSubmit={add} style={{display:'grid',gap:8}}>
        <label>Item and size to prep<select style={control} value={pick} disabled={disabled||busy||lines.length>=12} onChange={e=>{setPick(e.currentTarget.value);setChosen([]);setNoOptions(false);}}>
          <option value="">Choose item and size</option>{options.filter(option=>option.groups.length>0||!lines.some(line=>pairReference(line)===pairReference(option))).map(option=><option key={pairReference(option)} value={pairReference(option)}>{option.name} · {option.variantName}{option.groups.length?' (choose modifier configuration)':''}</option>)}
        </select></label>
        {select&&select.groups.length>0&&<section aria-label="Prep modifier configuration" style={panel}>
          <p style={{margin:0}}>Choose the exact options planned for these portions. Leaving them unspecified deliberately withholds totals.</p>
          {select.groups.map(group=><fieldset key={group.id} style={{minWidth:0,margin:0}}><legend>{group.name} ({group.minimum}-{group.maximum})</legend>
            {group.options.map(option=><label key={option.id} style={{display:'block'}}><input type="checkbox" checked={chosen.includes(option.id)}
              disabled={busy||disabled||noOptions} onChange={e=>setChosen(current=>e.target.checked?[...current,option.id]:current.filter(id=>id!==option.id))}/> {option.name}</label>)}
          </fieldset>)}
          {select.groups.every(g=>g.minimum===0)&&<label><input type="checkbox" checked={noOptions} disabled={busy||disabled}
            onChange={e=>{setNoOptions(e.target.checked);setChosen([]);}}/> Plan no modifier options (ordinary base recipe)</label>}
          {explicit!==undefined&&!selectionValid&&<p role="status">Select the required number of options before adding these portions.</p>}
        </section>}
        <label>Planned portions<input inputMode="numeric" maxLength={3} value={amount} disabled={disabled||busy||lines.length>=12} style={control} onChange={e=>setAmount(e.currentTarget.value)}/></label>
        <button style={button} disabled={disabled||busy||!select||!quantity||quantity>500||lines.length>=12||duplicate||explicit!==undefined&&!selectionValid}>Add prep line</button>
      </form>
      {lines.map((line,index)=>{const option=options.find(x=>pairReference(x)===pairReference(line));return <div style={row} key={reference(line)}>
        <strong>{line.quantity} × {option?.name} · {option?.variantName}</strong>
        {option?.groups.length? <span>{line.modifierIds===undefined?'Options unspecified':line.modifierIds.length===0?'No options':option.groups.flatMap(g=>g.options).filter(o=>line.modifierIds?.includes(o.id)).map(o=>o.name).join(', ')}</span>:null}
        <button type="button" style={button} disabled={busy||disabled} aria-label={'Remove prep line '+(index+1)} onClick={()=>{setLines(current=>current.filter((_,i)=>i!==index));setResult(null);}}>Remove</button>
      </div>;})}
      <button type="button" style={primary} disabled={disabled||busy||!lines.length} onClick={calculate}>{result?'Recheck ingredient balances':'Calculate ingredient needs'}</button>
    </>}
    {busy&&<p role="status">Checking current menu and ingredient records…</p>}
    {result&&<section aria-label="Prep ingredient results" style={{display:'grid',gap:8}}>
      <p>Recorded snapshot: {new Date(result.observedAt).toLocaleString()} — no guarantee of stock on hand now.</p>
      {result.lines.map(line=><p key={reference(line)} style={{margin:0}}>{line.quantity} × {line.name} · {line.variantName}: {line.status==='covered'&&line.recipeKind==='exact_modifier'?'Exact modifier recipe found':labels[line.status]}{line.status==='covered'?' · Recipe revision '+line.recipeRevision:''}</p>)}
      {result.status==='coverage_unknown'?<p role="status">Complete recipe coverage could not be verified. Combined ingredient needs are withheld; review the menu recipes before planning this batch.</p>:<>
        {result.status==='balance_unknown'&&<p role="status">One or more ingredients have no recorded physical count. Count them before treating this batch as ready.</p>}
        {result.ingredients.map(item=><article key={item.ingredientId} style={panel}>
          <strong>{item.name}</strong><span>Need {item.required} {item.unit}</span><span>Recorded balance {item.onHand===null?'unknown':item.onHand+' '+item.unit}</span>
          {item.shortage===null?<span>Shortage unknown · physical count needed</span>:item.shortage>0?<strong>Recorded shortfall {item.shortage} {item.unit}</strong>:<span>No shortfall on recorded balance</span>}
          {onReorderReview&&item.shortage!==null&&item.shortage>0&&<button type="button" style={button} disabled={disabled||busy}
            onClick={()=>{if(getActiveTenantId()===tenant)onReorderReview(item);}}>Review replenishment for {item.name}</button>}
          {onCountReview&&<button type="button" style={button} disabled={disabled||busy} onClick={()=>{if(getActiveTenantId()===tenant)onCountReview([item]);}}>Physically recount {item.name}</button>}
          {onCountReview&&<label><input type="checkbox" checked={countSelection.includes(item.ingredientId)}
            disabled={disabled||busy||(!countSelection.includes(item.ingredientId)&&countSelection.length>=12)}
            onChange={e=>{const checked=e.target.checked;setCountSelection(old=>checked?[...old,item.ingredientId]:old.filter(id=>id!==item.ingredientId));}}/> Include {item.name} in physical recount run</label>}
        </article>)}
        {onCountReview&&<div style={panel}>
          <strong>{countSelection.length}/12 ingredients selected for physical recount</strong>
          <button type="button" style={button} disabled={disabled||busy||!result.ingredients.some(i=>i.shortage===null||i.shortage>0)||result.ingredients.filter(i=>i.shortage===null||i.shortage>0).length>12}
            onClick={()=>setCountSelection(result.ingredients.filter(i=>i.shortage===null||i.shortage>0).map(i=>i.ingredientId))}>Select ingredients with recorded shortfall or unknown count</button>
          {result.ingredients.filter(i=>i.shortage===null||i.shortage>0).length>12&&<p>More than 12 need attention. Select the ingredients you can physically measure in this run.</p>}
          <button type="button" style={primary} disabled={disabled||busy||countSelection.length<2||countSelection.length>12}
            onClick={()=>{if(getActiveTenantId()!==tenant)return;const exact=countSelection.flatMap(id=>result.ingredients.filter(i=>i.ingredientId===id));if(exact.length===countSelection.length)onCountReview(exact);}}>Review selected physical recount run</button>
          <button type="button" style={button} disabled={disabled||busy||!countSelection.length} onClick={()=>setCountSelection([])}>Clear recount selection</button>
        </div>}
      </>}
    </section>}
    {candidates&&onAvailabilityReview&&<section aria-label="Prep shortfall service decision" style={panel}>
      <h4 style={{margin:0}}>Review menu service after the recorded shortage</h4><p>These planned configurations used an ingredient with a combined recorded shortfall. It does not prove that any item or size is physically sold out. Check remaining portions, other sizes and choices before deciding.</p>
      {candidates.items.map(i=><p key={i.itemId} style={{margin:0}}>{i.name}: {i.ingredients.join(', ')}</p>)}
      <button type="button" style={button} disabled={disabled||busy} onClick={()=>{if(getActiveTenantId()===tenant)onAvailabilityReview({...candidates,requestId:crypto.randomUUID()});}}>Review affected items in register availability</button>
    </section>}
    {result?.basis&&result.status!=='coverage_unknown'&&<FoodTruckPrepCostSources key={tenant+':'+station+':'+result.basis+':'+result.observedAt} tenant={tenant} station={station} plan={result} lines={lines} disabled={disabled||busy}/>}
    <FoodTruckPrepRun key={tenant+':'+station} tenant={tenant} station={station} result={result} disabled={disabled||busy}/>
  </section>;
}
