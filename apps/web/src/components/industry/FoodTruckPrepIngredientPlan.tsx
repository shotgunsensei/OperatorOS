'use client';
import {useEffect,useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodPrepIngredientPlan,type FoodPrepPlanLine,type FoodRegisterMenu} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const control={width:'100%',boxSizing:'border-box',minHeight:44,padding:8,borderRadius:6,background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const primary={...buttonStyles.primary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const row={display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'} satisfies CSSProperties;
const reference=(line:Pick<FoodPrepPlanLine,'itemId'|'variantId'>)=>JSON.stringify([line.itemId,line.variantId]);
const whole=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=999_999_999;
const labels={covered:'Base recipe found',missing_recipe:'No complete published recipe',unsupported_modifiers:'Modifier ingredients are not supported',quantity_limit:'Recipe quantity exceeds supported limits'} as const;

function validPlan(result:FoodPrepIngredientPlan,station:string,menu:string,lines:FoodPrepPlanLine[]){
  if(!result||result.stationId!==station||result.menuId!==menu||!Number.isFinite(Date.parse(result.observedAt))||
    !['coverage_unknown','balance_unknown','recorded_balances'].includes(result.status)||!Array.isArray(result.lines)||
    result.lines.length!==lines.length||!Array.isArray(result.ingredients)||result.ingredients.length>300)return false;
  if(!lines.every((line,index)=>{const read=result.lines[index];return read&&reference(read)===reference(line)&&read.quantity===line.quantity&&
    typeof read.name==='string'&&typeof read.variantName==='string'&&Object.hasOwn(labels,read.status)&&
    (read.status!=='covered'||typeof read.recipeId==='string'&&whole(read.recipeRevision)&&read.recipeRevision>0);}))return false;
  if(result.status==='coverage_unknown')return result.ingredients.length===0;
  if(!result.ingredients.length||result.lines.some(line=>line.status!=='covered')||new Set(result.ingredients.map(i=>i.ingredientId)).size!==result.ingredients.length)return false;
  if(!result.ingredients.every(i=>typeof i.name==='string'&&['g','mL','each'].includes(i.unit)&&whole(i.required)&&i.required>0&&whole(i.revision)&&
    (i.onHand===null?i.shortage===null:whole(i.onHand)&&i.shortage===Math.max(0,i.required-i.onHand))))return false;
  return (result.status==='balance_unknown')===result.ingredients.some(i=>i.onHand===null);
}

export default function FoodTruckPrepIngredientPlan({tenant,station,disabled}:{tenant:string;station:string;disabled:boolean}){
  const [menu,setMenu]=useState<FoodRegisterMenu|null>(null),[pick,setPick]=useState(''),[amount,setAmount]=useState('');
  const [lines,setLines]=useState<FoodPrepPlanLine[]>([]),[result,setResult]=useState<FoodPrepIngredientPlan|null>(null);
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState('');
  const request=useRef<AbortController|null>(null),locked=useRef(false);
  useEffect(()=>()=>{request.current?.abort();request.current=null;},[tenant,station]);
  const options=menu?.definition.items.flatMap(item=>item.variants.map(variant=>({itemId:item.id,variantId:variant.id,name:item.name,variantName:variant.name,unsupported:!!item.modifierGroups.length})))??[];
  const select=options.find(x=>reference(x)===pick),quantity=/^[1-9][0-9]{0,2}$/.test(amount)?Number(amount):0;
  const run=async(fn:(signal:AbortSignal)=>Promise<void>)=>{
    if(locked.current||disabled||getActiveTenantId()!==tenant)return;
    request.current?.abort();const controller=new AbortController();request.current=controller;locked.current=true;
    setBusy(true);setProblem('');setResult(null);
    try{await fn(controller.signal);}catch(e){if(!controller.signal.aborted&&getActiveTenantId()===tenant)setProblem(e&&typeof e==='object'&&'error' in e?String(e.error):'Unable to verify this prep plan. Refresh the menu and try again.');}
    finally{if(request.current===controller){locked.current=false;setBusy(false);}}
  };
  const open=()=>void run(async signal=>{setMenu(null);setLines([]);setPick('');setAmount('');const saved=await api.menu(tenant,station,signal);
    if(signal.aborted||getActiveTenantId()!==tenant)return;setMenu(saved);});
  const add=(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(disabled||busy||!select||!quantity||quantity>500||lines.length>=12||lines.some(line=>reference(line)===pick))return;
    setLines(current=>[...current,{itemId:select.itemId,variantId:select.variantId,quantity}]);setResult(null);setPick('');setAmount('');setProblem('');
  };
  const calculate=()=>{if(!menu||!lines.length)return;void run(async signal=>{
    const data=await api.prepIngredientPlan(tenant,station,menu.id,lines,signal);
    if(signal.aborted||getActiveTenantId()!==tenant)return;
    if(!validPlan(data,station,menu.id,lines))throw new Error('Unverified prep plan');setResult(data);
  });};
  return <section aria-label="Ingredient prep plan" style={panel}>
    <h3 style={{margin:0}}>Plan ingredients for prep</h3>
    <p style={{margin:0}}>Combine planned portions across up to 12 menu variants. This is an internal estimate against the latest recorded balances, not physical availability, stock reservation, purchase or deduction. Recheck after any delivery, count, sale or recipe change.</p>
    <button type="button" style={button} disabled={disabled||busy} onClick={open}>{menu?'Reload current menu (clears plan)':'Open current prep menu'}</button>
    {problem&&<p role="alert">{problem}</p>}
    {menu&&<>
      <strong>{menu.definition.label}</strong>
      <form onSubmit={add} style={{display:'grid',gap:8}}>
        <label>Item and size to prep<select style={control} value={pick} disabled={disabled||busy||lines.length>=12} onChange={e=>setPick(e.currentTarget.value)}>
          <option value="">Choose item and size</option>{options.filter(option=>!lines.some(line=>reference(line)===reference(option))).map(option=><option key={reference(option)} value={reference(option)}>{option.name} · {option.variantName}{option.unsupported?' (modifier recipe unknown)':''}</option>)}
        </select></label>
        <label>Planned portions<input inputMode="numeric" maxLength={3} value={amount} disabled={disabled||busy||lines.length>=12} style={control} onChange={e=>setAmount(e.currentTarget.value)}/></label>
        <button style={button} disabled={disabled||busy||!select||!quantity||quantity>500||lines.length>=12}>Add prep line</button>
      </form>
      {lines.map((line,index)=>{const option=options.find(x=>reference(x)===reference(line));return <div style={row} key={reference(line)}>
        <strong>{line.quantity} × {option?.name} · {option?.variantName}</strong>
        <button type="button" style={button} disabled={busy||disabled} aria-label={'Remove prep line '+(index+1)} onClick={()=>{setLines(current=>current.filter((_,i)=>i!==index));setResult(null);}}>Remove</button>
      </div>;})}
      <button type="button" style={primary} disabled={disabled||busy||!lines.length} onClick={calculate}>{result?'Recheck ingredient balances':'Calculate ingredient needs'}</button>
    </>}
    {busy&&<p role="status">Checking current menu and ingredient records…</p>}
    {result&&<section aria-label="Prep ingredient results" style={{display:'grid',gap:8}}>
      <p>Recorded snapshot: {new Date(result.observedAt).toLocaleString()} — no guarantee of stock on hand now.</p>
      {result.lines.map(line=><p key={reference(line)} style={{margin:0}}>{line.quantity} × {line.name} · {line.variantName}: {labels[line.status]}{line.status==='covered'?' · Recipe revision '+line.recipeRevision:''}</p>)}
      {result.status==='coverage_unknown'?<p role="status">Complete recipe coverage could not be verified. Combined ingredient needs are withheld; review the menu recipes before planning this batch.</p>:<>
        {result.status==='balance_unknown'&&<p role="status">One or more ingredients have no recorded physical count. Count them before treating this batch as ready.</p>}
        {result.ingredients.map(item=><article key={item.ingredientId} style={panel}>
          <strong>{item.name}</strong><span>Need {item.required} {item.unit}</span><span>Recorded balance {item.onHand===null?'unknown':item.onHand+' '+item.unit}</span>
          {item.shortage===null?<span>Shortage unknown · physical count needed</span>:item.shortage>0?<strong>Recorded shortfall {item.shortage} {item.unit}</strong>:<span>No shortfall on recorded balance</span>}
        </article>)}
      </>}
    </section>}
  </section>;
}
