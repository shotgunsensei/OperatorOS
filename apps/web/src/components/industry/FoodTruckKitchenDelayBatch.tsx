'use client';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {foodRegisterApi as api,getActiveTenantId,type FoodKitchenLane,type FoodKitchenTicket,type FoodKitchenDelayNextAction,type FoodKitchenDelayReviewBatchEntry} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const actions={hold_for_ingredient:'Hold for ingredient availability',manager_check_equipment:'Manager to check equipment',coordinate_prep_capacity:'Coordinate prep capacity',confirm_order_details:'Confirm order details with manager',manager_followup:'Manager follow-up required'} satisfies Record<FoodKitchenDelayNextAction,string>;
const reasons={ingredient_wait:'Waiting for ingredient',equipment_wait:'Equipment delay',prep_capacity:'Prep capacity',order_clarification:'Order clarification',other_delay:'Other operating delay'} as const;
const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:12} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Marker={tenant:string;station:string;lane:FoodKitchenLane['lane'];actorId:string;batchId:string;entries:FoodKitchenDelayReviewBatchEntry[]};
function read(key:string,tenant:string,station:string,lane:FoodKitchenLane['lane']):Marker|null{
  const raw=sessionStorage.getItem(key);if(raw===null)return null;
  const m=JSON.parse(raw) as Marker;
  if(!m||m.tenant!==tenant||m.station!==station||m.lane!==lane||!uuid.test(m.actorId)||!uuid.test(m.batchId)||!Array.isArray(m.entries)||m.entries.length<2||m.entries.length>12||
    m.entries.some(e=>!e||!uuid.test(e.drawerId)||!uuid.test(e.orderId)||!e.input||!uuid.test(e.input.commandId)||!uuid.test(e.input.delayId)||
      !Number.isInteger(e.input.ticketRevision)||e.input.ticketRevision<0||e.input.ticketRevision>2147483647||!Object.hasOwn(actions,e.input.nextAction))||
    new Set(m.entries.map(e=>e.drawerId+':'+e.orderId)).size!==m.entries.length||new Set(m.entries.map(e=>e.input.commandId)).size!==m.entries.length||
    new Set(m.entries.map(e=>e.input.delayId)).size!==m.entries.length||m.entries.some(e=>e.input.commandId===m.batchId))throw Error('Saved delay decisions cannot be verified.');
  return m;
}
function identity(t:FoodKitchenTicket){return JSON.stringify([t.drawerId,t.orderId,t.revision,t.delay?.id]);}
export default function FoodTruckKitchenDelayBatch({tenant,active,tickets,disabled,isCurrent,onRecorded}:{
 tenant:string;active:FoodKitchenLane;tickets:FoodKitchenTicket[];disabled:boolean;isCurrent:()=>boolean;onRecorded:()=>void;
}){
  const key='food-kitchen-delay-review-batch:'+JSON.stringify([tenant,active.stationId,active.lane]);
  const [open,setOpen]=useState(false),[checked,setChecked]=useState(false),[selected,setSelected]=useState<Record<string,FoodKitchenDelayNextAction>>({}),[pending,setPending]=useState<Marker|null>(null),[blocked,setBlocked]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[fault,setFault]=useState('');
  const lock=useRef(false);
  useEffect(()=>{try{const m=read(key,tenant,active.stationId,active.lane);setPending(m);setOpen(!!m);setBlocked(false);}catch{setBlocked(true);setOpen(true);}},[key,tenant,active.stationId,active.lane]); // The exact lane key does not change on queue polls.
  const candidates=tickets.filter(t=>!t.readyAt&&t.delay?.action==='report'&&!t.delay.review);
  const chosen=candidates.filter(t=>selected[identity(t)]);
  const stale=chosen.length!==Object.keys(selected).length;
  async function submit(marker?:Marker){
    if(lock.current||disabled||blocked||!navigator.onLine||getActiveTenantId()!==tenant||(!marker&&(!isCurrent()||!checked||stale||chosen.length<2||chosen.length>12)))return;
    lock.current=true;setBusy(true);setFault('');setStatus('');
    try{
      const actor=await api.kitchenDelayBatchActor(tenant,active.stationId,active.lane);
      if(getActiveTenantId()!==tenant||actor.stationId!==active.stationId||actor.lane!==active.lane||!uuid.test(actor.actorId))throw Error('The exact lane and manager could not be verified.');
      let original=marker;
      if(!original){
        if(read(key,tenant,active.stationId,active.lane))throw Error('Resolve the original saved batch first.');
        original={tenant,station:active.stationId,lane:active.lane,actorId:actor.actorId,batchId:crypto.randomUUID(),entries:chosen.map(t=>({drawerId:t.drawerId,orderId:t.orderId,input:{commandId:crypto.randomUUID(),ticketRevision:t.revision,delayId:t.delay!.id,nextAction:selected[identity(t)]}}))};
        sessionStorage.setItem(key,JSON.stringify(original));setPending(original);
      }
      if(original.actorId!==actor.actorId||JSON.stringify(read(key,tenant,active.stationId,active.lane))!==JSON.stringify(original))throw Error('The saved batch belongs to a different manager or changed. Nothing was sent.');
      const receipt=await api.reviewKitchenDelayBatch(tenant,active.stationId,active.lane,original.batchId,original.actorId,original.entries);
      const same=(a:FoodKitchenDelayReviewBatchEntry,b:FoodKitchenDelayReviewBatchEntry)=>a.drawerId===b.drawerId&&a.orderId===b.orderId&&a.input.commandId===b.input.commandId&&a.input.delayId===b.input.delayId&&a.input.ticketRevision===b.input.ticketRevision&&a.input.nextAction===b.input.nextAction;
      if(getActiveTenantId()!==tenant||receipt.batchId!==original.batchId||receipt.actorId!==original.actorId||receipt.stationId!==original.station||receipt.lane!==original.lane||
        receipt.entries.length!==original.entries.length||receipt.receipts.length!==original.entries.length||!original.entries.every((e,i)=>{
          const r=receipt.receipts[i];return same(e,receipt.entries[i])&&r.actorId===original!.actorId&&r.stationId===original!.station&&r.lane===original!.lane&&same(e,r)&&Number.isFinite(Date.parse(r.recordedAt));
        })||JSON.stringify(read(key,tenant,active.stationId,active.lane))!==JSON.stringify(original))throw Error('Could not confirm all exact original delay decisions. Retry this saved batch only.');
      sessionStorage.removeItem(key);setPending(null);setSelected({});setChecked(false);setStatus('All '+receipt.receipts.length+' manager delay responses recorded together. No readiness, priority, stock or cash was changed.');onRecorded();
    }catch(error){
      const code=error&&typeof error==='object'&&'code' in error?String(error.code):'';
      if(code==='KITCHEN_TICKET_CHANGED'||code==='KITCHEN_COMMAND_CONFLICT'){
        // These exact transactional refusals cannot partially record a new batch.
        // A conflict can also indicate prior mismatched evidence; retain it for review.
        if(code==='KITCHEN_TICKET_CHANGED'){try{sessionStorage.removeItem(key);setPending(null);setSelected({});setChecked(false);onRecorded();}catch{setBlocked(true);}}
        setFault(code==='KITCHEN_TICKET_CHANGED'?'One selected delay changed. No new partial batch was recorded. Review current tickets.':'Original batch evidence conflicts. Keep the saved reference and consult a manager before retrying.');
      }else setFault(error instanceof Error?error.message:'Could not confirm the original delay decisions.');
    }finally{lock.current=false;setBusy(false);}
  }
  if(!pending&&!blocked&&!status&&candidates.length<2)return null;
  return <section aria-label="Coordinate multiple reported prep delays" style={panel}>
    <button type="button" style={button} disabled={busy||!!pending||blocked} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Hide coordinated delay review':'Coordinate multiple prep delays'}</button>
    {status&&<p role="status">{status}</p>}{fault&&<p role="alert">{fault}</p>}
    {blocked?<p role="alert">Saved delay review cannot be verified; reconcile the original reference before submitting another batch.</p>:pending?<><p>Original manager delay batch is unconfirmed ({pending.entries.length} decisions). No additional review should be recorded for these tickets until it is checked.</p><button type="button" style={button} disabled={busy||disabled} onClick={()=>void submit(pending)}>Retry original coordinated delay decisions</button></>:open&&<>
      <p>Choose one reviewed internal response per applicable paid active ticket on this lane page. Blank tickets are unchanged. This is coordination only: workers still confirm physical readiness individually.</p>
      {candidates.map(t=><label key={identity(t)} style={{display:'grid',gap:4}}>Ticket {t.orderId.slice(-6).toUpperCase()} · {t.delay?.reason?reasons[t.delay.reason]:'Current delay'}
        <span>{t.lines.map(l=>l.quantity+' × '+l.name).join(' · ')}</span>
        <select aria-label={'Manager response for delayed ticket '+t.orderId.slice(-6).toUpperCase()} value={selected[identity(t)]??''} disabled={busy||disabled} style={{minHeight:46,width:'100%',background:semantic.bg,color:semantic.text}} onChange={e=>{const next=e.target.value as FoodKitchenDelayNextAction|'';setSelected(old=>{const copy={...old};if(next)copy[identity(t)]=next;else delete copy[identity(t)];return copy;});setChecked(false);}}><option value="">Leave this ticket unchanged</option>{Object.entries(actions).map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>)}
      {stale&&<p role="alert">A selected delay changed. Clear and review again.</p>}
      <button type="button" style={button} disabled={busy} onClick={()=>{setSelected({});setChecked(false);}}>Clear selected delay responses</button>
      <label><input type="checkbox" checked={checked} disabled={busy||disabled||stale} onChange={e=>setChecked(e.target.checked)}/> I reviewed the selected ticket delays and each exact response.</label>
      <button type="button" style={{...buttonStyles.primary,minHeight:46}} disabled={busy||disabled||stale||!checked||chosen.length<2||chosen.length>12} onClick={()=>void submit()}>Record selected manager responses ({chosen.length})</button>
    </>}
  </section>;
}
