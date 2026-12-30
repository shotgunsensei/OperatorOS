'use client';
import {useRef,useState,type FormEvent} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodRegisterMenu,type FoodStockIngredient,type FoodModifierRecipe,type FoodModifierRecipeInput} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} as const;
const field={display:'block',width:'100%',minHeight:44,boxSizing:'border-box'} as const;
type Template=FoodModifierRecipe&{sourceMenuLabel:string;sourceItemName:string;sourceVariantName:string;sourceOptionNames:string[]};
type Pending={id:string;input:FoodModifierRecipeInput};
export default function FoodTruckModifierRecipe({tenant,station,menu,ingredients,disabled}:{tenant:string;station:string;menu:FoodRegisterMenu;ingredients:FoodStockIngredient[];disabled:boolean}){
  const [pair,setPair]=useState(''),[modifiers,setModifiers]=useState<string[]>([]),[loaded,setLoaded]=useState(false),[recipe,setRecipe]=useState<FoodModifierRecipe|null>(null),
    [draft,setDraft]=useState<Record<string,string>>({}),[confirm,setConfirm]=useState(false),[pending,setPending]=useState<Pending|null>(null),
    [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [templates,setTemplates]=useState<Template[]|null>(null);
  const lock=useRef(false),[itemId,variantId]=pair.split(':'),item=menu.definition.items.find(i=>i.id===itemId);
  const complete=!!item&&modifiers.length>0&&item.modifierGroups.every(group=>{
    const count=group.options.filter(o=>modifiers.includes(o.id)).length;return count>=group.minimum&&count<=group.maximum;
  });
  const blocked=disabled||busy||!!pending;
  const reset=()=>{setLoaded(false);setRecipe(null);setTemplates(null);setDraft({});setConfirm(false);setError('');setNotice('');};
  const desired=ingredients.filter(i=>draft[i.id]!==undefined&&draft[i.id]!=='');
  const valid=desired.length>0&&desired.length<=25&&desired.every(i=>/^\d{1,9}$/.test(draft[i.id])&&Number(draft[i.id])>0);
  const sorted=()=>[...modifiers].sort();
  const current=async()=>{
    if(blocked||!complete||getActiveTenantId()!==tenant||lock.current)return;
    lock.current=true;setBusy(true);reset();
    try{
      const result=await api.modifierRecipe(tenant,station,menu.id,itemId,variantId,sorted());
      if(getActiveTenantId()!==tenant)return;
      const r=result.recipe;
      if(r&&(r.stationId!==station||r.menuId!==menu.id||r.itemId!==itemId||r.variantId!==variantId||JSON.stringify(r.modifierIds)!==JSON.stringify(sorted())))
        throw Error('Exact modified recipe did not match the selected configuration.');
      setRecipe(r);setLoaded(true);
    }catch(e){setError(e instanceof Error?e.message:'Could not load the exact modifier recipe.');}
    finally{lock.current=false;setBusy(false);}
  };
  async function loadTemplates(){
    if(blocked||!loaded||!complete||lock.current||getActiveTenantId()!==tenant)return;
    lock.current=true;setBusy(true);setError('');setTemplates(null);
    try{const result=await api.modifierRecipeCarryForward(tenant,station,menu.id,itemId,variantId,sorted());if(getActiveTenantId()!==tenant)return;
      const exact=JSON.stringify(sorted());
      if(result.stationId!==station||result.menuId!==menu.id||result.itemId!==itemId||result.variantId!==variantId||JSON.stringify(result.modifierIds)!==exact)throw Error('Prior recipe scope did not match.');
      setTemplates(result.candidates.filter(c=>c.stationId===station&&c.menuId!==menu.id&&c.itemId===itemId&&c.variantId===variantId&&JSON.stringify(c.modifierIds)===exact&&c.ingredients.every(i=>ingredients.some(row=>row.id===i.ingredientId&&row.unit===i.unit))));
    }catch(e){setError(e instanceof Error?e.message:'Could not load prior modified recipes.');}finally{lock.current=false;setBusy(false);}
  }
  async function save(command:Pending){
    if(lock.current||disabled||getActiveTenantId()!==tenant)return;
    lock.current=true;setBusy(true);setError('');setNotice('');setPending(command);
    try{
      const r=await api.publishModifierRecipe(tenant,station,menu.id,command.id,command.input);
      if(getActiveTenantId()!==tenant)return;
      if(r.id!==command.id||r.stationId!==station||r.menuId!==menu.id||r.itemId!==command.input.itemId||
        r.variantId!==command.input.variantId||JSON.stringify(r.modifierIds)!==JSON.stringify(command.input.modifierIds)||
        r.baseRecipeId!==command.input.baseRecipeId||JSON.stringify(r.ingredients.map(({ingredientId,quantity})=>({ingredientId,quantity})))!==JSON.stringify(command.input.ingredients))
        throw Error('Exact recipe publication not confirmed; retry the saved reference.');
      setRecipe(r);setPending(null);setTemplates(null);setDraft({});setConfirm(false);setNotice('Exact modified recipe revision '+r.revision+' published. No stock moved.');
    }catch(e){
      const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
      if(code==='REGISTER_RECIPE_CHANGED'||code==='REGISTER_RECIPE_MENU_CHANGED'||code==='REGISTER_STOCK_NOT_FOUND'){
        setPending(null);setLoaded(false);setRecipe(null);setTemplates(null);
      }
      setError(e instanceof Error?e.message:'Publication not confirmed; retry the original reference.');
    }finally{lock.current=false;setBusy(false);}
  }
  function publish(e:FormEvent){
    e.preventDefault();if(blocked||!loaded||!complete||!valid||!confirm)return;
    void save({id:crypto.randomUUID(),input:{itemId,variantId,modifierIds:sorted(),baseRecipeId:recipe?.id??null,completeRecipe:true,
      ingredients:desired.map(i=>({ingredientId:i.id,quantity:Number(draft[i.id])})).sort((a,b)=>a.ingredientId.localeCompare(b.ingredientId))}});
  }
  const items=menu.definition.items.filter(i=>i.modifierGroups.length>0);
  if(!items.length)return null;
  return <section aria-label="Exact modifier recipe" style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
    <h4 style={{margin:0}}>Exact modified recipe</h4>
    <p>Choose one valid configuration and enter the complete ingredients for one sold item, including its selected options. Other configurations remain untracked unless separately published. This is not an add-on to the ordinary recipe.</p>
    <label>Modified menu item and variant<select style={field} value={pair} disabled={blocked} onChange={e=>{setPair(e.target.value);setModifiers([]);reset();}}>
      <option value="">Choose a modified item</option>{items.flatMap(i=>i.variants.map(v=><option key={i.id+':'+v.id} value={i.id+':'+v.id}>{i.name} | {v.name}</option>))}</select></label>
    {item?.modifierGroups.map(group=><fieldset key={group.id} style={{minWidth:0,margin:0}}><legend>{group.name} ({group.minimum}-{group.maximum})</legend>
      {group.options.map(o=><label key={o.id} style={{display:'block'}}><input type="checkbox" disabled={blocked} checked={modifiers.includes(o.id)}
        onChange={e=>{setModifiers(v=>e.target.checked?[...v,o.id]:v.filter(id=>id!==o.id));reset();}}/> {o.name}</label>)}</fieldset>)}
    <button style={button} type="button" disabled={blocked||!complete} onClick={()=>void current()}>Load exact configuration</button>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {pending?<button type="button" style={button} disabled={busy||disabled} onClick={()=>void save(pending)}>Retry original modified recipe</button>:loaded&&<>
      <p>{recipe?'Current revision '+recipe.revision:'No exact configuration published.'}</p>
      {recipe&&<><ul>{recipe.ingredients.map(i=><li key={i.ingredientId}>{ingredients.find(c=>c.id===i.ingredientId)?.name??i.ingredientId}: {i.quantity} {i.unit}</li>)}</ul>
        <button style={button} type="button" disabled={blocked} onClick={()=>{setDraft(Object.fromEntries(recipe.ingredients.map(i=>[i.ingredientId,String(i.quantity)])));setConfirm(false);}}>Copy exact recipe to draft</button></>}
      <button type="button" style={button} disabled={blocked} onClick={()=>void loadTemplates()}>Load prior exact modified recipes</button>
      {templates&&<section aria-label="Prior exact modifier recipe templates" style={{display:'grid',gap:8}}><p>Prior editions are historical evidence only. Review the old option names against today's configuration and verify the complete ingredients before publishing. No recipe is inherited automatically.</p>{templates.length===0?<p>No matching prior complete configuration was found.</p>:templates.map(t=><article key={t.id} style={{...cardStyle,padding:10}}><strong>{t.sourceMenuLabel} | {t.sourceItemName} | {t.sourceVariantName}</strong><p>Prior options: {t.sourceOptionNames.join(', ')} | revision {t.revision}</p><ul>{t.ingredients.map(i=><li key={i.ingredientId}>{ingredients.find(c=>c.id===i.ingredientId)?.name}: {i.quantity} {i.unit} per sold item</li>)}</ul><button type="button" style={button} disabled={blocked} onClick={()=>{setDraft(Object.fromEntries(t.ingredients.map(i=>[i.ingredientId,String(i.quantity)])));setConfirm(false);setNotice('Prior configuration copied to the unsaved draft. No stock moved.');}}>Copy reviewed prior modified recipe to draft</button></article>)}</section>}
      <form aria-label="Publish exact modified recipe" onSubmit={publish} style={{display:'grid',gap:8}}>
        {ingredients.map(i=><label key={i.id}>{i.name} ({i.unit}) per sold item<input style={field} aria-label={'Modified recipe '+i.name} inputMode="numeric" maxLength={9} disabled={blocked}
          value={draft[i.id]??''} onChange={e=>{setDraft(v=>({...v,[i.id]:e.target.value}));setConfirm(false);}}/></label>)}
        <label><input type="checkbox" checked={confirm} disabled={blocked} onChange={e=>setConfirm(e.target.checked)}/> This is the complete recipe for this exact configuration.</label>
        <button type="submit" style={{...buttonStyles.primary,minHeight:46}} disabled={blocked||!valid||!confirm}>Publish exact modified recipe</button>
      </form></>}
  </section>;
}
