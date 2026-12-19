'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodKitchenExpedite,type FoodKitchenExpediteAction,type FoodKitchenExpediteInput,
  type FoodKitchenLane,type FoodKitchenTicket} from '@/lib/auth';
import {buttonStyles,cardStyle,semantic} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',padding:'clamp(10px,3vw,18px)'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const field={width:'100%',minHeight:44,boxSizing:'border-box',background:semantic.bg,color:semantic.text} satisfies CSSProperties;
const actions={request:'Request expedite',approve:'Approve expedite',withdraw:'Withdraw expedite'} as const;

export default function FoodTruckKitchenExpedite({tenant,active,ticket,currentView,isCurrent,refresh}:{
  tenant:string;active:FoodKitchenLane;ticket:FoodKitchenTicket;currentView:boolean;isCurrent:()=>boolean;refresh:()=>void;
}){
  const [report,setReport]=useState<FoodKitchenExpedite|null>(null);
  const [pending,setPending]=useState<FoodKitchenExpediteInput|null>(null);
  const [mode,setMode]=useState<FoodKitchenExpediteAction>('request');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const lock=useRef(false);
  const disabled=busy||!!pending||!currentView;
  const run=async(task:()=>Promise<void>)=>{
    if(lock.current||!currentView||!isCurrent())return;lock.current=true;setBusy(true);setError('');
    try{await task();}catch(e){setError(e instanceof Error?e.message:'Could not verify the expedite decision.');}
    finally{lock.current=false;setBusy(false);}
  };
  const load=async()=>{
    const current=await api.kitchenExpedite(tenant,active.stationId,active.lane,ticket);
    setReport(current);
    setMode(current.current?.action==='request'?(current.canApprove?'approve':'withdraw'):current.current?.action==='approve'?'withdraw':'request');
  };
  function save(next:FoodKitchenExpediteInput){
    void run(async()=>{
      setPending(next);setNotice('');
      try{
        const receipt=await api.changeKitchenExpedite(tenant,active.stationId,active.lane,ticket,next);
        if(!receipt||typeof receipt!=='object'||
          !('stationId' in receipt)||receipt.stationId!==active.stationId||
          !('lane' in receipt)||receipt.lane!==active.lane||
          !('drawerId' in receipt)||receipt.drawerId!==ticket.drawerId||
          !('orderId' in receipt)||receipt.orderId!==ticket.orderId||
          receipt.ticketRevision!==next.ticketRevision||receipt.revision!==next.revision+1||
          receipt.action!==next.action||receipt.reason!==next.reason){
          throw new Error('Could not verify the exact expedite receipt. Retry the original decision to confirm it.');
        }
      }
      catch(e){
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(code&&!code.endsWith('_RETRY')){
          setPending(null);
          if(code==='KITCHEN_EXPEDITE_TICKET_CHANGED'||code==='KITCHEN_EXPEDITE_REVIEWER_REQUIRED')await load();
        }
        throw e;
      }
      setPending(null);
      setNotice(next.action==='request'?'Requested. Another current manager must approve.':
        next.action==='approve'?'Approved for priority only. The ticket is not marked ready.':'Priority withdrawn.');
      await load();
      // The lane poll refreshes live order without clearing the manager's open audit.
      refresh();
    });
  }
  function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!report||disabled||report.ticketRevision!==ticket.revision)return;
    const reason=String(new FormData(e.currentTarget).get('reason')??'').trim();
    if(!reason){setError('Enter a private operational reason.');return;}
    save({action:mode,ticketRevision:report.ticketRevision,revision:report.revision,commandId:crypto.randomUUID(),reason});
  }
  return <details>
    <summary>Manager expedite review</summary>
    <section aria-label="Manager expedite review" style={panel}>
      <p>Two managers must confirm priority. One active ticket per lane can be prioritized. This does not send work to another lane, skip prep checks, or mark the order ready.</p>
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      {!currentView&&<p role="status">Rechecking this lane before allowing an expedite action.</p>}
      {pending&&<button type="button" style={button} disabled={busy||!currentView} onClick={()=>save(pending)}>Retry original expedite decision</button>}
      <button type="button" style={button} disabled={disabled} onClick={()=>void run(load)}>{report?'Refresh expedite audit':'Load expedite audit'}</button>
      {report&&<>
        {!report.eligible&&<p>This is not a currently eligible paid active ticket.</p>}
        {report.ticketRevision!==ticket.revision&&<p>The active ticket changed. Refresh the audit before reviewing again.</p>}
        {report.current?.action==='request'&&!report.canApprove&&<p>Awaiting another current manager.</p>}
        {report.eligible&&report.ticketRevision===ticket.revision&&<form aria-label="Review kitchen expedite" key={report.revision} style={panel} onSubmit={submit}>
          <label>Expedite action<select value={mode} style={field} disabled={disabled} onChange={e=>setMode(e.currentTarget.value as FoodKitchenExpediteAction)}>
            {(!report.current||report.current.action==='withdraw')&&<option value="request">Request priority</option>}
            {report.canApprove&&<option value="approve">Approve priority</option>}
            {(report.current?.action==='request'||report.current?.action==='approve')&&<option value="withdraw">Withdraw priority</option>}
          </select></label>
          <label>Private operational reason<input name="reason" style={field} maxLength={120} required disabled={disabled} placeholder="No personal details"/></label>
          <button style={button} disabled={disabled}>{actions[mode]}</button>
        </form>}
        {report.audit.length>0&&<ul aria-label="Expedite audit history">{report.audit.map(row=><li key={row.revision}>
          {row.action} · Revision {row.revision} · {row.reason} · {new Date(row.actedAt).toLocaleString()}
          {row.actorId&&<> · Manager {row.actorId.slice(-6).toUpperCase()}</>}
        </li>)}</ul>}
      </>}
    </section>
  </details>;
}
