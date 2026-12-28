'use client';
import {useState,type CSSProperties} from 'react';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';
import {comboSources,compileFoodCombo,type ComboCourse,type ComboDraft,type ComboInput} from './food-combo-builder';

const box={...cardStyle,padding:12,display:'grid',gap:10,minWidth:0,margin:0} satisfies CSSProperties;
const input={width:'100%',minHeight:44,boxSizing:'border-box',padding:8,color:semantic.text,
  background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const wrap={display:'flex',gap:8,flexWrap:'wrap'} satisfies CSSProperties;
const fresh=()=>crypto.randomUUID();
const newCourse=(name=''):ComboCourse=>({key:fresh(),name,choices:[{itemId:'',variantId:'',upgrade:'0.00'}]});
function start():ComboInput{return {name:'',price:'',courses:[newCourse('Main'),newCourse('Side')]};}

export default function FoodTruckComboBuilder({items,add,disabled}:{
  items:Parameters<typeof comboSources>[0];add:(draft:ComboDraft,pin:boolean)=>void;disabled:boolean;
}){
  const [shown,setShown]=useState(false);
  const [draft,setDraft]=useState<ComboInput|null>(null);
  const [pin,setPin]=useState(true),[reviewedBasis,setReviewedBasis]=useState(''),[fault,setFault]=useState('');
  const source=comboSources(items);
  const sourceBasis=JSON.stringify(source);
  const reviewed=reviewedBasis===sourceBasis;
  function edit(fn:(value:ComboInput)=>ComboInput){
    setDraft(value=>value?fn(value):value);setReviewedBasis('');setFault('');
  }
  if(!shown||!draft)return <button type="button" style={button} disabled={disabled||source.length<1}
    onClick={()=>{setDraft(start());setShown(true);}}>Build a meal combo</button>;
  return <section aria-label="Meal combo builder" style={box}>
    <h4 style={{margin:0}}>Build a meal combo</h4>
    <p style={{margin:0}}>Set a combo price, then choose the menu variants offered in each course. The cashier selects exactly one option per course; upgrades are added to the base price.</p>
    <label>Combo name<input style={input} maxLength={100} value={draft.name} onChange={e=>edit(s=>({...s,name:e.target.value}))}/></label>
    <label>Combo base price (dollars)<input style={input} inputMode="decimal" value={draft.price} onChange={e=>edit(s=>({...s,price:e.target.value}))}/></label>
    <label>Combo kitchen routing<select style={input} value={draft.prepLane??''} onChange={e=>{
      const value=e.currentTarget.value;edit(s=>({...s,prepLane:value==='hot'||value==='cold'?value:undefined}));
    }}><option value="">No prep station</option><option value="hot">Hot prep</option><option value="cold">Cold prep</option></select></label>
    {draft.courses.map((course,index)=><fieldset key={course.key} style={box}>
      <legend>Course {index+1}</legend>
      <label>Course {index+1} name<input style={input} maxLength={100} value={course.name}
        onChange={e=>edit(s=>({...s,courses:s.courses.map(c=>c.key===course.key?{...c,name:e.target.value}:c)}))}/></label>
      {course.choices.map((choice,j)=><div key={j} style={box}>
        <label>Course {index+1} option {j+1}<select style={input}
          value={source.some(s=>s.itemId===choice.itemId&&s.variantId===choice.variantId)?JSON.stringify([choice.itemId,choice.variantId]):''}
          onChange={e=>{
            const selected=source.find(s=>JSON.stringify([s.itemId,s.variantId])===e.currentTarget.value);
            edit(s=>({...s,courses:s.courses.map(c=>c.key!==course.key?c:{...c,choices:c.choices.map((o,k)=>k===j?
              {...o,itemId:selected?.itemId??'',variantId:selected?.variantId??''}:o)})}));
          }}><option value="">Choose a menu variant</option>{source.map(s=><option key={JSON.stringify([s.itemId,s.variantId])}
            value={JSON.stringify([s.itemId,s.variantId])}>{s.label} (standalone ${s.standalonePrice})</option>)}</select></label>
        <label>Course {index+1} option {j+1} upgrade (dollars)<input style={input} inputMode="decimal" value={choice.upgrade}
          onChange={e=>edit(s=>({...s,courses:s.courses.map(c=>c.key!==course.key?c:{...c,choices:c.choices.map((o,k)=>k===j?{...o,upgrade:e.target.value}:o)})}))}/></label>
        {course.choices.length>1&&<button type="button" style={button} onClick={()=>edit(s=>({...s,courses:s.courses.map(c=>c.key!==course.key?c:{...c,choices:c.choices.filter((_,k)=>k!==j)})}))}>Remove option</button>}
      </div>)}
      <div style={wrap}><button type="button" style={button} disabled={course.choices.length>=12}
        onClick={()=>edit(s=>({...s,courses:s.courses.map(c=>c.key!==course.key?c:{...c,choices:[...c.choices,{itemId:'',variantId:'',upgrade:'0.00'}]})}))}>Add course option</button>
        {draft.courses.length>2&&<button type="button" style={button} onClick={()=>edit(s=>({...s,courses:s.courses.filter(c=>c.key!==course.key)}))}>Remove course</button>}</div>
    </fieldset>)}
    <button type="button" style={button} disabled={draft.courses.length>=8} onClick={()=>edit(s=>({...s,courses:[...s.courses,newCourse()]}))}>Add course</button>
    <label><input type="checkbox" checked={pin} onChange={e=>setPin(e.currentTarget.checked)}/> Pin combo as a favorite tile if space is available</label>
    <p style={{margin:0}}>This creates an independent combo item. Source labels and allergy notes are copied; source modifier policies, prices, stock and kitchen routing are not inherited. Review the generated allergy notes and prep lane, configure the combo's own sold-out status and recipe, and keep its choices up to date before sale.</p>
    <label><input type="checkbox" checked={reviewed} onChange={e=>setReviewedBasis(e.currentTarget.checked?sourceBasis:'')}/> I understand this is a separate menu item and will review it before publishing.</label>
    {fault&&<p role="alert">{fault}</p>}
    <div style={wrap}><button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!reviewed||disabled} onClick={()=>{
      if(!reviewed||disabled)return;
      try{add(compileFoodCombo(draft,items,fresh),pin);setShown(false);setDraft(null);setReviewedBasis('');setFault('');}
      catch(error){setFault(error instanceof Error?error.message:'Check the combo choices.');}
    }}>Add combo to menu draft</button>
      <button type="button" style={button} onClick={()=>{setShown(false);setDraft(null);setReviewedBasis('');setFault('');}}>Cancel combo</button></div>
  </section>;
}
