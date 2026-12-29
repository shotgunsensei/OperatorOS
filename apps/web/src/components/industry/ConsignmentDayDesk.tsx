'use client';
import {useEffect,useRef,useState} from 'react';
import type {IndustryRecord} from './useIndustryRecords';
import {buttonStyles,cardStyle,space,semantic} from '@/lib/design-tokens';
import {matchConsignmentTag} from './consignment-label';
import {getActiveTenantId} from '@/lib/auth';

type Action='review'|'tag'|'stage'|'release';
type Basis={id:string;version:number;sku:string;status:string;asking:unknown;action:Action;holdUntil?:unknown;bin?:unknown};
export function currentDayItem(records:IndustryRecord[],tenantId:string,basis:Basis,now=Date.now()){
 const candidates=matchConsignmentTag(records.filter(r=>r.kind==='stock_item'||r.kind==='owned_stock_item'),basis.sku);
 if(candidates.length!==1)return null;
 const r=candidates[0];
 if(r.kind!=='stock_item'||r.tenantId!==tenantId||r.id!==basis.id||r.version!==basis.version||r.status!==basis.status||r.data.sku!==basis.sku||r.data.askingPriceCents!==basis.asking)return null;
 if(basis.action==='tag'&&!['received','on_floor'].includes(r.status))return null;
 if(basis.action==='review'&&!['received','on_floor','held','withdrawn'].includes(r.status))return null;
 const until=typeof r.data.holdUntil==='string'?Date.parse(r.data.holdUntil):NaN;
 if(basis.action==='stage'&&!(r.status==='on_floor'||(r.status==='held'&&r.data.heldByMe===true&&until>now)))return null;
 if(basis.action==='release'&&(!(r.status==='held'&&Number.isFinite(until)&&until<=now)||basis.holdUntil!==undefined&&r.data.holdUntil!==basis.holdUntil||basis.bin!==undefined&&r.data.binCode!==basis.bin))return null;
 return r;
}
const card={...cardStyle,padding:space.md,display:'grid',gap:space.sm,minWidth:0};
const labels:Record<Action,string>={review:'Review exact item',tag:'Print current tag',stage:'Stage unpaid checkout',release:'Release expired hold'};
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
export default function ConsignmentDayDesk({tenantId,records,manager,canEdit,checkoutPending,basketCount,onOpen,onAction,releaseBlocked=false}:{tenantId:string;records:IndustryRecord[];manager:boolean;canEdit:boolean;checkoutPending:boolean;basketCount:number;releaseBlocked?:boolean;onOpen:(job:'receive'|'checkout'|'batch'|'pickup'|'markdown'|'drawer')=>void;onAction:(record:IndustryRecord,action:Action)=>Promise<boolean>}){
 const [quickTag,setQuickTag]=useState(''),[quickAction,setQuickAction]=useState<Action>('stage');const quickInput=useRef<HTMLInputElement>(null);
 const [physicalTag,setPhysicalTag]=useState(''),[physicalAck,setPhysicalAck]=useState(false),[,tickClock]=useState(0);const gate=useRef(false);
 const [pin,setPin]=useState<Basis|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const now=Date.now(),stock=records.filter(r=>r.tenantId===tenantId&&r.kind==='stock_item');
 const expired=(r:IndustryRecord)=>r.status==='held'&&typeof r.data.holdUntil==='string'&&Date.parse(r.data.holdUntil)<=now;
 const mine=(r:IndustryRecord)=>r.status==='held'&&r.data.heldByMe===true&&typeof r.data.holdUntil==='string'&&Date.parse(r.data.holdUntil)>now;
 const nextExpiry=stock.filter(r=>r.status==='held'&&typeof r.data.holdUntil==='string'&&Date.parse(r.data.holdUntil)>now).map(r=>Date.parse(String(r.data.holdUntil))).sort((a,b)=>a-b)[0];
 useEffect(()=>{if(!Number.isFinite(nextExpiry))return;const timer=setTimeout(()=>tickClock(n=>n+1),Math.min(2147483647,Math.max(1,nextExpiry-Date.now()+1)));return ()=>clearTimeout(timer);},[nextExpiry]);
 const [limit,setLimit]=useState(8);
 const groups=[{name:'Receiving and pricing',rows:stock.filter(r=>r.status==='received'),actions:['review','tag'] as Action[]},{name:'Active unpaid holds',rows:stock.filter(mine),actions:['stage','review'] as Action[]},{name:'Expired holds to clear',rows:stock.filter(expired),actions:['release'] as Action[]},{name:'Floor stock ready to sell',rows:stock.filter(r=>r.status==='on_floor'),actions:['stage','tag','review'] as Action[]}];
 const current=pin?currentDayItem(records,tenantId,pin,now):null;
 function choose(r:IndustryRecord,action:Action){
  if(!canEdit||busy||getActiveTenantId()!==tenantId||typeof r.data.sku!=='string')return;
  if(action==='release'&&(checkoutPending||releaseBlocked))return;
  const basis={id:r.id,version:r.version,sku:r.data.sku,status:r.status,asking:r.data.askingPriceCents,action,...(action==='release'?{holdUntil:r.data.holdUntil,bin:r.data.binCode}: {})};
  if(!currentDayItem(records,tenantId,basis)){setNotice('This exact tag cannot be resolved uniquely. Refresh or review inventory.');return;}
  setPin(basis);setPhysicalTag('');setPhysicalAck(false);setNotice('');
 }
 function scanAction(){
  if(!canEdit||busy||pin||getActiveTenantId()!==tenantId||!quickTag.trim())return;
  const match=matchConsignmentTag(records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)),quickTag);
  const item=match[0];
  if(match.length!==1||!item||item.kind!=='stock_item'||!groups.some(g=>g.rows.some(r=>r.id===item.id)&&g.actions.includes(quickAction))){
    setNotice('The scanned tag is not uniquely eligible for this current action. Choose its actual inventory or counter workflow.');return;
  }
  if(quickAction==='release'&&(checkoutPending||releaseBlocked)){setNotice('Complete or recover the original checkout before releasing expired holds.');return;}
  choose(item,quickAction);setQuickTag('');
  if(quickAction==='release')setPhysicalTag(String(item.data.sku));
 }
 const releaseReady=pin?.action!=='release'||!checkoutPending&&!releaseBlocked&&physicalAck&&physicalTag.trim().toUpperCase()===pin.sku.trim().toUpperCase();
 async function complete(){
  if(!pin||!currentDayItem(records,tenantId,pin)||!current||busy||gate.current||!canEdit||getActiveTenantId()!==tenantId||!releaseReady)return;
  gate.current=true;setBusy(true);setNotice('');
  try{const confirmed=await onAction(current,pin.action);if(confirmed){setPin(null);setNotice('Exact action completed.');}else setNotice('Action not confirmed. Review current records before continuing.');}
  catch{setNotice('Action not confirmed. Refresh before retrying.');}
  finally{gate.current=false;setBusy(false);}
 }
 return <section aria-label="Shop day action desk" style={{display:'grid',gap:space.md,minWidth:0}}>
  <header style={card}><h2 style={{margin:0}}>Run the shop today</h2><p style={{margin:0,color:semantic.textMuted}}>Continue a current counter job or resolve the next exact item. No payment is taken here.</p>
   <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}><button style={buttonStyles.primary} type="button" onClick={()=>onOpen('checkout')}>{checkoutPending?'Recover checkout first':basketCount?'Continue unpaid basket ('+basketCount+')':'Open cashier checkout'}</button><button style={buttonStyles.secondary} type="button" disabled={!canEdit} onClick={()=>onOpen('receive')}>Receive incoming item</button>
   {manager&&<><button type="button" style={buttonStyles.secondary} onClick={()=>onOpen('batch')}>Batch and owned intake</button><button type="button" style={buttonStyles.secondary} onClick={()=>onOpen('markdown')}>Review pricing changes</button><button type="button" style={buttonStyles.secondary} onClick={()=>onOpen('pickup')}>Pickup and custody follow-up</button><button type="button" style={buttonStyles.secondary} onClick={()=>onOpen('drawer')}>Drawer reconciliation</button></>}</div></header>
  <section aria-label="Quick physical stock action" style={card}><h3 style={{margin:0}}>Scan an item for its next task</h3><p style={{margin:0,color:semantic.textMuted}}>Scan the physical consigned tag, choose what you are doing, and review the exact current item. Nothing is sold or changed by scanning.</p>
   <div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>{(['stage','review','tag','release'] as const).map(action=><button type="button" key={action} aria-pressed={quickAction===action} style={{...(quickAction===action?buttonStyles.primary:buttonStyles.secondary),minHeight:44}} disabled={busy||!!pin||!canEdit||action==='release'&&(checkoutPending||releaseBlocked)} onClick={()=>{setQuickAction(action);quickInput.current?.focus();}}>Scan to {labels[action].toLowerCase()}</button>)}</div>
   <form onSubmit={e=>{e.preventDefault();scanAction();}} style={{display:'grid',gap:space.sm,minWidth:0}}><label>Physical item tag<input ref={quickInput} value={quickTag} onChange={e=>setQuickTag(e.target.value)} maxLength={48} autoComplete="off" disabled={!canEdit||busy||!!pin} style={{width:'100%',minHeight:44,boxSizing:'border-box'}}/></label><button type="submit" style={buttonStyles.secondary} disabled={!canEdit||busy||!!pin||!quickTag.trim()}>Review scanned tag for selected task</button></form>
  </section>
  {notice&&<p role="status">{notice}</p>}
  {pin&&<section aria-label="Review pinned shop action" style={card}><h3 style={{margin:0}}>{labels[pin.action]}</h3><strong>{current?.title??pin.sku}</strong><span>Tag {pin.sku} · version {pin.version}</span>
   {!current?<p role="alert">The original item or hold changed. Cancel and choose its current record.</p>:<p>{pin.action==='stage'?'This reserves only the exact item for unpaid checkout. Review tender separately.':pin.action==='release'?'Return only this expired unpaid hold to available stock.':pin.action==='tag'?'Download the native verified current-price label.': 'Open original inventory review for custody, condition and pricing.'}</p>}
   {pin.action==='release'&&current&&<section style={card}><label>Physically returned expired tag<input value={physicalTag} maxLength={48} autoComplete="off" disabled={busy||!canEdit||releaseBlocked||checkoutPending} onChange={e=>{setPhysicalTag(e.target.value);setPhysicalAck(false);}} style={{width:'100%',boxSizing:'border-box',minHeight:44}}/></label><small>Recorded bin {String(current.data.binCode??'not assigned')}. If the actual location differs, use the separate manager floor restoration desk.</small><label><input type="checkbox" checked={physicalAck} disabled={busy||!canEdit||releaseBlocked||checkoutPending||physicalTag.trim().toUpperCase()!==pin.sku.trim().toUpperCase()} onChange={e=>setPhysicalAck(e.target.checked)}/> I checked this exact returned physical item, confirmed no tender was accepted, and it is available at its recorded location.</label></section>}
   <button type="button" style={buttonStyles.primary} disabled={!canEdit||busy||!current||!releaseReady} onClick={()=>void complete()}>Confirm {labels[pin.action].toLowerCase()}</button><button type="button" style={buttonStyles.secondary} disabled={busy} onClick={()=>setPin(null)}>Cancel action</button>
  </section>}
  {groups.map(g=><section key={g.name} aria-label={g.name} style={card}><h3 style={{margin:0}}>{g.name} ({g.rows.length})</h3>{!g.rows.length&&<small>None currently recorded.</small>}
   {g.rows.slice(0,limit).map(r=><article key={r.id} style={{display:'grid',gap:space.sm,borderTop:'1px solid '+semantic.border,paddingTop:space.sm,minWidth:0}}><strong>{r.title}</strong><small style={{overflowWrap:'anywhere'}}>{String(r.data.sku??'Unknown tag')} · {typeof r.data.askingPriceCents==='number'?dollars.format(r.data.askingPriceCents/100):'Price not recorded'}{typeof r.data.binCode==='string'?' · '+r.data.binCode:''}</small><div style={{display:'flex',flexWrap:'wrap',gap:space.sm}}>{g.actions.map(a=><button key={a} type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!canEdit||busy||!!pin||a==='release'&&(checkoutPending||releaseBlocked)} onClick={()=>choose(r,a)}>{labels[a]}</button>)}</div></article>)}
   {g.rows.length>limit&&<button type="button" style={buttonStyles.secondary} onClick={()=>setLimit(v=>v+8)}>Show more current items</button>}</section>)}
 </section>;
}
