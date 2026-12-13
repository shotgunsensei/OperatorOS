'use client';

import {useRef,useState,type CSSProperties,type FormEvent} from 'react';
import {foodRegisterApi as api,type FoodPickupMenuReview} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const panel={...cardStyle,display:'grid',gap:8,padding:'clamp(10px,3vw,18px)',minWidth:0,overflowWrap:'anywhere'} satisfies CSSProperties;
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} satisfies CSSProperties;
const messages:Record<FoodPickupMenuReview['status'],string>={
  plan_unavailable:'No current reviewed pickup plan is available. Reload the capacity desk.',
  awaiting_review:'No station menu has been reviewed for this pickup plan.',
  ambiguous_time:'At least one boundary does not have a unique local time. Review different windows before choosing a menu.',
  ended:'The reviewed pickup window has ended.',
  review_window_closed:'The pickup window has already started with no reviewed menu.',
  schedule_changed:'The station menu schedule changed. This review is withheld; review a new pickup plan revision before linking again.',
  no_single_menu:'No single published station menu covers the complete window.',
  reviewed:'Reviewed station menu for this pickup plan.',
  candidate:'Scheduled candidate. Confirm the exact station menu before staff use it for planning.',
};
type Save=()=>Promise<void>;
const utc=(value:string)=>value.slice(0,16).replace('T',' ')+' UTC';

export default function FoodTruckPickupMenu({tenant,stop,station,revision,canManage}:{tenant:string;stop:string;station:string;revision:number;canManage:boolean}){
  const [report,setReport]=useState<FoodPickupMenuReview|null>(null);
  const [pending,setPending]=useState<Save|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const active=useRef(false);
  const load=async()=>{
    setReport(null);
    const next=await api.reviewStopPickupMenu(tenant,stop,station);
    if(next.planRevision!==revision)throw new Error('The pickup plan revision changed. Refresh the capacity desk.');
    setReport(next);
  };
  const run=async(work:Save)=>{
    if(active.current)return;active.current=true;setBusy(true);setError('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:'Could not verify the scheduled pickup menu.');}
    finally{active.current=false;setBusy(false);}
  };
  function approve(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canManage||report?.status!=='candidate'||!report.menu||pending||active.current)return;
    if(new FormData(event.currentTarget).get('confirmed')!=='on')return;
    const menuId=report.menu.id,command=crypto.randomUUID();
    const work=async()=>{
      try{await api.confirmStopPickupMenu(tenant,stop,station,command,{planRevision:revision,menuId,reviewed:true});}
      catch(e){
        const code=e&&typeof e==='object'&&'code' in e?String(e.code):'';
        if(code&&!code.endsWith('_RETRY')){setPending(null);setReport(null);}
        throw e;
      }
      setPending(null);await load();
    };
    void run(async()=>{setPending(()=>work);await work();});
  }
  return <section aria-label="Pickup menu review" style={panel}>
    <h4>Pickup menu review</h4>
    <p>Private planning against the published station schedule. Not a stock check, menu activation, or public offer.</p>
    {error&&<p role="alert">{error}</p>}
    {pending&&<div><p role="status">Review unconfirmed. Retry the same review before submitting another.</p>
      <button type="button" style={button} disabled={busy} onClick={()=>void run(pending)}>Retry original menu review</button></div>}
    <button type="button" style={button} disabled={busy||!!pending} onClick={()=>void run(load)}>
      {report?'Refresh pickup menu review':'Check scheduled pickup menu'}
    </button>
    {report&&<p role="status">{messages[report.status]}</p>}
    {report?.menu&&<>
      <p>Schedule version <code>{report.menu.id}</code></p>
      {report.windowStart&&report.windowEnd&&<p>Reviewed window: {utc(report.windowStart)} to {utc(report.windowEnd)}</p>}
      <ul>{report.menu.items.map((item,index)=><li key={index}>{item.name}{item.variants.length?' · '+item.variants.join(', '):''}</li>)}</ul>
    </>}
    {canManage&&report?.status==='candidate'&&<form aria-label="Confirm pickup menu" onSubmit={approve} style={{display:'grid',gap:6}}>
      <label><input name="confirmed" type="checkbox" required disabled={busy||!!pending}/> I reviewed this published menu and exact pickup window.</label>
      <button type="submit" style={button} disabled={busy||!!pending}>Confirm scheduled pickup menu</button>
    </form>}
  </section>;
}
