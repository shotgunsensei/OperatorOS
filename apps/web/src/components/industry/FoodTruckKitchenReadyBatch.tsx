'use client';
import {useEffect,useRef,useState} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodKitchenLane,type FoodKitchenTicket} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';
import {readReadyBatch,readyBatchKey,type KitchenReadyBatchMarker} from './food-kitchen-ready-batch';
import {verifyKitchenReceiptState} from './food-kitchen-action-recovery';
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal' as const};
const key=(t:FoodKitchenTicket)=>t.drawerId+':'+t.orderId;
export default function FoodTruckKitchenReadyBatch({tenant,active,tickets,mode,canStart,canRetry,isCurrent,onBlocked,onMarker,onRecorded}:{tenant:string;active:FoodKitchenLane;tickets:FoodKitchenTicket[];
  mode?:'ready'|'recall';canStart:boolean;canRetry:boolean;isCurrent:()=>boolean;onBlocked:(v:boolean)=>void;onMarker:(m:KitchenReadyBatchMarker|null)=>void;onRecorded:()=>void}){
  const [selected,setSelected]=useState<Record<string,number>>({}),[pending,setPending]=useState<KitchenReadyBatchMarker|null>(null),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const lock=useRef(false),storage=readyBatchKey(tenant);
  useEffect(()=>{const saved=readReadyBatch(tenant);setBlocked(saved.blocked);if(saved.marker&&saved.marker.station===active.stationId&&saved.marker.lane===active.lane){setPending(saved.marker);onMarker(saved.marker);}},[tenant,active.stationId,active.lane,onMarker]);
  const action=pending?(pending.input.action??'ready'):(mode??'ready');
  const blocking=busy||blocked||!!pending||Object.keys(selected).length>0;
  useEffect(()=>{onBlocked(blocking);return()=>onBlocked(false);},[blocking,onBlocked]);
  const online=()=>navigator.onLine&&!document.hidden&&getActiveTenantId()===tenant;
  async function record(){
    if(lock.current||blocked||!online()||(!pending&&(!canStart||!isCurrent()))||(pending&&!canRetry))return;
    lock.current=true;setBusy(true);setMessage('');
    let m=pending;
    try{
      if(!m){
        const reviewed=tickets.filter(t=>selected[key(t)]===t.revision&&(!!t.readyAt===(action==='recall')));
        if(reviewed.length!==Object.keys(selected).length||reviewed.length<2||reviewed.length>12)throw Error('Selected tickets changed');
        const entries=reviewed.map(t=>({drawerId:t.drawerId,orderId:t.orderId,revision:t.revision,commandId:crypto.randomUUID(),physicallyChecked:true as const}));
        const facts=await Promise.all(entries.map(e=>api.kitchenActionReceipt(tenant,active.stationId,active.lane,e,{action,commandId:e.commandId,revision:e.revision})));
        const actor=facts[0]?.actorId;
        if(!actor||!online()||!isCurrent()||facts.some((r,i)=>!verifyKitchenReceiptState(r,{station:active.stationId,lane:active.lane,ticket:entries[i],command:{
          action,revision:entries[i].revision,commandId:entries[i].commandId,expectedActorId:actor}})||r.state!=='not_recorded'))throw Error('Current native prep evidence changed');
        m={id:crypto.randomUUID(),station:active.stationId,lane:active.lane,input:{expectedActorId:actor,...(action==='recall'?{action}:{}),entries}};
        sessionStorage.setItem(storage,JSON.stringify(m));setPending(m);onMarker(m);
      }
      if(!online())throw Error('Offline');
      const r=await api.kitchenReadyBatch(tenant,active.stationId,active.lane,m.id,m.input);
      if(!online()||r.id!==m.id||r.stationId!==active.stationId||r.lane!==active.lane||r.actorId!==m.input.expectedActorId||r.action!==m.input.action||r.entries.length!==m.input.entries.length||r.results.length!==m.input.entries.length||
        !m.input.entries.every(e=>r.entries.some(x=>x.drawerId===e.drawerId&&x.orderId===e.orderId&&x.commandId===e.commandId&&x.revision===e.revision&&x.physicallyChecked)&&
          r.results.some(x=>x.drawerId===e.drawerId&&x.orderId===e.orderId&&x.commandId===e.commandId&&x.revision===e.revision+1&&(action==='recall'?x.readyAt===null:typeof x.readyAt==='string'&&!!x.readyAt))))throw Error('Wrong prep batch receipt');
      sessionStorage.removeItem(storage);setPending(null);onMarker(null);setSelected({});setMessage('Original '+action+' batch verified: '+r.results.length+' native prep tickets.');onRecorded();
    }catch(error){
      const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
      if(m&&code==='KITCHEN_TICKET_CHANGED'){
        try{sessionStorage.removeItem(storage);setPending(null);onMarker(null);setSelected({});}catch{setBlocked(true);}
        setMessage('No batch changes were recorded. Review the current physical prep with your manager before another action.');onRecorded();
      }else if(m)setMessage('Original prep batch unconfirmed. Retry only this saved reference, not the physical preparation.');
      else{setSelected({});setMessage('Could not confirm all selected native prep tickets. Refresh before another selection.');}
    }finally{lock.current=false;setBusy(false);}
  }
  return <details><summary>{action==='recall'?'Batch recall prep tickets':'Batch ready prep tickets'}</summary><section aria-label={action==='recall'?'Batch recall prep tickets':'Batch ready prep tickets'} style={{...cardStyle,minWidth:0,display:'grid',gap:8,overflowWrap:'anywhere'}}>
    <p>{action==='recall'?'Physically verify each ready ticket needs further prep and has not been handed over. All selected native recalls commit together or none do.':'Check each completed ticket in this lane before marking it ready. All selected native online tickets commit together or none do. Offline dispositions, recalls, assembly and customer handoff remain separate.'}</p>
    {message&&<p role="status">{message}</p>}{blocked&&<p role="alert">Saved prep batch storage unavailable. Do not repeat uncertain prep.</p>}
    {pending?<button type="button" style={button} disabled={busy||blocked||!canRetry} onClick={()=>void record()}>{'Retry original '+action+' batch'}</button>:<>
      {tickets.filter(t=>!!t.readyAt===(action==='recall')).map(t=><article key={key(t)} style={{...cardStyle,padding:8}}><strong>Ticket {t.orderId.slice(-6).toUpperCase()}</strong><ul style={{paddingInlineStart:20}}>{t.lines.map((l,i)=><li key={i}>{l.quantity} x {l.name} - {l.variantName}{l.modifiers.length>0&&<p>Modifiers: {l.modifiers.join(', ')}</p>}{l.allergyNotes&&<p><strong>Allergy note:</strong> {l.allergyNotes}</p>}</li>)}</ul>
        <label><input type="checkbox" checked={selected[key(t)]===t.revision} disabled={busy||blocked||!canStart||(!Object.hasOwn(selected,key(t))&&Object.keys(selected).length>=12)}
          onChange={e=>{const checked=e.target.checked;setSelected(p=>{const n={...p};if(checked)n[key(t)]=t.revision;else delete n[key(t)];return n;});}}/> Physically checked ticket {t.orderId.slice(-6).toUpperCase()} including its modifiers and recorded allergy notes</label></article>)}
      {Object.keys(selected).length>0&&<><button type="button" style={button} disabled={busy||blocked||!canStart||Object.keys(selected).length<2} onClick={()=>void record()}>{action==='recall'?'Recall checked prep tickets':'Mark checked prep tickets ready'}</button>
        <button type="button" style={button} disabled={busy} onClick={()=>setSelected({})}>Clear {action} batch selection</button></>}
    </>}
  </section></details>;
}
