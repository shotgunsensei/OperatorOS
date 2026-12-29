'use client';
import {useState,useRef,type CSSProperties} from 'react';
import {foodRegisterApi as api,type FoodKitchenLane,type FoodKitchenTicket,type FoodKitchenDelayInput,type FoodKitchenDelayReason} from '@/lib/auth';
import {buttonStyles,semantic} from '@/lib/design-tokens';
const reasons={ingredient_wait:'Waiting for ingredient',equipment_wait:'Equipment delay',prep_capacity:'Prep capacity',order_clarification:'Order clarification',other_delay:'Other operating delay'} satisfies Record<FoodKitchenDelayReason,string>;
const button={...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'} satisfies CSSProperties;
export default function FoodTruckKitchenDelay({tenant,active,ticket,currentView,isCurrent,refresh}:{tenant:string;active:FoodKitchenLane;ticket:FoodKitchenTicket;currentView:boolean;isCurrent:()=>boolean;refresh:()=>void}){
 const [reason,setReason]=useState<FoodKitchenDelayReason>('ingredient_wait'),[pending,setPending]=useState<FoodKitchenDelayInput|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),delay=ticket.delay,reported=delay?.action==='report';
 async function save(input:FoodKitchenDelayInput){if(lock.current||!currentView||!isCurrent()||!navigator.onLine)return;lock.current=true;setBusy(true);setPending(input);setNotice('');
  try{const r=await api.changeKitchenDelay(tenant,active.stationId,active.lane,ticket,input);if(!isCurrent())return;
   if(r.commandId!==input.commandId||r.stationId!==active.stationId||r.drawerId!==ticket.drawerId||r.orderId!==ticket.orderId||r.lane!==active.lane||r.ticketRevision!==ticket.revision||JSON.stringify(r.input)!==JSON.stringify(input))throw Error();
   setPending(null);setNotice(input.action==='report'?'Delay recorded for your prep lane.':'Operational delay cleared. Normal ready confirmation still applies.');refresh();
  }catch(e){if(!isCurrent())return;const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
    if(code&&!code.endsWith('_RETRY')){setPending(null);setNotice('The exact lane or ticket changed. Refresh before reporting again.');refresh();}
    else setNotice('Delay outcome unconfirmed. Retry the original reference.');
  }finally{lock.current=false;setBusy(false);}}
 return <section aria-label="Prep delay" style={{display:'grid',gap:8,minWidth:0}}>
  {reported&&delay.reason&&<strong role="status" style={{color:'#fbbf24'}}>Prep delay: {reasons[delay.reason]}</strong>}
  {notice&&<p role="status">{notice}</p>}
  {pending?<button type="button" style={button} disabled={busy||!currentView} onClick={()=>void save(pending)}>Retry original prep delay</button>:<details>
   <summary>{reported?'Review and clear prep delay':'Report prep delay'}</summary>
   <p>Internal coordination only; this does not change stock, queue priority, payment or readiness.</p>
   {!reported&&<label>Operational delay reason<select style={{width:'100%',minHeight:44,background:semantic.bg,color:semantic.text}} value={reason} onChange={e=>setReason(e.target.value as FoodKitchenDelayReason)}>{Object.entries(reasons).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>}
   <button type="button" style={button} disabled={busy||!currentView} onClick={()=>void save({commandId:crypto.randomUUID(),ticketRevision:ticket.revision,expectedDelayId:delay?.id??null,action:reported?'clear':'report',reason:reported?null:reason})}>{reported?'Confirm delay resolved':'Record observed prep delay'}</button>
  </details>}
 </section>;
}
