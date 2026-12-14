'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';

const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
type CountLine={id:string;sku:string;title:string;version:number;observation:string};
export default function ConsignmentDiscrepancyReview({count,line,ops,canEdit,initiallyOpen}:{
  count:IndustryRecord;line:CountLine;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;initiallyOpen?:boolean;
}){
  const [error,setError]=useState('');
  if(line.observation!=='missing')return null;
  const current=ops.records.find(row=>row.kind==='stock_item'&&row.id===line.id);
  const saved=ops.records.find(row=>row.kind==='cycle_discrepancy_review'&&row.data.countId===count.id&&row.data.stockId===line.id);
  if(saved)return <details style={panel} open={initiallyOpen||undefined}>
    <summary>{saved.data.outcome==='located'?'Independent recount: located':'Independent recount: still missing, stock-control review needed'}</summary>
    <p>Evidence {String(saved.data.reference)} · {String(saved.data.reason)}</p>
    <p>Reviewer account {String(saved.data.reviewerId)} · Review {saved.id}</p>
    <p>No inventory or balances changed.</p>
  </details>;
  if(count.data.sealedByMe!==false)return <p>A different manager must independently review this missing item.</p>;
  if(current?.status!=='on_floor'||current.version!==line.version||current.data.sku!==line.sku)
    return <p>Stock changed since this count. Run a fresh count before recording a conclusion.</p>;
  async function review(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');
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
      <button style={buttonStyles.primary} disabled={!canEdit}>Save independent recount</button>
    </form>
  </details>;
}
