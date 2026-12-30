'use client';
import {useRef,useState} from 'react';
import {foodRegisterApi,getActiveTenantId,type FoodPartialCashOrder,type FoodRegisterOrder} from '@/lib/auth';
import {buttonStyles,cardStyle} from '@/lib/design-tokens';

const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const button={...buttonStyles.secondary,minHeight:46,whiteSpace:'normal'} as const;
function matches(value:FoodPartialCashOrder,station:string,drawer:string,ticket?:FoodRegisterOrder){
  if(!value||value.stationId!==station||value.drawerId!==drawer||!value.orderId||
    !Number.isSafeInteger(value.totalCents)||value.totalCents<=0||!Number.isSafeInteger(value.remainingCents)||
    value.remainingCents<=0||value.remainingCents>=value.totalCents||!Array.isArray(value.installments)||!value.installments.length||
    ticket&&(value.orderId!==ticket.id||value.version!==ticket.version||value.remainingCents!==ticket.remainingCents||value.totalCents!==ticket.quote.totalCents))return false;
  if(value.initialVersion!==undefined&&value.initialVersion!==2||ticket&&((ticket.quote.discountCents??0)>0)!==(value.initialVersion===2))return false;
  let remaining=value.totalCents,version=value.initialVersion??1;const seen=new Set<string>();
  for(const p of value.installments){
    if(!p||p.version!==++version||!Number.isSafeInteger(p.appliedCents)||p.appliedCents<=0||
      p.receivedCents!==p.appliedCents||p.remainingCents!==remaining-p.appliedCents||p.remainingCents<=0||
      !/^[-_A-Za-z0-9]{1,96}$/.test(p.operationId)||seen.has(p.operationId)||!Number.isFinite(Date.parse(p.postedAt)))return false;
    remaining=p.remainingCents;seen.add(p.operationId);
  }
  return remaining===value.remainingCents&&version===value.version&&value.appliedCents===value.totalCents-remaining;
}
function download(value:FoodPartialCashOrder){
  const lines=['PARTIAL CASH ACKNOWLEDGMENT - NOT A PAID RECEIPT','Ticket '+value.orderId,'Drawer '+value.drawerId,
    'Checked '+new Date().toISOString(),'Total '+money(value.totalCents),'Cash already recorded '+money(value.appliedCents),
    'Balance still due '+money(value.remainingCents),'','Recorded installments:',
    ...value.installments.map(p=>p.postedAt+' | '+p.operationId+' | '+money(p.appliedCents)+' | Remaining '+money(p.remainingCents)),
    '','This acknowledgment records existing cash postings only. Do not collect those amounts again. The ticket remains open.'];
  const url=URL.createObjectURL(new Blob([lines.join('\n')+'\n'],{type:'text/plain'})),a=document.createElement('a');
  try{a.href=url;a.download='partial-cash-'+value.orderId+'.txt';document.body.append(a);a.click();}
  finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
}
export default function FoodTruckPartialCash({tenant,station,drawer,ticket}:{tenant:string;station:string;drawer:string;ticket?:FoodRegisterOrder}){
  const [rows,setRows]=useState<FoodPartialCashOrder[]|null>(null),[more,setMore]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef(false);
  async function load(original?:FoodPartialCashOrder){
    if(active.current||getActiveTenantId()!==tenant)return;
    active.current=true;setBusy(true);setError('');if(!original)setRows(null);
    try{
      const response=await foodRegisterApi.partialCash(tenant,drawer,original?.orderId??ticket?.id);
      if(getActiveTenantId()!==tenant)return;
      if(!response||response.drawerId!==drawer||!Array.isArray(response.orders)||response.orders.some(v=>!matches(v,station,drawer,ticket))||
        (ticket||original)&&response.orders.length!==1)throw Error('The ticket changed. Refresh the original ticket or manager queue; no acknowledgment was generated.');
      if(original){
        const current=response.orders[0];
        if(JSON.stringify(current)!==JSON.stringify(original))throw Error('The recorded balance changed. Refresh the original ticket before sharing an acknowledgment.');
        download(current);
      }else{setRows(response.orders);setMore(response.more===true);}
    }catch(e){setRows(null);setError(e instanceof Error?e.message:'Could not verify current partial cash. No acknowledgment was generated.');}
    finally{active.current=false;setBusy(false);}
  }
  return <section aria-label={ticket?'Recorded partial cash':'Manager partial cash queue'} style={{...cardStyle,padding:12,display:'grid',gap:8,minWidth:0}}>
    <h4 style={{margin:0}}>{ticket?'Cash already recorded':'Unfinished cash installments'}</h4>
    <p style={{margin:0}}>Review actual cash already posted before collecting the outstanding balance. This is not payment authorization or a paid receipt.</p>
    <button type="button" style={button} disabled={busy} onClick={()=>void load()}>{ticket?'Verify recorded installments':'Review unfinished cash tickets'}</button>
    {error&&<p role="alert">{error}</p>}
    {rows?.length===0&&<p role="status">No partially paid open tickets were found.</p>}
    {more&&<p role="status">More tickets remain. Recheck the queue as tickets finish.</p>}
    {rows?.map(value=><article key={value.orderId} aria-label="Verified partial cash ticket" style={{display:'grid',gap:6,overflowWrap:'anywhere'}}>
      <strong>Cash already recorded {money(value.appliedCents)}</strong>
      <strong>Balance still due {money(value.remainingCents)}</strong>
      <small>Ticket {value.orderId}</small><p style={{margin:0}}>Original total {money(value.totalCents)}</p>
      {value.installments.map((p,i)=><p key={p.operationId} style={{margin:0}}>Installment {i+1}: {money(p.appliedCents)} | Remaining {money(p.remainingCents)}<br/>
        <small>{p.postedAt.replace('T',' ').replace('Z',' UTC')} | {p.operationId}</small></p>)}
      <button type="button" style={button} disabled={busy} onClick={()=>void load(value)}>Download partial cash acknowledgment</button>
    </article>)}
  </section>;
}
