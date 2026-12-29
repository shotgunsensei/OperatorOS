'use client';

import { useEffect,useRef,useState,type CSSProperties,type FormEvent } from 'react';
import { foodRegisterApi as api,getActiveTenantId,type FoodPrepIngredientPlan,type FoodRegisterMenu,type FoodStockIngredient,type FoodStockIngredientInput,
  type FoodStockCountBatchInput,type FoodStockWasteBatchInput,type FoodStockMovementInput,type FoodRecipe,type FoodRecipeLine,type FoodRecipeInput,type FoodStockUnit,type FoodSaleUsageStatus } from '@/lib/auth';
import FoodTruckReorderDeliveryBatch from './FoodTruckReorderDeliveryBatch';
import FoodTruckReorderWorksheet,{type PrepReorderTarget} from './FoodTruckReorderWorksheet';
import FoodTruckStockCountRun,{type FoodCountRunBasis} from './FoodTruckStockCountRun';
import FoodTruckStockCountBatch from './FoodTruckStockCountBatch';
import FoodTruckStockWasteBatch from './FoodTruckStockWasteBatch';
import FoodTruckExceptionRecount from './FoodTruckExceptionRecount';
import FoodTruckPrepIngredientPlan from './FoodTruckPrepIngredientPlan';
import type {FoodPrepAvailabilityHandoff} from './food-prep-availability-handoff';
import FoodTruckModifierRecipe from './FoodTruckModifierRecipe';
import FoodTruckStockThreshold from './FoodTruckStockThreshold';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';

const panel={...cardStyle,minWidth:0,display:'grid',gap:10,padding:'clamp(10px, 3vw, 18px)'} satisfies CSSProperties;
const field={boxSizing:'border-box',width:'100%',minHeight:44,padding:8,borderRadius:6,border:'1px solid '+semantic.border,
  background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const row={display:'flex',flexWrap:'wrap',gap:6} satisfies CSSProperties;
const text=(f:FormData,k:string)=>String(f.get(k)??'').trim();
const quantity=(raw:string)=>{
  if(!/^\d{1,9}$/.test(raw))throw new Error('Enter a whole quantity up to 999,999,999.');
  return Number(raw);
};
const errorMessage=(error:unknown)=>{
  if(error&&typeof error==='object'&&'error' in error&&typeof error.error==='string')return error.error;
  if(error instanceof Error&&error.message!=='Failed to fetch')return error.message;
  return 'Could not confirm this request. Try again.';
};
const rejected=(e:unknown)=>e&&typeof e==='object'&&'code' in e&&typeof e.code==='string'&&!e.code.endsWith('_RETRY');
const names={count:'Physical count',receive:'Received stock',waste:'Waste recorded',sale:'Sale usage'} as const;
const usageLabels:Record<FoodSaleUsageStatus,string>={
  deducted:'Recipe ingredients deducted',
  missing_recipe:'Not deducted: at least one item had no published recipe when the order was accepted.',
  unsupported_modifiers:'Not deducted: the order has modifiers not covered by this recipe system.',
  quantity_limit:'Not deducted: the recipe exceeds supported stock limits.',
  offline_untracked:'Not deducted: offline cash has no pinned recipe plan.',
  no_accepted_snapshot:'Not deducted: no accepted recipe snapshot was available.',
  uncounted_stock:'Not deducted: at least one ingredient had no physical count.',
  insufficient_stock:'Not deducted: recorded stock was insufficient for the full recipe.',
  ingredient_changed:'Not deducted: an ingredient or its unit no longer matched the accepted recipe.',
};
type Attempt=()=>Promise<string>;

export default function FoodTruckStock({tenant,station,onAvailabilityReview}:{tenant:string;station:string;onAvailabilityReview?:(handoff:FoodPrepAvailabilityHandoff)=>void}) {
  const [stock,setStock]=useState<Awaited<ReturnType<typeof api.stockIngredients>>|null>(null);
  const [menu,setMenu]=useState<FoodRegisterMenu|null>(null);
  const [selected,setSelected]=useState('');
  const [history,setHistory]=useState<Awaited<ReturnType<typeof api.stockMovements>>|null>(null);
  const [waste,setWaste]=useState<Awaited<ReturnType<typeof api.stockWasteReview>>|null>(null);
  const [usage,setUsage]=useState<Awaited<ReturnType<typeof api.stockSaleUsage>>|null>(null);
  const [usageView,setUsageView]=useState<'all'|'exceptions'>('all');
  const [spotCountRequest,setSpotCountRequest]=useState(0);
  const [prepCountRequest,setPrepCountRequest]=useState<{requestId:string;ingredients:FoodCountRunBasis[]}>();
  const [prepReorderTarget,setPrepReorderTarget]=useState<PrepReorderTarget>();
  const [countDraft,setCountDraft]=useState(false);
  const [recountReceipt,setRecountReceipt]=useState('');
  const [kind,setKind]=useState<FoodStockMovementInput['kind']>('count');
  const [pair,setPair]=useState('');
  const [published,setPublished]=useState<Awaited<ReturnType<typeof api.recipes>>|null>(null);
  const [carry,setCarry]=useState<Awaited<ReturnType<typeof api.recipeCarryForward>>|null>(null),[carrySelected,setCarrySelected]=useState(''),[carryReviewed,setCarryReviewed]=useState(false);
  const [draft,setDraft]=useState<FoodRecipeLine[]>([]);
  const [siblingId,setSiblingId]=useState(''),[siblingSource,setSiblingSource]=useState<FoodRecipe|null>(null),[siblingChecked,setSiblingChecked]=useState(false);
  const [ratioNumerator,setRatioNumerator]=useState('1'),[ratioDenominator,setRatioDenominator]=useState('1');
  function clearSibling(){setSiblingId('');setSiblingSource(null);setSiblingChecked(false);setRatioNumerator('1');setRatioDenominator('1');}

  const [batchYield,setBatchYield]=useState('1');
  const [wasteMarker,setWasteMarker]=useState<{id:string;input:FoodStockWasteBatchInput}|null>(null);
  const markerKey='food-measured-spoilage:'+tenant+':'+station;
  useEffect(()=>{try{const saved=sessionStorage.getItem(markerKey);setWasteMarker(saved?JSON.parse(saved):null);}catch{setWasteMarker(null);}},[markerKey]);
  const [deliveryBatchBlocked,setDeliveryBatchBlocked]=useState(false);
  const [countMarker,setCountMarker]=useState<{id:string;input:FoodStockCountBatchInput}|null>(null);
  const countMarkerKey='food-physical-count-sheet:'+tenant+':'+station;
  useEffect(()=>{try{const saved=sessionStorage.getItem(countMarkerKey);setCountMarker(saved?JSON.parse(saved):null);}catch{setCountMarker(null);}},[countMarkerKey]);
  const [pending,setPending]=useState<Attempt|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [formEpoch,setFormEpoch]=useState(0);
  const lock=useRef(false);
  const current=stock?.ingredients.find(i=>i.id===selected);
  const [thresholdPending,setThresholdPending]=useState(false);
  const otherDisabled=busy||!!pending||!!recountReceipt||!!wasteMarker||!!countMarker||deliveryBatchBlocked;
  const disabled=otherDisabled||thresholdPending;
  const [itemId,variantId]=pair.split(':');
  const yieldCount=/^\d{1,4}$/.test(batchYield)?Number(batchYield):0;
  const exactBatch=yieldCount>=1&&yieldCount<=1000&&draft.every(line=>line.quantity%yieldCount===0);
  const ingredientIndex=new Map(stock?.ingredients.map(i=>[i.id,i])??[]);

  async function run(work:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try { await work(); }
    catch(e){setError(errorMessage(e));}
    finally{lock.current=false;setBusy(false);}
  }
  function attempt(work:Attempt) {
    void run(async ()=>{
      setPending(()=>work);setNotice('');setWaste(null);
      try{
        const message=await work();
        setPending(null);setNotice(message);setFormEpoch(value=>value+1);
      }catch(e){
        if(rejected(e))setPending(null);
        else setNotice('This change is unconfirmed. Retry the original action before submitting another.');
        throw e;
      }
    });
  }
  const loadStock=(after?:string)=>void run(async()=>{
    const result=await api.stockIngredients(tenant,station,after);
    setStock(prev=>({...result,ingredients:after?[...(prev?.ingredients??[]).filter(i=>!result.ingredients.some(row=>row.id===i.id)),...result.ingredients]:result.ingredients}));
    if(!after)setHistory(null);
  });
  const openSpotCount=()=>void run(async()=>{
    if(countDraft||pending)return;
    const fresh=await api.stockIngredients(tenant,station);
    setStock(fresh);setHistory(null);
    setSpotCountRequest(request=>request+1);
  });
  const openPrepCount=(items:FoodPrepIngredientPlan['ingredients'])=>void run(async()=>{
    if(disabled||countDraft||pending||getActiveTenantId()!==tenant||!navigator.onLine||!items.length||items.length>12||
      new Set(items.map(item=>item.ingredientId)).size!==items.length)return;
    const [reviews,page]=await Promise.all([Promise.all(items.map(item=>api.stockThresholdReview(tenant,station,item.ingredientId))),api.stockIngredients(tenant,station)]);
    if(getActiveTenantId()!==tenant||!navigator.onLine)throw Error('Organization changed during count review.');
    const rows=reviews.map((review,index)=>{
      const item=items[index],row=review.ingredient;
      if(review.stationId!==station||row.id!==item.ingredientId||row.name!==item.name||row.unit!==item.unit||
        !Number.isSafeInteger(row.revision)||row.revision<0)throw Error('Could not verify every selected prep ingredient. Recalculate the plan.');
      const current=page.ingredients.find(i=>i.id===row.id);
      if(current&&(current.revision!==row.revision||current.name!==row.name||current.unit!==row.unit))throw Error('Ingredient changed during review. Recalculate the plan.');
      return row;
    });
    setStock({...page,ingredients:[...rows.filter(row=>!page.ingredients.some(i=>i.id===row.id)),...page.ingredients]});setHistory(null);
    setPrepCountRequest({requestId:crypto.randomUUID(),ingredients:rows.map(row=>({id:row.id,name:row.name,unit:row.unit,revision:row.revision}))});
    setNotice(rows.length===1?'Current ingredient selected for physical recount. No stock changed. Recalculate prep needs after recording the actual measurement.':
      rows.length+' current ingredients selected for physical recount. No stock changed. Recalculate prep needs after recording actual measurements.');
  });
  const openPrepReorder=(item:FoodPrepIngredientPlan['ingredients'][number])=>void run(async()=>{
    if(disabled||countDraft||pending||getActiveTenantId()!==tenant||!navigator.onLine||item.shortage===null||item.shortage<=0)return;
    const [review,page]=await Promise.all([api.stockThresholdReview(tenant,station,item.ingredientId),api.stockIngredients(tenant,station)]);
    const row=review.ingredient;
    const current=page.ingredients.find(i=>i.id===row.id);
    if(getActiveTenantId()!==tenant||review.stationId!==station||row.id!==item.ingredientId||row.name!==item.name||row.unit!==item.unit||
      row.revision!==item.revision||row.onHand!==item.onHand||(current&&(current.revision!==row.revision||current.onHand!==row.onHand||current.lowStockAt!==row.lowStockAt)))
      throw Error('Recorded prep ingredient changed. Recalculate the current plan before using its target.');
    setStock({...page,ingredients:current?page.ingredients:[row,...page.ingredients]});
    setHistory(null);setSelected(row.id);setKind('count');
    setPrepReorderTarget({requestId:crypto.randomUUID(),ingredientId:row.id,name:row.name,unit:row.unit,revision:row.revision,onHand:row.onHand!,required:item.required});
    setNotice('Exact prep requirement is ready for a private reorder review. No purchase or stock change recorded.');
  });
  const loadWaste=()=>void run(async()=>{
    setWaste(null);
    setWaste(await api.stockWasteReview(tenant,station));
  });
  const loadUsage=(after?:string,view=usageView)=>void run(async()=>{
    if(!after){setUsage(null);setUsageView(view);}
    const result=await api.stockSaleUsage(tenant,station,after,view==='exceptions'?'exceptions':undefined);
    if(view==='exceptions'&&result.entries.some(entry=>entry.status==='deducted'))
      throw new Error('The returned page was not a stock exception review. Refresh before using it.');
    setUsage(prev=>({...result,entries:after?[...(prev?.entries??[]),...result.entries]:result.entries}));
  });
  function create(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(disabled)return;
    const form=new FormData(e.currentTarget);
    const low=text(form,'low');
    let command:FoodStockIngredientInput;
    try{command={name:text(form,'name'),unit:text(form,'unit') as FoodStockUnit,lowStockAt:low?quantity(low):null};}
    catch(e){setError(errorMessage(e));return;}
    const id=crypto.randomUUID();
    attempt(async()=>{
      const ingredient=await api.saveStockIngredient(tenant,station,id,command);
      setStock(prev=>prev&&!prev.ingredients.some(i=>i.id===ingredient.id)?{...prev,ingredients:[ingredient,...prev.ingredients]}:prev);
      setSelected(ingredient.id);setHistory(null);setKind('count');
      return 'Ingredient saved. Record its physical count before any deliveries or waste.';
    });
  }
  const patchStock=(id:string,change:Pick<FoodStockIngredient,'revision'|'onHand'>)=>setStock(prev=>prev?{
    ...prev,ingredients:prev.ingredients.map(i=>i.id===id&&i.revision<=change.revision?{...i,revision:change.revision,onHand:change.onHand}:i),
  }:prev);
  const showHistory=(after?:string)=>void run(async()=>{
    if(!current)return;
    const result=await api.stockMovements(tenant,station,current.id,after);
    setHistory(prev=>({...result,movements:after?[...(prev?.movements??[]),...result.movements]:result.movements}));
    if(!after&&result.movements[0])patchStock(current.id,result.movements[0]);
  });
  function movement(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!current||disabled)return;
    const form=new FormData(e.currentTarget);
    let command:FoodStockMovementInput;
    try{command={kind,quantity:quantity(text(form,'quantity')),revision:current.revision,reason:text(form,'reason')};}
    catch(e){setError(errorMessage(e));return;}
    const id=crypto.randomUUID(), ingredient=current.id;
    attempt(async()=>{
      const result=await api.saveStockMovement(tenant,station,ingredient,id,command);
      patchStock(ingredient,result);setHistory(null);
      return names[result.kind]+': '+result.onHand+' '+current.unit+' on hand.';
    });
  }
  function countRunMovement(basis:FoodCountRunBasis,quantity:number,reason:string,accepted:()=>void,stale:()=>void){
    const active=ingredientIndex.get(basis.id);
    if(disabled||lock.current||!active||active.name!==basis.name||active.unit!==basis.unit||active.revision!==basis.revision)return;
    if(!Number.isSafeInteger(quantity)||quantity<0||quantity>999_999_999||!reason||reason.length>200)return;
    const id=crypto.randomUUID();
    const command={kind:'count',quantity,reason,revision:basis.revision} satisfies FoodStockMovementInput;
    attempt(async()=>{
      try{
        const result=await api.saveStockMovement(tenant,station,basis.id,id,command);
        if(result.id!==id||result.kind!=='count'||result.revision!==basis.revision+1||result.onHand!==quantity||
          result.quantity!==quantity||result.reason!==reason)throw new Error('Could not verify the exact count receipt.');
        patchStock(basis.id,result);setHistory(null);accepted();
        return names.count+': '+result.onHand+' '+basis.unit+' on hand.';
      }catch(error){
        if(error&&typeof error==='object'&&'code' in error&&error.code==='REGISTER_STOCK_CHANGED')stale();
        throw error;
      }
    });
  }
  function wasteBatch(input:FoodStockWasteBatchInput,done:()=>void){
    if(disabled||lock.current)return;
    const id=crypto.randomUUID();
    const marker={id,input};
    try{sessionStorage.setItem(markerKey,JSON.stringify(marker));}catch{setError('Cannot preserve the original spoilage reference. No movement submitted.');return;}
    setWasteMarker(marker);
    retryWasteBatch(marker,done);
  }
  function retryWasteBatch(marker:{id:string;input:FoodStockWasteBatchInput},done:()=>void=()=>{}){
    const {id,input}=marker;
    attempt(async()=>{
      let result;
      try{result=await api.recordStockWasteBatch(tenant,station,id,input);}catch(e){
        if(e&&typeof e==='object'&&'code' in e&&['REGISTER_STOCK_CHANGED','REGISTER_STOCK_TOO_LOW','REGISTER_STOCK_INITIAL_COUNT_REQUIRED'].includes(String(e.code))){sessionStorage.removeItem(markerKey);setWasteMarker(null);}
        throw e;
      }
      if(result.commandId!==id||result.stationId!==station||result.movements.length!==input.measurements.length||
        result.movements.some((m,index)=>m.ingredientId!==input.measurements[index].ingredientId||m.quantity!==input.measurements[index].quantity||m.unit!==input.measurements[index].unit||m.revision!==input.measurements[index].revision))throw new Error('Could not verify the original spoilage batch.');
      for(const m of result.movements)patchStock(m.ingredientId,{revision:m.revision+1,onHand:m.onHand});
      sessionStorage.removeItem(markerKey);setWasteMarker(null);setHistory(null);done();
      return result.movements.length+' measured ingredient losses recorded together. Reference: '+id+' / '+input.reason;
    });
  }
  function countBatch(input:FoodStockCountBatchInput,done:()=>void){
    if(disabled||lock.current)return;
    const id=crypto.randomUUID();
    const marker={id,input};
    try{sessionStorage.setItem(countMarkerKey,JSON.stringify(marker));}catch{setError('Cannot preserve the original physical count reference. No movement submitted.');return;}
    setCountMarker(marker);
    retryCountBatch(marker,done);
  }
  function retryCountBatch(marker:{id:string;input:FoodStockCountBatchInput},done:()=>void=()=>{}){
    const {id,input}=marker;
    attempt(async()=>{
      let result;
      try{result=await api.recordStockCountBatch(tenant,station,id,input);}catch(e){
        if(e&&typeof e==='object'&&'code' in e&&['REGISTER_STOCK_CHANGED','REGISTER_STOCK_TOO_LOW','REGISTER_STOCK_INITIAL_COUNT_REQUIRED'].includes(String(e.code))){sessionStorage.removeItem(countMarkerKey);setCountMarker(null);}
        throw e;
      }
      if(result.commandId!==id||result.stationId!==station||result.movements.length!==input.measurements.length||
        result.movements.some((m,index)=>m.ingredientId!==input.measurements[index].ingredientId||m.quantity!==input.measurements[index].quantity||m.unit!==input.measurements[index].unit||m.revision!==input.measurements[index].revision||m.priorOnHand!==input.measurements[index].priorOnHand||m.onHand!==m.quantity||m.delta!==m.quantity-(m.priorOnHand??0)))throw new Error('Could not verify the original physical count batch.');
      for(const m of result.movements)patchStock(m.ingredientId,{revision:m.revision+1,onHand:m.onHand});
      sessionStorage.removeItem(countMarkerKey);setCountMarker(null);setHistory(null);done();
      return result.movements.length+' measured physical counts recorded together. Reference: '+id+' / '+input.reason;
    });
  }
  const refreshMenu=()=>void run(async()=>{
    setPair('');setDraft([]);setBatchYield('1');setPublished(null);setCarry(null);setCarrySelected('');setCarryReviewed(false);clearSibling();
    setMenu(await api.menu(tenant,station));
  });
  const readRecipes=(after?:string)=>void run(async()=>{
    if(!menu||!itemId||!variantId)return;
    const result=await api.recipes(tenant,station,menu.id,itemId,variantId,after);
    setPublished(prev=>({...result,recipes:after?[...(prev?.recipes??[]),...result.recipes]:result.recipes}));
  });
  const loadCarry=()=>void run(async()=>{if(!menu||!itemId||!variantId)return;setCarry(null);setCarrySelected('');setCarryReviewed(false);const result=await api.recipeCarryForward(tenant,station,menu.id,itemId,variantId);if(result.stationId!==station||result.menuId!==menu.id||result.itemId!==itemId||result.variantId!==variantId||!Array.isArray(result.candidates)||result.candidates.length>25||result.candidates.some(r=>r.menuId===menu.id||r.itemId!==itemId||r.variantId!==variantId||!r.id||!Number.isSafeInteger(r.batchYield)||r.batchYield<1||r.batchYield>1000||!r.ingredients?.length||r.ingredients.some(i=>!Number.isSafeInteger(i.quantity)||i.quantity<1||i.quantity*r.batchYield>999999999)))throw Error('Could not verify historical recipe sources.');setCarry(result);});
  const carried=carry?.candidates.find(r=>r.id===carrySelected);
  const sourceAvailable=!!carried&&carried.ingredients.every(i=>{const current=ingredientIndex.get(i.ingredientId);return current?.unit===i.unit&&current.name===i.name;});
  function copyCarry(){if(disabled||!carried||!carryReviewed||!sourceAvailable||draft.length)return;setBatchYield(String(carried.batchYield));setDraft(carried.ingredients.map(i=>({ingredientId:i.ingredientId,quantity:i.quantity*carried.batchYield})));setCarryReviewed(false);setNotice('Verified prior recipe copied into an unsaved draft. Review current portions and explicitly publish the new menu recipe when correct.');}
  const siblingOptions=menu?.definition.items.find(item=>item.id===itemId)?.variants.filter(variant=>variant.id!==variantId)??[];
  const siblingAmounts=siblingSource&&/^\d{1,3}$/.test(ratioNumerator)&&/^\d{1,3}$/.test(ratioDenominator)&&Number(ratioNumerator)>0&&Number(ratioDenominator)>0?
    siblingSource.ingredients.map(i=>({ingredientId:i.ingredientId,name:i.name,unit:i.unit,perItem:i.quantity*Number(ratioNumerator)/Number(ratioDenominator)})):null;
  const siblingValid=!!siblingAmounts&&siblingAmounts.length>0&&siblingAmounts.every(i=>Number.isSafeInteger(i.perItem)&&i.perItem>0&&i.perItem*(siblingSource?.batchYield??1)<=999999999&&
    ingredientIndex.get(i.ingredientId)?.name===i.name&&ingredientIndex.get(i.ingredientId)?.unit===i.unit);
  function readSibling(){if(disabled||!menu||!itemId||!variantId||!siblingOptions.some(v=>v.id===siblingId)||draft.length)return;
    void run(async()=>{
      setSiblingSource(null);setSiblingChecked(false);
      const source=(await api.recipes(tenant,station,menu.id,itemId,siblingId)).recipes[0];
      if(!source){setNotice('No published base recipe exists for that sibling size.');return;}
      if(getActiveTenantId()!==tenant||source.menuId!==menu.id||source.itemId!==itemId||source.variantId!==siblingId||!source.id||
        !Number.isSafeInteger(source.batchYield)||source.batchYield<1||source.batchYield>1000||!source.ingredients.length||source.ingredients.length>25||
        new Set(source.ingredients.map(i=>i.ingredientId)).size!==source.ingredients.length||source.ingredients.some(i=>!Number.isSafeInteger(i.quantity)||i.quantity<=0||i.quantity*source.batchYield>999999999))
        throw Error('Could not verify exact sibling recipe.');
      setSiblingSource(source);
    });
  }
  function copySibling(){if(disabled||!menu||!published||!siblingSource||!siblingAmounts||!siblingValid||!siblingChecked||draft.length)return;
    void run(async()=>{
      const [source,active,target]=await Promise.all([api.recipes(tenant,station,menu.id,itemId,siblingId),api.menu(tenant,station),api.recipes(tenant,station,menu.id,itemId,variantId)]);
      if(getActiveTenantId()!==tenant||active.id!==menu.id||JSON.stringify(source.recipes[0])!==JSON.stringify(siblingSource)||
        (target.recipes[0]?.id??null)!==(published.recipes[0]?.id??null))throw Error('Current menu or recipe changed. Reload sources before copying.');
      setBatchYield(String(siblingSource.batchYield));
      setDraft(siblingAmounts.map(i=>({ingredientId:i.ingredientId,quantity:i.perItem*siblingSource.batchYield})));
      setSiblingChecked(false);setNotice('Reviewed sibling size recipe staged in the unsaved draft. Confirm actual ingredient amounts before publishing this variant. No stock changed.');
    });
  }
  function addDraft(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(disabled)return;
    const form=new FormData(e.currentTarget), ingredientId=text(form,'ingredient');
    try {
      if(!ingredientIndex.has(ingredientId))throw new Error('Choose an ingredient.');
      const amount=quantity(text(form,'quantity'));
      if(amount===0)throw new Error('A recipe amount must be greater than zero.');
      if(draft.length>=25&&!draft.some(line=>line.ingredientId===ingredientId))throw new Error('Recipes support up to 25 ingredients.');
      setError('');setDraft(prev=>[...prev.filter(line=>line.ingredientId!==ingredientId),{ingredientId,quantity:amount}]);
    }catch(e){setError(errorMessage(e));}
  }
  function publish(){
    if(disabled||!menu||!itemId||!variantId||!published||!draft.length||!exactBatch)return;
    const id=crypto.randomUUID(), menuId=menu.id;
    const command:FoodRecipeInput={itemId,variantId,baseRecipeId:published.recipes[0]?.id??null,
      batchYield:yieldCount,ingredients:[...draft]};
    attempt(async()=>{
      const result=await api.publishRecipe(tenant,station,menuId,id,command);
      if(result.id!==id||result.menuId!==menuId||result.itemId!==itemId||result.variantId!==variantId||result.baseRecipeId!==command.baseRecipeId||result.batchYield!==command.batchYield||result.ingredients.length!==command.ingredients.length||!command.ingredients.every(i=>result.ingredients.some(r=>r.ingredientId===i.ingredientId&&r.quantity*yieldCount===i.quantity)))throw Error('Exact new recipe receipt could not be verified. Retry original publication reference.');
      setPublished(prev=>prev?{...prev,recipes:[result,...prev.recipes.filter(existing=>existing.id!==result.id)]}:prev);
      setDraft([]);setBatchYield('1');
      return 'Recipe revision '+result.revision+' published. Stock quantities are unchanged.';
    });
  }
  return <details>
    <summary>Stock and recipes</summary>
    <section style={panel} aria-label="Stock and recipes">
      <p>Track counts, deliveries, and waste in grams, milliliters, or whole units. Fully paid cash orders on a connected register deduct ingredients only when every line has a pinned recipe, an exact configured modifier recipe where applicable, and enough counted stock. Offline cash, refunds, and skipped deductions do not change stock.</p>
      {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
      <FoodTruckReorderDeliveryBatch tenant={tenant} station={station} disabled={busy||!!pending||!!recountReceipt||!!wasteMarker||!!countMarker} onBlocked={setDeliveryBatchBlocked} onRecorded={()=>{setHistory(null);setWaste(null);loadStock();}}/>
      {countMarker&&!pending&&<button type="button" style={button} disabled={busy} onClick={()=>retryCountBatch(countMarker)}>Retry original atomic physical count sheet</button>}
      {wasteMarker&&!pending&&<button type="button" style={button} disabled={busy} onClick={()=>retryWasteBatch(wasteMarker)}>Retry original measured spoilage batch</button>}
      {pending&&<button type="button" style={button} disabled={busy} onClick={()=>attempt(pending)}>Retry original stock action</button>}
      <div style={row}>
        <button type="button" style={button} disabled={disabled} onClick={()=>loadStock()}>{stock?'Refresh ingredients':'Load ingredients'}</button>
        {stock?.nextCursor&&<button type="button" style={button} disabled={disabled} onClick={()=>loadStock(stock.nextCursor??undefined)}>More ingredients</button>}
      </div>
      <section style={panel} aria-label="Prep waste review">
        <h3>Prep waste review</h3>
        <p>Recorded waste from the last 7 days at this station. Counts, deliveries, and recipe use are excluded. This does not change stock or send alerts.</p>
        <button type="button" style={button} disabled={disabled} onClick={loadWaste}>{waste?'Refresh waste review':'Review recent waste'}</button>
        {waste&&<>
          <p>As of <time dateTime={waste.through}>{new Date(waste.through).toLocaleString()}</time></p>
          {!waste.ingredients.length&&<p>No recorded waste in this period.</p>}
          {waste.ingredients.length>0&&<p>Showing {waste.ingredients.length} of {waste.ingredientCount} affected ingredients. Low-stock ingredients appear first.</p>}
          <ul>{waste.ingredients.map(item=><li key={item.ingredientId} style={{overflowWrap:'anywhere'}}>
            <strong>{item.name}</strong>
            <p>{item.wastedQuantity} {item.unit} wasted · {item.entries} {item.entries==='1'?'entry':'entries'}</p>
            <p>{item.onHand===null?'No current count':item.onHand+' '+item.unit+' on hand as of this review'}
              {item.lowStock&&<strong> · At or below {item.lowStockAt} {item.unit} low-stock threshold</strong>}</p>
          </li>)}</ul>
        </>}
      </section>
      <section style={panel} aria-label="Cash sale ingredient usage">
        <h3>Cash sale ingredient usage</h3>
        <div role="group" aria-label="Cash usage view" style={row}>
          <button type="button" style={button} disabled={disabled} aria-pressed={usageView==='all'} onClick={()=>loadUsage(undefined,'all')}>{usageView==='exceptions'?'Show all paid receipts':usage?'Refresh cash usage':'View cash sale usage'}</button>
          <button type="button" style={button} disabled={disabled} aria-pressed={usageView==='exceptions'} onClick={()=>loadUsage(undefined,'exceptions')}>Ingredient exceptions</button>
        </div>
        {usageView==='exceptions'&&<p>These receipts were already paid. Ingredients were not deducted. Use the reason to review stock or recipes; do not charge the customer again.</p>}
        {usage?.entries.length===0&&<p>{usageView==='exceptions'?'No recorded ingredient exceptions in this station.':'No tracked paid cash receipts in this station.'}</p>}
        {usage&&<ul>{usage.entries.map(entry=><li key={entry.receiptId} style={{overflowWrap:'anywhere'}}>
          <strong>{usageLabels[entry.status]??'Ingredient usage could not be confirmed.'}</strong>
          {usageView==='exceptions'&&entry.status==='unsupported_modifiers'&&<button type="button" style={button}
            disabled={disabled||countDraft} onClick={openSpotCount}>Review a physical spot count</button>}
          {usageView==='exceptions'&&['uncounted_stock','insufficient_stock'].includes(entry.status)&&<button type="button" style={button}
            disabled={disabled||countDraft} onClick={()=>setRecountReceipt(entry.receiptId)}>Review exact ingredient recount</button>}
          <p>Receipt {entry.receiptId} · <time dateTime={entry.recordedAt}>{new Date(entry.recordedAt).toLocaleString()}</time></p>
        </li>)}</ul>}
        {usage?.nextCursor&&<button type="button" style={button} disabled={disabled}
          onClick={()=>loadUsage(usage.nextCursor??undefined)}>{usageView==='exceptions'?'Older exceptions':'Older cash usage'}</button>}
        {recountReceipt&&<FoodTruckExceptionRecount key={tenant+':'+station+':'+recountReceipt} tenant={tenant} station={station}
          receipt={recountReceipt} onClose={()=>setRecountReceipt('')} onRecorded={()=>{
            // Do not paste historical count results over possibly newer stock.
            // Clear cached balances and read the current station again.
            setStock(null);setHistory(null);setWaste(null);loadStock();
          }}/>}
      </section>
      <FoodTruckPrepIngredientPlan tenant={tenant} station={station} disabled={disabled} onAvailabilityReview={onAvailabilityReview} onCountReview={countDraft?undefined:openPrepCount} onReorderReview={countDraft?undefined:openPrepReorder}/>
      {stock&&<>
        <form key={formEpoch} aria-label="New ingredient" style={panel} onSubmit={create}>
          <label>Ingredient name<input style={field} name="name" required maxLength={80} disabled={disabled}/></label>
          <label>Stock unit<select style={field} name="unit" disabled={disabled}><option value="g">Grams</option><option value="mL">Milliliters</option><option value="each">Each</option></select></label>
          <label>Low-stock threshold (optional)<input style={field} inputMode="numeric" name="low" maxLength={9} disabled={disabled}/></label>
          <button style={button} disabled={disabled}>Add ingredient</button>
        </form>
        <FoodTruckStockCountRun key={tenant+':'+station} ingredients={stock.ingredients} disabled={disabled}
          refresh={()=>loadStock()} record={countRunMovement} spotCountRequest={spotCountRequest} prepCountRequest={prepCountRequest} reportDraft={setCountDraft}/>
        <FoodTruckStockCountBatch ingredients={stock.ingredients} disabled={disabled} record={countBatch}/>
        <FoodTruckStockWasteBatch ingredients={stock.ingredients} disabled={disabled} record={wasteBatch}/>
        <label>Ingredient<select style={field} value={selected} disabled={disabled} onChange={event=>{
          setSelected(event.currentTarget.value);setKind('count');setHistory(null);setPrepReorderTarget(undefined);
        }}><option value="">Choose an ingredient</option>{stock.ingredients.map(i=><option key={i.id} value={i.id}>{i.name} · {i.unit}</option>)}</select></label>
        {current&&<section style={panel} aria-label="Ingredient stock">
          <h3>{current.name}</h3>
          <p>{current.onHand===null?'Not counted yet':current.onHand+' '+current.unit+' on hand'}
            {current.onHand!==null&&current.lowStockAt!==null&&current.onHand<=current.lowStockAt?' · Low stock':''}</p>
          <FoodTruckStockThreshold key={current.id} tenant={tenant} station={station} ingredient={current.id} disabled={otherDisabled} onPending={setThresholdPending}
            onUpdated={change=>{setStock(prev=>prev?{...prev,ingredients:prev.ingredients.map(i=>i.id===change.id?change:i)}:prev);setWaste(null);}}/>
          <form key={current.id+formEpoch} aria-label="Record stock movement" style={panel} onSubmit={movement}>
            <label>Stock action<select style={field} value={kind} disabled={disabled}
              onChange={event=>setKind(event.currentTarget.value as FoodStockMovementInput['kind'])}>
              <option value="count">Physical count</option><option value="receive" disabled={current.onHand===null}>Receive</option>
              <option value="waste" disabled={current.onHand===null}>Record waste</option>
            </select></label>
            <label>{kind==='count'?'Counted quantity':'Quantity'} ({current.unit})<input style={field} name="quantity" maxLength={9} inputMode="numeric" required disabled={disabled}/></label>
            <label>Stock reason<input style={field} name="reason" maxLength={200} required disabled={disabled} placeholder="No personal details"/></label>
            <button style={button} disabled={disabled}>Save stock movement</button>
          </form>
          <FoodTruckReorderWorksheet key={tenant+':'+station+':'+current.id+':'+current.revision+':'+current.lowStockAt}
            tenant={tenant} station={station} ingredient={current.id} prepTarget={prepReorderTarget?.ingredientId===current.id?prepReorderTarget:undefined}/>
          <button type="button" style={button} disabled={disabled} onClick={()=>showHistory()}>View stock movement history</button>
          {history?.movements.length===0&&<p>No stock movements recorded.</p>}
          {history&&<ul>{history.movements.map(m=><li key={m.id}>
            {names[m.kind]} · {m.delta>0?'+':''}{m.delta} {current.unit} · {m.onHand} on hand · {m.reason}
          </li>)}</ul>}
          {history?.nextCursor&&<button style={button} type="button" disabled={disabled} onClick={()=>showHistory(history.nextCursor??undefined)}>More movements</button>}
        </section>}
        {menu&&<FoodTruckModifierRecipe key={menu.id} tenant={tenant} station={station} menu={menu} ingredients={stock.ingredients} disabled={disabled}/>}
        <section style={panel} aria-label="Menu recipes">
          <h3>Menu recipes</h3>
          <p>Publish quantities for one menu-item variant. Modifiers are not included. Draft edits here are not saved until you publish.</p>
          <button type="button" style={button} disabled={disabled} onClick={refreshMenu}>{menu?'Reload published menu':'Open published menu'}</button>
          {menu&&<label>Menu item and variant<select style={field} value={pair} disabled={disabled}
            onChange={e=>{setPair(e.currentTarget.value);setDraft([]);setBatchYield('1');setPublished(null);setCarry(null);setCarrySelected('');setCarryReviewed(false);clearSibling();}}>
            <option value="">Choose a menu item and variant</option>{menu.definition.items.flatMap(item=>item.variants.map(variant=>
              <option key={item.id+':'+variant.id} value={item.id+':'+variant.id}>{item.name} · {variant.name}</option>))}
          </select></label>}
          {pair&&<button type="button" style={button} disabled={disabled} onClick={()=>readRecipes()}>Load recipe history</button>}
          {published&&<>
            {published.recipes.length===0&&<p>No published recipe for this variant.</p>}
            {published.recipes.map(r=><article key={r.id}>
              <strong>Published revision {r.revision}</strong>
              <p>Batch yield: {r.batchYield??1} menu {(r.batchYield??1)===1?'item':'items'}</p>
              <ul>{r.ingredients.map(i=><li key={i.ingredientId}>
                <span>{i.name}: {i.quantity} {i.unit}</span> per menu item
                {(r.batchYield??1)>1&&<> · {i.quantity*r.batchYield} {i.unit} per batch</>}
              </li>)}</ul>
            </article>)}
            {published.nextCursor&&<button style={button} type="button" disabled={disabled} onClick={()=>readRecipes(published.nextCursor??undefined)}>Older recipes</button>}
            {published.recipes[0]&&<button type="button" style={button} disabled={disabled}
              onClick={()=>{
                const original=published.recipes[0],count=original.batchYield??1;
                setBatchYield(String(count));setDraft(original.ingredients.map(i=>({ingredientId:i.ingredientId,quantity:i.quantity*count})));
              }}>
              Copy latest to draft
            </button>}
            <section aria-label="Carry forward reviewed prior menu recipe" style={panel}><h4>Reuse a verified earlier menu recipe</h4><p>New menu editions need their own recipe. Find the latest exact recipe revisions from older editions with the same item and variant identity and current unchanged ingredient names/units. Nothing is inherited or published automatically.</p><button type="button" style={button} disabled={disabled} onClick={loadCarry}>Load prior menu recipe templates</button>{carry&&<>{!carry.candidates.length?<p>No verified prior recipe for this exact item and variant.</p>:<><label>Prior menu recipe template<select style={field} value={carrySelected} disabled={disabled||!!draft.length} onChange={e=>{setCarrySelected(e.target.value);setCarryReviewed(false);}}><option value="">Choose actual prior recipe</option>{carry.candidates.map(r=><option key={r.id} value={r.id}>{r.sourceMenuLabel} / {r.sourceItemName} / {r.sourceVariantName} - revision {r.revision}</option>)}</select></label>{carried&&<article style={panel}><p>Source menu {carried.sourceMenuLabel}, batch yield {carried.batchYield}, published {new Date(carried.publishedAt).toLocaleDateString()}.</p>{carried.ingredients.map(r=><p key={r.ingredientId}>{r.name}: {r.quantity} {r.unit} per item / {r.quantity*carried.batchYield} per batch</p>)}{!sourceAvailable&&<p>Load current ingredient records before copying; an ingredient name or unit is unavailable or changed.</p>}<label><input type="checkbox" checked={carryReviewed} disabled={disabled||!sourceAvailable||!!draft.length} onChange={e=>setCarryReviewed(e.target.checked)}/> I verified the source portions, units and current item configuration are appropriate for this new menu edition.</label><button type="button" style={button} disabled={disabled||!carryReviewed||!sourceAvailable||!!draft.length} onClick={copyCarry}>Copy reviewed prior recipe to unsaved draft</button>{draft.length>0&&<p>Remove or publish the existing draft before copying another.</p>}</article>}</>}</>}</section>
            {siblingOptions.length>0&&<section aria-label="Review sibling size recipe" style={panel}>
              <h4>Start this size from another published size</h4><p>Review the same item’s current published base recipe. An explicit ratio may be used only when every per-item quantity is a whole native unit. Do not assume ingredients or modifiers scale equally; edit individual amounts where necessary. Nothing is copied or published automatically.</p>
              <label>Sibling size<select style={field} value={siblingId} disabled={disabled||!!draft.length} onChange={e=>{setSiblingId(e.target.value);setSiblingSource(null);setSiblingChecked(false);}}>
                <option value="">Choose a published sibling size</option>{siblingOptions.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
              <button type="button" style={button} disabled={disabled||!!draft.length||!siblingId} onClick={readSibling}>Review exact sibling recipe</button>
              {siblingSource&&<><p>Source revision {siblingSource.revision}; {siblingSource.batchYield} items per batch.</p>
                <label>Scale numerator<input style={field} inputMode="numeric" maxLength={3} value={ratioNumerator} disabled={disabled||!!draft.length} onChange={e=>{setRatioNumerator(e.target.value);setSiblingChecked(false);}}/></label>
                <label>Scale denominator<input style={field} inputMode="numeric" maxLength={3} value={ratioDenominator} disabled={disabled||!!draft.length} onChange={e=>{setRatioDenominator(e.target.value);setSiblingChecked(false);}}/></label>
                {siblingAmounts?.map((row,index)=><p key={row.ingredientId}>{row.name}: {siblingSource.ingredients[index].quantity} → {Number.isSafeInteger(row.perItem)?row.perItem:'not a whole unit'} {row.unit} per item</p>)}
                {!siblingValid&&<p>Every scaled amount must be a supported whole unit and match a currently loaded ingredient. Review or enter the recipe manually.</p>}
                <label><input type="checkbox" checked={siblingChecked} disabled={disabled||!!draft.length||!siblingValid} onChange={e=>setSiblingChecked(e.target.checked)}/> I reviewed actual ingredient quantities for this size and will correct any differences before publication.</label>
                <button type="button" style={button} disabled={disabled||!!draft.length||!siblingValid||!siblingChecked} onClick={copySibling}>Copy reviewed sibling recipe to draft</button>
              </>}
            </section>}
            <p>Enter the whole amount of each ingredient in a batch. Every amount must divide evenly by the number of menu items it yields.</p>
            <label>Menu items per batch<input style={field} inputMode="numeric" maxLength={4} value={batchYield}
              disabled={disabled} onChange={e=>setBatchYield(e.currentTarget.value)}/></label>
            <form aria-label="Recipe draft ingredients" style={panel} onSubmit={addDraft}>
              <label>Recipe ingredient<select name="ingredient" style={field} required disabled={disabled}>
                <option value="">Choose an ingredient</option>{stock.ingredients.map(i=><option key={i.id} value={i.id}>{i.name} · {i.unit}</option>)}
              </select></label>
              <label>Batch quantity in the ingredient unit<input style={field} name="quantity" inputMode="numeric" maxLength={9} required disabled={disabled}/></label>
              <button style={button} disabled={disabled}>Add or update draft ingredient</button>
            </form>
            {draft.length>0&&<ul>{draft.map(line=><li key={line.ingredientId}>
              {ingredientIndex.get(line.ingredientId)?.name??'Saved ingredient'}: {line.quantity} {ingredientIndex.get(line.ingredientId)?.unit??''} per batch
              {exactBatch&&<> · {line.quantity/yieldCount} {ingredientIndex.get(line.ingredientId)?.unit??''} per menu item</>}{' '}
              <button type="button" style={button} disabled={disabled} onClick={()=>setDraft(prev=>prev.filter(i=>i.ingredientId!==line.ingredientId))}>Remove ingredient</button>
            </li>)}</ul>}
            {draft.length>0&&!exactBatch&&<p role="status">Publish is blocked until every batch quantity divides evenly by a yield of 1 to 1,000 menu items.</p>}
            <button type="button" style={button} disabled={disabled||draft.length===0||!exactBatch} onClick={publish}>Publish recipe revision</button>
          </>}
        </section>
      </>}
    </section>
  </details>;
}
