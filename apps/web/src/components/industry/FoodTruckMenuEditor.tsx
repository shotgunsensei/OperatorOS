'use client';

import { useEffect,useRef,useState,type CSSProperties,type FormEvent } from 'react';
import { foodRegisterApi as api,type FoodRegisterItem,type FoodRegisterMenuDefinition,type FoodRegisterPrepLane,type FoodModifierReview,type FoodQuickPickBadge } from '@/lib/auth';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';
import {registerMenuDefinition} from '@operatoros/sdk/food-register-pricing';
import {foodQuickPickIcons} from './FoodTruckQuickPick';
import {copyFoodMenuItem} from './food-menu-copy';
import FoodTruckComboBuilder from './FoodTruckComboBuilder';
import FoodTruckQuickPickLayout from './FoodTruckQuickPickLayout';
import FoodTruckMenuBatch,{applyFoodMenuBatch} from './FoodTruckMenuBatch';
import FoodTruckModifierWithdrawalDraft,{planModifierWithdrawal} from './FoodTruckModifierWithdrawalDraft';
import FoodTruckStationMenuImport,{destinationMenuImportBasis} from './FoodTruckStationMenuImport';
import {applyFoodQuickPick,applyFoodQuickPickBatch} from './food-quick-pick-layout';

const panel={...cardStyle,padding:'clamp(10px, 3vw, 16px)',display:'grid',gap:10,minWidth:0} satisfies CSSProperties;
const input={width:'100%',minHeight:44,boxSizing:'border-box',padding:8,color:semantic.text,
  background:semantic.bg,border:'1px solid '+semantic.border,borderRadius:6} satisfies CSSProperties;
const btn={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
const actions={display:'flex',flexWrap:'wrap',gap:8} satisfies CSSProperties;
const id=()=>crypto.randomUUID();
const asCurrency=(value:number)=>Number.isInteger(value)?(value/100).toFixed(2):'';
function asCents(text:string) {
  const m=/^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(text.trim());
  return m?Number(m[1])*100+Number((m[2]??'').padEnd(2,'0')):NaN;
}
type Variant={id:string;name:string;price:string};
type Option={id:string;name:string;price:string};
type Group={id:string;name:string;minimum:number;maximum:number;options:Option[]};
type Item={id:string;name:string;allergyNotes:string;prepLane?:FoodRegisterPrepLane;badge?:FoodQuickPickBadge;variants:Variant[];groups:Group[]};
const newVariant=():Variant=>({id:id(),name:'Regular',price:''});
const newOption=():Option=>({id:id(),name:'',price:'0.00'});
const newItem=():Item=>({id:id(),name:'',allergyNotes:'',variants:[newVariant()],groups:[]});
const newGroup=():Group=>({id:id(),name:'',minimum:0,maximum:1,options:[newOption()]});
function draft(item:FoodRegisterItem):Item {
  return {...item,badge:item.quickPickBadge,variants:item.variants.map(v=>({id:v.id,name:v.name,price:asCurrency(v.priceCents)})),
    groups:item.modifierGroups.map(g=>({...g,options:g.options.map(o=>({id:o.id,name:o.name,price:asCurrency(o.cents)}))}))};
}
function message(error:unknown) {
  return error&&typeof error==='object'&&'error' in error&&typeof error.error==='string'?error.error:
    'Could not confirm the menu revision. Retry without changing the draft.';
}
const code=(e:unknown)=>e&&typeof e==='object'&&'code'in e?e.code:null;
function isoTime(value:unknown){
  if(typeof value!=='string')return false;
  const ms=Date.parse(value);
  return Number.isFinite(ms)&&new Date(ms).toISOString()===value;
}
function confirmsMenu(result:Awaited<ReturnType<typeof api.publishMenu>>,draftId:string,station:string,definition:FoodRegisterMenuDefinition){
  if(!result||typeof result!=='object'||result.id!==draftId||!('stationId' in result)||result.stationId!==station||
    !isoTime(result.effectiveAt)||!('publishedAt' in result)||!isoTime(result.publishedAt)||
    (definition.effectiveAt!==null&&result.effectiveAt!==definition.effectiveAt))return false;
  // The shared parser normalizes key order from JSONB but preserves item, variant and modifier order.
  const expected=registerMenuDefinition.safeParse(definition),actual=registerMenuDefinition.safeParse(result.definition);
  return expected.success&&actual.success&&JSON.stringify(expected.data)===JSON.stringify(actual.data);
}
function reorder(list:string[],target:string,delta:number) {
  const at=list.indexOf(target), to=at+delta;
  if(at<0||to<0||to>=list.length)return list;
  const out=[...list];[out[at],out[to]]=[out[to],out[at]];
  return out;
}

export default function FoodTruckMenuEditor({tenant,station,updated,quickPickWrites=false}:{
  tenant:string;station:string;updated:()=>void;quickPickWrites?:boolean;
}) {
  const [shown,setShown]=useState(false);
  const [nonce,setNonce]=useState(0);
  const [loading,setLoading]=useState(false);
  const [basis,setBasis]=useState<string|null|undefined>(undefined);
  const [name,setName]=useState('');
  const [rate,setRate]=useState('0.00');
  const [when,setWhen]=useState('');
  const [items,setItems]=useState<Item[]>([]);
  const [favorites,setFavorites]=useState<string[]>([]);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  type DraftCommand={id:string;base:string|null;definition:FoodRegisterMenuDefinition;review:FoodModifierReview};
  const [pending,setPending]=useState<DraftCommand|null>(null);
  const [inspected,setInspected]=useState<DraftCommand|null>(null);
  const locked=useRef(false);
  const importState=useRef({items,loading,busy,pending,inspected});
  importState.current={items,loading,busy,pending,inspected};
  const focusCopy=useRef<string|null>(null);
  const itemNodes=useRef(new Map<string,HTMLDetailsElement>());
  useEffect(()=>{
    if(!focusCopy.current)return;
    const node=itemNodes.current.get(focusCopy.current);
    if(node){node.open=true;node.querySelector<HTMLInputElement>('input')?.focus();focusCopy.current=null;}
  },[items]);
  const removeMarkersRequired=!quickPickWrites&&items.some(item=>item.badge);
  useEffect(()=>{
    if(!shown)return;
    const controller=new AbortController();
    api.menu(tenant,station,controller.signal).then(menu=>{
      if(controller.signal.aborted)return;
      setBasis(menu.id);setName(menu.definition.label);setRate(asCurrency(menu.definition.taxBasisPoints));
      setItems(menu.definition.items.map(draft));setFavorites(menu.definition.favoriteItemIds);setWhen('');
    }).catch(error=>{
      if(controller.signal.aborted)return;
      if(code(error)==='REGISTER_MENU_NOT_FOUND'){
        setBasis(null);setName('');setRate('0.00');setItems([newItem()]);setFavorites([]);setWhen('');
      }else {setBasis(undefined);setError(message(error));}
    }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[shown,tenant,station,nonce]);
  const change=(itemId:string,fn:(value:Item)=>Item)=>setItems(values=>values.map(x=>x.id===itemId?fn(x):x));

  function copyItem(item:Item){
    if(locked.current||loading||busy||pending||inspected||items.length>=60)return;
    const copy=copyFoodMenuItem(item,id);
    focusCopy.current=copy.id;
    setItems(values=>values.length<60?[...values,copy]:values);
    setStatus('Item copied to an independent draft. Review its name and prices; choose a new quick-pick marker and stock or recipe associations separately.');
    setError('');
  }
  function prepare():FoodRegisterMenuDefinition {
    const taxBasisPoints=asCents(rate);
    if(!name.trim()||!Number.isFinite(taxBasisPoints)||taxBasisPoints>10000||!items.length)
      throw new Error('Enter a menu name, tax rate from 0 to 100, and at least one item.');
    const scheduled=when?new Date(when):null;
    if(scheduled&&(!Number.isFinite(scheduled.valueOf())||scheduled.valueOf()<=Date.now()))
      throw new Error('Choose a future local start time or publish now.');
    const markers=items.flatMap(i=>i.badge&&i.badge.kind!=='icon'?[i.badge.kind+':'+i.badge.value]:[]);
    if(new Set(markers).size!==markers.length)throw new Error('Give each numbered or lettered quick-pick tile a unique marker.');
    return {label:name.trim(),taxBasisPoints,effectiveAt:scheduled?.toISOString()??null,favoriteItemIds:favorites,
      items:items.map(item=>{
        if(!item.name.trim())throw new Error('Name every menu item.');
        return {id:item.id,name:item.name.trim(),allergyNotes:item.allergyNotes.trim(),
          ...(item.prepLane?{prepLane:item.prepLane}:{}),
          ...(item.badge?{quickPickBadge:item.badge}:{}),
          variants:item.variants.map(v=>{
            const priceCents=asCents(v.price);
            if(!v.name.trim()||!priceCents)throw new Error('Give every variant a name and positive price.');
            return {id:v.id,name:v.name.trim(),priceCents};
          }),
          modifierGroups:item.groups.map(g=>{
            if(!g.name.trim()||!Number.isInteger(g.minimum)||!Number.isInteger(g.maximum)||
              g.minimum<0||g.maximum<1||g.maximum>8||g.minimum>g.maximum||g.maximum>g.options.length)
              throw new Error('Check modifier names and minimum/maximum choices.');
            return {id:g.id,name:g.name.trim(),minimum:g.minimum,maximum:g.maximum,options:g.options.map(o=>{
              const amount=asCents(o.price);
              if(!o.name.trim()||!Number.isFinite(amount))throw new Error('Name each modifier and enter its add-on price (0 allowed).');
              return {id:o.id,name:o.name.trim(),cents:amount};
            })};
          })};
      })};
  }

  async function publish(inspectedCommand?:DraftCommand) {
    if(locked.current||basis===undefined||removeMarkersRequired||(!inspectedCommand&&inspected))return;
    locked.current=true;setBusy(true);setError('');setStatus('');
    try{
      let command=pending??inspectedCommand;
      if(!command){
        let definition:FoodRegisterMenuDefinition;
        try{definition=prepare();}
        catch(error){setError(error instanceof Error?error.message:'Check the menu fields.');return;}
        const draftId=id(),review=await api.reviewMenuModifiers(tenant,station,draftId,basis,definition);
        if(review.draftId!==draftId||review.base!==basis||! /^[a-f0-9]{64}$/.test(review.digest)){
          setError('The exact modifier comparison could not be verified.');return;
        }
        command={id:draftId,base:basis,definition,review};
        if(review.changeCount>0||!review.canPublishReviewed){setInspected(command);return;}
      }
      if(!command.review.canPublishReviewed)return;
      setInspected(null);setPending(command);
      const result=await api.publishMenu(tenant,station,command.id,command.base,command.definition,command.review.digest);
      if(!confirmsMenu(result,command.id,station,command.definition)){
        setError('The exact menu revision could not be confirmed. Retry publishing to check the same draft.');
        return;
      }
      setPending(null);
      if(command.definition.effectiveAt) setStatus('Scheduled for '+new Date(result.effectiveAt).toLocaleString()+'. The active menu is unchanged.');
      else {setBasis(result.id);setStatus('Active menu published. Existing tickets keep their original price.');updated();}
    }catch(error){
      if(['REGISTER_MENU_BASE_CHANGED','REGISTER_INVALID_MENU','REGISTER_MENU_TIME_TAKEN','REGISTER_MENU_TIME_IN_PAST','REGISTER_MENU_REVIEW_CHANGED','REGISTER_MENU_QUICK_PICK_READ_ONLY'].includes(String(code(error))))
        setPending(null);
      setError(message(error));
    }finally{locked.current=false;setBusy(false);}
  }

  if(!shown)return <div><button type="button" style={btn} onClick={()=>{setLoading(true);setShown(true);}}>Edit station menu</button></div>;
  return <form aria-label="Station menu editor" style={panel} onSubmit={(e:FormEvent<HTMLFormElement>)=>{e.preventDefault();void publish();}}>
    <h3 style={{margin:0}}>Station menu</h3>
    {status&&<p role="status">{status}</p>}{error&&<p role="alert">{error}</p>}
    {loading&&<p role="status">Loading the active menu…</p>}
    {removeMarkersRequired&&<div style={panel}>
      <p role="status">Marker publishing is off. To publish other menu edits, remove the markers from this draft. The active menu and historical tickets are unchanged until you publish.</p>
      <button type="button" style={btn} disabled={loading||busy||!!pending||!!inspected} onClick={()=>{
        if(locked.current||pending||inspected)return;
        setItems(current=>current.map(item=>({...item,badge:undefined})));
        setError('');setStatus('Markers removed from this draft only. Review and publish when ready.');
      }}>Remove quick-pick markers from draft</button>
    </div>}
    <div><button type="button" style={btn} disabled={loading||busy||!!pending||!!inspected} onClick={()=>{
      setError('');setStatus('');setLoading(true);setBasis(undefined);setNonce(value=>value+1);
    }}>Reload active menu and discard draft</button></div>
    {basis!==undefined&&<fieldset style={{...panel,margin:0}} disabled={busy||!!pending||!!inspected}>
      <legend>New menu revision</legend>
      <label>Menu name<input style={input} maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>
      <label>Sales tax percent<input style={input} inputMode="decimal" value={rate} onChange={e=>setRate(e.target.value)}/></label>
      <label>Start time (optional, this device’s local time)<input style={input} type="datetime-local" value={when} onChange={e=>setWhen(e.target.value)}/></label>
      <h4 style={{margin:0}}>Favorite tiles, in register order</h4>
      {!favorites.length&&<p>No items pinned yet.</p>}
      {favorites.map((favorite,i)=>{const label=items.find(item=>item.id===favorite)?.name||'Unnamed item';
        return <div style={actions} key={favorite}><span>{i+1}. {label}</span>
          <button type="button" style={btn} disabled={i===0} onClick={()=>setFavorites(v=>reorder(v,favorite,-1))} aria-label={'Move '+label+' earlier'}>Earlier</button>
          <button type="button" style={btn} disabled={i===favorites.length-1} onClick={()=>setFavorites(v=>reorder(v,favorite,1))} aria-label={'Move '+label+' later'}>Later</button>
        </div>;})}
      {quickPickWrites&&<FoodTruckQuickPickLayout items={items} apply={(item,expected,badge,owner)=>{
        if(locked.current||loading||busy||pending||inspected)return;
        setItems(current=>applyFoodQuickPick(current,item,expected,badge,owner));
        setError('');
      }} applyBatch={batch=>{
        if(locked.current||loading||busy||pending||inspected)return;
        setItems(current=>applyFoodQuickPickBatch(current,batch));
        setError('');
      }}/>}
      <FoodTruckStationMenuImport key={'station-menu-import:'+nonce} tenant={tenant} station={station} items={items} disabled={loading||busy||!!pending||!!inspected} apply={(source,basis)=>{
        const current=importState.current;
        if(locked.current||current.loading||current.busy||current.pending||current.inspected||destinationMenuImportBasis(current.items)!==basis||!source.length||current.items.length+source.length>60)return false;
        const normalize=(v:string)=>v.trim().normalize('NFKC').toLocaleLowerCase();
        const seen=new Set(current.items.map(i=>normalize(i.name)));
        if(source.some(i=>{const value=normalize(i.name);if(!value||seen.has(value))return true;seen.add(value);return false;}))return false;
        const used=new Set(current.items.flatMap(i=>[i.id,...i.variants.map(v=>v.id),...i.groups.flatMap(g=>[g.id,...g.options.map(o=>o.id)])]));
        const fresh=()=>{const value=id();if(used.has(value))throw Error('Duplicate generated menu identity.');used.add(value);return value;};
        try{const copies=source.map(i=>({...copyFoodMenuItem(draft(i),fresh),name:i.name}));setItems([...current.items,...copies]);setError('');setStatus('Reviewed products imported into this draft only. Verify destination stock and recipes before publishing.');return true;}
        catch{setError('Could not create independent menu product identities. Nothing was imported.');return false;}
      }}/>
      <FoodTruckMenuBatch key={'menu-batch:'+nonce} items={items} disabled={loading||busy||!!pending||!!inspected} onApply={command=>{
        if(locked.current||loading||busy||pending||inspected)return false;
        try{const next=applyFoodMenuBatch(items,command,id);if(!next)return false;setItems(next);setError('');setStatus('Reviewed batch applied to the draft only. Publish the exact menu revision when ready.');return true;}
        catch{setError('The batch could not be applied safely. Review the selected items again.');return false;}
      }}/>
      <FoodTruckModifierWithdrawalDraft key={'modifier-withdrawal:'+nonce} items={items} disabled={loading||busy||!!pending||!!inspected} onApply={command=>{
        const current=importState.current;
        if(locked.current||current.loading||current.busy||current.pending||current.inspected)return false;
        const result=planModifierWithdrawal(current.items,command);if(!result)return false;
        setItems(result.items);setError('');setStatus('Reviewed unavailable choices removed from the draft. Publish and review the new edition; existing ticket prices and stock remain unchanged.');return true;
      }}/>
      <FoodTruckComboBuilder items={items} disabled={loading||busy||!!pending||!!inspected||items.length>=60} add={(combo,pin)=>{
        if(locked.current||loading||busy||pending||inspected||items.length>=60)return;
        focusCopy.current=combo.id;setItems(values=>[...values,combo]);
        if(pin)setFavorites(values=>values.length<24?[...values,combo.id]:values);
        setError('');setStatus('Combo added to the menu draft. Review its choices, allergy notes and routing, then publish the exact edition.');
      }}/>
      {items.map((item,i)=><details key={item.id} ref={node=>{if(node)itemNodes.current.set(item.id,node);else itemNodes.current.delete(item.id);}} open={items.length===1||undefined} style={panel}>
        <summary>{item.name||'Item '+(i+1)}</summary>
        <label>Item name<input style={input} maxLength={100} value={item.name} onChange={e=>change(item.id,v=>({...v,name:e.target.value}))}/></label>
        {quickPickWrites&&<QuickPickEditor item={item} all={items} change={badge=>change(item.id,value=>({...value,badge}))}/>}
        <label>Allergy notes<input style={input} maxLength={300} value={item.allergyNotes} onChange={e=>change(item.id,v=>({...v,allergyNotes:e.target.value}))}/></label>
        <label>Kitchen routing<select style={input} value={item.prepLane??''} onChange={e=>{
          const selected=e.currentTarget.value;
          change(item.id,v=>({...v,prepLane:selected==='hot'||selected==='cold'?selected:undefined}));
        }}>
          <option value="">No prep station</option>
          <option value="hot">Hot prep</option>
          <option value="cold">Cold prep</option>
        </select></label>
        <label><input type="checkbox" checked={favorites.includes(item.id)} disabled={favorites.length>=24&&!favorites.includes(item.id)}
          onChange={e=>{const pin=e.target.checked;setFavorites(v=>pin?[...v,item.id]:v.filter(x=>x!==item.id));}}/> Pin as favorite</label>
        {item.variants.map(v=><div style={panel} key={v.id}>
          <label>Variant name<input style={input} maxLength={100} value={v.name} onChange={e=>{
            const name=e.target.value;change(item.id,x=>({...x,variants:x.variants.map(y=>y.id===v.id?{...y,name}:y)}));
          }}/></label>
          <label>Variant price<input style={input} inputMode="decimal" value={v.price} onChange={e=>{
            const price=e.target.value;change(item.id,x=>({...x,variants:x.variants.map(y=>y.id===v.id?{...y,price}:y)}));
          }}/></label>
          {item.variants.length>1&&<div><button type="button" style={btn}
            onClick={()=>change(item.id,x=>({...x,variants:x.variants.filter(y=>y.id!==v.id)}))}>Remove variant</button></div>}
        </div>)}
        <div><button type="button" style={btn} disabled={item.variants.length>=10}
          onClick={()=>change(item.id,x=>({...x,variants:[...x.variants,newVariant()]}))}>Add variant</button></div>
        {item.variants.length<10&&<SizeVariantPlanner item={item} apply={(expected,planned)=>{
          if(locked.current||loading||busy||pending||inspected)return false;
          const latest=items.find(row=>row.id===item.id);
          if(!latest||JSON.stringify(latest.variants)!==expected||latest.variants.length+planned.length>10)return false;
          const existing=new Set(items.flatMap(row=>[row.id,...row.variants.map(v=>v.id),...row.groups.flatMap(g=>[g.id,...g.options.map(o=>o.id)])]));
          const created=planned.map(v=>({...v,id:id()}));
          if(created.some(v=>existing.has(v.id))||new Set(created.map(v=>v.id)).size!==created.length)return false;
          setItems(current=>current.map(row=>row.id===item.id&&JSON.stringify(row.variants)===expected?{...row,variants:[...row.variants,...created]}:row));
          setStatus('Reviewed size variants added to the menu draft. Publish the new edition and review each new variant recipe separately.');
          setError('');return true;
        }}/>}
        {item.groups.map(g=><GroupEditor key={g.id} group={g}
          update={value=>change(item.id,x=>({...x,groups:x.groups.map(y=>y.id===g.id?value:y)}))}
          remove={()=>change(item.id,x=>({...x,groups:x.groups.filter(y=>y.id!==g.id)}))}/>)}
        <div style={actions}><button type="button" style={btn} disabled={item.groups.length>=8}
          onClick={()=>change(item.id,x=>({...x,groups:[...x.groups,newGroup()]}))}>Add modifier group</button>
          <button type="button" style={btn} disabled={items.length>=60} onClick={()=>copyItem(item)}>Copy item</button>
          {items.length>1&&<button type="button" style={btn} onClick={()=>{
            setItems(list=>list.filter(x=>x.id!==item.id));setFavorites(list=>list.filter(x=>x!==item.id));
          }}>Remove item</button>}
        </div>
      </details>)}
      <div><button type="button" style={btn} disabled={items.length>=60} onClick={()=>setItems(list=>[...list,newItem()])}>Add menu item</button></div>
    </fieldset>}
    {basis!==undefined&&!inspected&&<div><button style={btn} disabled={busy||loading||removeMarkersRequired}>
      {pending?'Retry publishing menu':when?'Schedule menu':'Publish menu'}</button></div>}
    {inspected&&<section aria-label="Review exact modifier changes" style={panel}>
      <h4>Review exact modifier changes</h4>
      <p>New orders use these changes only when this edition is active. Existing held and paid tickets keep their original choices and prices.</p>
      {!inspected.review.canPublishReviewed&&<p role="alert">More than 60 groups changed. Return to the draft and publish smaller revisions.</p>}
      {inspected.review.changes.map(row=><article key={row.itemId+':'+row.groupId} style={panel}>
        <h5>{row.itemName}: {(row.after??row.before)?.name}</h5>
        {([['Current choices',row.before],['Proposed choices',row.after]] as const).map(([label,snapshot])=><div key={label}>
          <strong>{label}</strong>
          {snapshot?<><p>{snapshot.name} · Select {snapshot.minimum}–{snapshot.maximum}</p>
            <ul>{snapshot.options.map(o=><li key={o.id}>{o.name} · ${asCurrency(o.cents)}</li>)}</ul></>:<p>Group unavailable in this edition.</p>}
        </div>)}
      </article>)}
      <button type="button" style={btn} disabled={busy} onClick={()=>setInspected(null)}>Back to edit menu</button>
      <button type="button" style={btn} disabled={busy||!inspected.review.canPublishReviewed} onClick={()=>void publish(inspected)}>
        {inspected.definition.effectiveAt?'Schedule reviewed menu':'Publish reviewed menu'}
      </button>
    </section>}
  </form>;
}

function SizeVariantPlanner({item,apply}:{item:Item;apply:(basis:string,planned:Omit<Variant,'id'>[])=>boolean}){
 const [baseId,setBaseId]=useState(''),[drafts,setDrafts]=useState<{name:string;difference:string}[]>([{name:'',difference:''}]),[reviewed,setReviewed]=useState(''),[notice,setNotice]=useState('');
 const base=item.variants.find(v=>v.id===baseId),baseCents=base?asCents(base.price):NaN;
 const existing=new Set(item.variants.map(v=>v.name.trim().normalize('NFKC').toLocaleLowerCase()));
 const planned=drafts.map(row=>{
   const raw=row.difference.trim(),negative=raw.startsWith('-'),delta=asCents(raw.replace(/^[-+]/,''));
   const price=baseCents+(negative?-delta:delta),name=row.name.trim();
   return {name,price,valid:!!name&&name.length<=100&&Number.isSafeInteger(price)&&price>=1&&price<=999999999};
 });
 const normalized=planned.map(v=>v.name.normalize('NFKC').toLocaleLowerCase());
 const valid=!!base&&planned.every(v=>v.valid)&&new Set(normalized).size===normalized.length&&normalized.every(n=>!existing.has(n))&&planned.length+item.variants.length<=10;
 const reviewBasis=JSON.stringify({variants:item.variants,baseId,drafts});
 const isReviewed=reviewed===reviewBasis;
 const edit=(index:number,key:'name'|'difference',value:string)=>{setDrafts(old=>old.map((row,i)=>i===index?{...row,[key]:value}:row));setReviewed('');setNotice('');};
 return <details><summary>Plan size variants from a base price</summary><section aria-label={'Plan size variants for '+(item.name||'item')} style={panel}>
   <p>Choose an existing draft size, enter the new names and exact price differences. Negative differences are allowed if the resulting price remains positive. Existing items, prices, modifiers and recipes stay unchanged.</p>
   <label>Base variant price<select style={input} value={baseId} onChange={e=>{setBaseId(e.target.value);setReviewed('');setNotice('');}}>
    <option value="">Choose base variant</option>{item.variants.map(v=><option key={v.id} value={v.id}>{v.name} · $ {v.price||'not entered'}</option>)}</select></label>
   {drafts.map((row,i)=><div key={i} style={panel}><label>New size name {i+1}<input style={input} maxLength={100} value={row.name} onChange={e=>edit(i,'name',e.target.value)}/></label>
    <label>Price difference from base (dollars) {i+1}<input style={input} inputMode="decimal" maxLength={11} placeholder="e.g. 1.50 or -0.50" value={row.difference} onChange={e=>edit(i,'difference',e.target.value)}/></label>
    {planned[i].valid&&<strong>Draft price: ${asCurrency(planned[i].price)}</strong>}
    {drafts.length>1&&<button type="button" style={btn} onClick={()=>{setDrafts(old=>old.filter((_,index)=>index!==i));setReviewed('');}}>Remove size plan {i+1}</button>}
   </div>)}
   <button type="button" style={btn} disabled={drafts.length+item.variants.length>=10} onClick={()=>{setDrafts(old=>[...old,{name:'',difference:''}]);setReviewed('');}}>Add another size plan</button>
   {!valid&&<p>Choose a valid base price and distinct new size names with positive supported resulting prices.</p>}
   <label><input type="checkbox" checked={isReviewed} disabled={!valid} onChange={e=>setReviewed(e.target.checked?reviewBasis:'')}/> I reviewed the new size names and prices.</label>
   <button type="button" style={btn} disabled={!valid||!isReviewed} onClick={()=>{
     if(valid&&isReviewed&&apply(JSON.stringify(item.variants),planned.map(v=>({name:v.name,price:asCurrency(v.price)})))){
       setDrafts([{name:'',difference:''}]);setReviewed('');setNotice('New variants staged. Publish the menu edition when ready.');
     }else setNotice('The menu draft changed. Review the sizes again.');
   }}>Add reviewed size variants to draft</button>
   {notice&&<p role="status">{notice}</p>}
 </section></details>;
}
function QuickPickEditor({item,all,change}:{item:Item;all:Item[];change:(badge?:FoodQuickPickBadge)=>void}){
  const free=(kind:'letter'|'number')=>{
    const taken=new Set(all.filter(other=>other.id!==item.id&&other.badge?.kind===kind).map(other=>other.badge!.value));
    return (kind==='number'?Array.from({length:99},(_,i)=>i+1):'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')).find(value=>!taken.has(value));
  };
  return <fieldset style={{...panel,margin:0}}>
    <legend>Quick-pick tile</legend>
    <label>Marker style<select style={input} value={item.badge?.kind??''} onChange={e=>{
      const style=e.currentTarget.value;
      if(style==='number')change({kind:'number',value:Number(free('number')??1)});
      else if(style==='letter')change({kind:'letter',value:String(free('letter')??'A')});
      else if(style==='icon')change({kind:'icon',value:'meal'});
      else change();
    }}><option value="">Name and price only</option><option value="number">Number</option>
      <option value="letter">Letter</option><option value="icon">Food or drink icon</option></select></label>
    {item.badge?.kind==='number'&&<label>Marker number<select style={input} value={item.badge.value}
      onChange={e=>change({kind:'number',value:Number(e.currentTarget.value)})}>{Array.from({length:99},(_,i)=>i+1).map(value=>
        <option key={value} value={value}>{value}</option>)}</select></label>}
    {item.badge?.kind==='letter'&&<label>Marker letter<select style={input} value={item.badge.value}
      onChange={e=>change({kind:'letter',value:e.currentTarget.value})}>{'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(value=>
        <option key={value} value={value}>{value}</option>)}</select></label>}
    {item.badge?.kind==='icon'&&<label>Marker icon<select style={input} value={item.badge.value}
      onChange={e=>{const value=e.currentTarget.value;if(Object.hasOwn(foodQuickPickIcons,value))
        change({kind:'icon',value:value as keyof typeof foodQuickPickIcons});}}>{Object.entries(foodQuickPickIcons).map(([value,x])=>
        <option key={value} value={value}>{x.label}</option>)}</select></label>}
  </fieldset>;
}

function GroupEditor({group,update,remove}:{group:Group;update:(value:Group)=>void;remove:()=>void}) {
  function option(optionId:string,change:Partial<Option>){
    update({...group,options:group.options.map(x=>x.id===optionId?{...x,...change}:x)});
  }
  return <fieldset style={{...panel,margin:0}}>
    <legend>Modifier group</legend>
    <label>Group name<input style={input} maxLength={100} value={group.name} onChange={e=>update({...group,name:e.target.value})}/></label>
    <label>Minimum selections<input style={input} type="number" min={0} max={8} value={group.minimum} onChange={e=>update({...group,minimum:e.target.valueAsNumber||0})}/></label>
    <label>Maximum selections<input style={input} type="number" min={1} max={8} value={group.maximum} onChange={e=>update({...group,maximum:e.target.valueAsNumber||1})}/></label>
    {group.options.map(o=><div style={panel} key={o.id}>
      <label>Option name<input style={input} maxLength={100} value={o.name} onChange={e=>option(o.id,{name:e.target.value})}/></label>
      <label>Add-on price<input style={input} inputMode="decimal" value={o.price} onChange={e=>option(o.id,{price:e.target.value})}/></label>
      {group.options.length>1&&<div><button type="button" style={btn} onClick={()=>update({...group,options:group.options.filter(x=>x.id!==o.id)})}>Remove option</button></div>}
    </div>)}
    <div style={actions}><button type="button" style={btn} disabled={group.options.length>=12} onClick={()=>update({...group,options:[...group.options,newOption()]})}>Add option</button>
      <button type="button" style={btn} onClick={remove}>Remove group</button></div>
  </fieldset>;
}
