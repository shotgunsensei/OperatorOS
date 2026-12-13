'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ConsignmentPhysicalHandback from './ConsignmentPhysicalHandback';
import ConsignmentPickupWindow from './ConsignmentPickupWindow';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const outcome:Record<string,string>={awaiting_pickup:'Awaiting pickup',verify_documents:'Verify documents or evidence',escalate_review:'Escalate for internal review'};
const date=(value:unknown)=>{
  if(typeof value!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(value))return null;
  const parsed=new Date(value+'T00:00:00Z');
  return Number.isFinite(+parsed)&&parsed.toISOString().slice(0,10)===value?value:null;
};
function QueueAction({tenantId,item,reviews,ops,canEdit,today,maxDate,onOpen}:{
  tenantId:string;item:IndustryRecord;reviews:IndustryRecord[];ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;today:string;maxDate:string;
  onOpen:(id:string)=>void;
}){
  const [error,setError]=useState(''),[success,setSuccess]=useState('');
  const latest=reviews[0];
  const due=date(item.data.pickupDueOn),notice=date(item.data.noticeSentOn);
  const complete=item.status==='picked_up'||item.status==='donated';
  const valid=!!due&&!!notice&&notice<=today&&due>=notice&&Boolean(item.data.noticeReference);
  const label=complete?(item.status==='picked_up'?'Pickup recorded':'Approved handoff recorded'):
    (!valid||!due)?'Deadline evidence needs review':due<today?'Overdue':due===today?'Due today':'Upcoming';
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setSuccess('');
    const form=event.currentTarget,data=new FormData(form);
    try{
      await ops.create({kind:'pickup_queue_review',title:'Internal pickup follow-up',data:{
        stockId:item.id,expectedVersion:item.version,lastReviewId:latest?.id??null,
        nextCheckOn:String(data.get('next')??''),outcome:String(data.get('outcome')??''),
        reason:String(data.get('reason')??''),reference:String(data.get('reference')??''),reviewed:data.get('reviewed')==='on',
      }});
      form.reset();setSuccess('Internal follow-up recorded. No notice or handoff was sent or approved.');
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the review.');}
  }
  return <details style={panel}>
    <summary>{label} · {String(item.data.sku)} · {item.title}</summary>
    <p>Original pickup deadline: {due??'Evidence missing'} UTC</p>
    <p>Recorded notice: {notice??'Evidence missing'} UTC · {String(item.data.noticeReference??'No reference')}</p>
    {complete&&<p>Actual handoff: {String(item.data.handoffOn??'Evidence missing')} UTC · {String(item.data.handoffReference??'No reference')}</p>}
    {item.status==='picked_up'&&<ConsignmentPhysicalHandback key={item.id} tenantId={tenantId} stockId={item.id} canEdit={canEdit}/>}
    {latest&&!complete&&<p>Next internal check: {String(latest.data.nextCheckOn)} UTC · {outcome[String(latest.data.outcome)]}</p>}
    <button type="button" style={buttonStyles.secondary} onClick={()=>onOpen(item.id)}>Open original custody record</button>
    {!complete&&valid&&<form aria-label={'Review pickup '+String(item.data.sku)} style={panel} onSubmit={save}>
      <label>Next internal check (UTC) <input name="next" type="date" min={today} max={maxDate} required/></label>
      <label>Internal outcome <select name="outcome" defaultValue="" required><option value="">Choose review outcome</option>
        {Object.entries(outcome).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Internal review reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>Review reason <textarea name="reason" minLength={8} maxLength={240} required/></label>
      <label><input name="reviewed" type="checkbox" required/> I reviewed the original deadline. This is an internal follow-up only.</label>
      <button style={buttonStyles.primary} disabled={!canEdit}>Record internal follow-up</button>
    </form>}
    {error&&<p role="alert">{error}</p>}
    {success&&<p role="status">{success}</p>}
    {reviews.length>0&&<details aria-label="Pickup follow-up history">
      <summary>Pickup follow-up history</summary>
      {reviews.map(record=><section key={record.id} style={panel}>
        <strong>{String(record.data.reference)} · {outcome[String(record.data.outcome)]}</strong>
        <span>Reviewed {String(record.data.reviewedOn)} UTC · Next check {String(record.data.nextCheckOn)} UTC</span>
        <span>{String(record.data.reason)}</span>
      </section>)}
    </details>}
  </details>;
}
export default function ConsignmentPickupDesk({tenantId,ops,canEdit,onOpen}:{
  tenantId:string;
  ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;onOpen:(id:string)=>void;
}){
  const today=new Date().toISOString().slice(0,10),maxDate=new Date(Date.now()+90*86_400_000).toISOString().slice(0,10);
  const [view,setView]=useState('active');
  const [page,setPage]=useState(0);
  const queue=ops.records.filter(row=>row.kind==='stock_item'&&(view==='active'?row.status==='withdrawn':['picked_up','donated'].includes(row.status)))
    .sort((a,b)=>String(view==='active'?a.data.pickupDueOn:b.data.handoffOn).localeCompare(String(view==='active'?b.data.pickupDueOn:a.data.handoffOn))||a.id.localeCompare(b.id));
  const reviews=ops.records.filter(row=>row.kind==='pickup_queue_review');
  return <section aria-label="Internal pickup queue" style={panel}>
    <h2>Internal pickup queue</h2>
    <ConsignmentPickupWindow tenantId={tenantId} canEdit={canEdit}/>
    <p>Original deadlines are recorded UTC dates. An overdue item does not change ownership or authorize donation. No notice is sent from this queue.</p>
    <label>Pickup queue view <select value={view} onChange={event=>{setView(event.target.value);setPage(0);}}>
      <option value="active">Outstanding pickups</option><option value="completed">Recorded handoffs</option>
    </select></label>
    {!queue.length&&<p>No custody records in this view.</p>}
    {queue.slice(page*25,(page+1)*25).map(item=><QueueAction key={item.id} tenantId={tenantId}
      item={item} today={today} maxDate={maxDate} ops={ops} canEdit={canEdit} onOpen={onOpen}
      reviews={reviews.filter(row=>row.data.stockId===item.id).sort((a,b)=>Number(b.data.reviewNumber)-Number(a.data.reviewNumber))}/>)}
    <div>
      {page>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>setPage(n=>n-1)}>Previous queue items</button>}{' '}
      {(page+1)*25<queue.length&&<button type="button" style={buttonStyles.secondary} onClick={()=>setPage(n=>n+1)}>Next queue items</button>}
    </div>
  </section>;
}
