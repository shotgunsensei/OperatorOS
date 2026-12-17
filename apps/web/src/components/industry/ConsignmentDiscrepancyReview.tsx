'use client';
import {useState,type FormEvent} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {matchConsignmentTag} from './consignment-label';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type CountLine={id:string;sku:string;title:string;version:number;observation:string};
export default function ConsignmentDiscrepancyReview({count,line,ops,canEdit,initiallyOpen}:{
  count:IndustryRecord;line:CountLine;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;initiallyOpen?:boolean;
}){
  const [error,setError]=useState('');
  if(line.observation!=='missing')return null;
  const scopeReady=()=>ops.canManage&&!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===count.tenantId;
  const linked=ops.records.filter(row=>row.tenantId===count.tenantId&&row.kind==='cycle_discrepancy_review'&&
    row.data.countId===count.id&&row.data.stockId===line.id);
  const saved=linked.find(row=>row.data.outcome!=='located_after_recount');
  const recovery=linked.find(row=>row.data.outcome==='located_after_recount'&&row.data.originalReviewId===saved?.id);
  const exact=matchConsignmentTag(ops.records.filter(row=>row.tenantId===count.tenantId&&row.kind==='stock_item'),line.sku);
  const physicalMatch=exact.length===1&&exact[0].id===line.id&&exact[0].version===line.version&&
    exact[0].data.sku===line.sku&&exact[0].status==='on_floor';
  async function recordRecovery(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!canEdit||!scopeReady()||ops.working||recovery||!physicalMatch||saved?.data.outcome!=='still_missing'||
      saved.data.reviewedByMe!==false)return;
    const data=new FormData(event.currentTarget);
    try{
      await ops.create({kind:'cycle_discrepancy_review',title:'Physical recovery after missing count review',data:{
        countId:count.id,stockId:line.id,expectedVersion:line.version,outcome:'located_after_recount',
        originalReviewId:saved.id,originalReviewVersion:saved.version,reference:String(data.get('reference')??''),
        reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      }});
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the physical recovery.');}
  }
  if(saved)return <details style={panel} open={initiallyOpen||undefined}>
    <summary>{saved.data.outcome==='located'?'Independent recount: located':'Independent recount: still missing, stock-control review needed'}</summary>
    <p>Evidence {String(saved.data.reference)} · {String(saved.data.reason)}</p>
    <p>Reviewer account {String(saved.data.reviewerId)} · Review {saved.id}</p>
    <p>No inventory or balances changed.</p>
    {recovery?<p>Later physical recovery recorded · {String(recovery.data.reference)} · Review {recovery.id}. Original count and recount were preserved.</p>:
      saved.data.outcome==='still_missing'&&(saved.data.reviewedByMe!==false?<p>A different manager must verify a later physical recovery.</p>:
        !physicalMatch?<p>The exact original floor tag or revision changed. Start a fresh count.</p>:
        canEdit&&<details style={panel}>
          <summary>Record later physical recovery</summary>
          <form aria-label={'Confirm later recovery '+line.sku} style={panel} onSubmit={recordRecovery}>
            <label>Recovery evidence reference <input name="reference" minLength={3} maxLength={80} required/></label>
            <label>Where was the exact item found? <textarea name="reason" minLength={8} maxLength={240} required/></label>
            <label><input type="checkbox" name="reviewed" required/> I physically found the exact original tag and verified the sealed evidence. This does not change stock.</label>
            {error&&<p role="alert">{error}</p>}
            <button style={buttonStyles.primary} disabled={ops.working||ops.refreshRequired}>Seal physical recovery evidence</button>
          </form>
        </details>)}
  </details>;
  if(count.data.sealedByMe!==false)return <p>A different manager must independently review this missing item.</p>;
  if(!scopeReady())return <p>Refresh the shop workspace before recording a recount.</p>;
  if(exact.length>1)return <p>This floor tag matches more than one item. Resolve the duplicate before recording a recount.</p>;
  if(!physicalMatch)
    return <p>Stock changed since this count. Run a fresh count before recording a conclusion.</p>;
  async function review(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
    if(!canEdit||!scopeReady()||ops.working||!physicalMatch||count.data.sealedByMe!==false)return;
    const data=new FormData(event.currentTarget);
    try{
      await ops.create({kind:'cycle_discrepancy_review',title:'Independent count discrepancy review',data:{
        countId:count.id,stockId:line.id,expectedVersion:line.version,outcome:String(data.get('outcome')??''),
        reference:String(data.get('reference')??''),reason:String(data.get('reason')??''),reviewed:data.get('reviewed')==='on',
      }});
    }catch(err){setError(err instanceof Error?err.message:'Could not confirm the independent recount.');}
  }
  return <details style={panel} open={initiallyOpen||undefined}>
    <summary>Record independent recount</summary>
    <form aria-label={'Review missing item '+line.sku} style={{display:'grid',gap:space.sm}} onSubmit={review}>
      <label>Recount result <select name="outcome" defaultValue="" required>
        <option value="">Select what was verified</option><option value="located">Located during recount</option>
        <option value="still_missing">Still missing; refer for stock controls</option>
      </select></label>
      <label>Recount evidence reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>What did you verify? <textarea name="reason" minLength={8} maxLength={240} required/></label>
      <label><input type="checkbox" name="reviewed" required/> I independently recounted this item. This is evidence only, not a stock adjustment.</label>
      {error&&<p role="alert">{error}</p>}
      <button style={buttonStyles.primary} disabled={!canEdit||ops.working}>Save independent recount</button>
    </form>
  </details>;
}
