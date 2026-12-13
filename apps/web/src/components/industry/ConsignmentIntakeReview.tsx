'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles} from '@/lib/design-tokens';
import ConsignmentIntakeFloorResolution from './ConsignmentIntakeFloorResolution';
import type {useIndustryRecords} from './useIndustryRecords';
type Ops=ReturnType<typeof useIndustryRecords>;
type Line={id:string;sku:string;result?:string};
const outcomes={present:'Present and matched',damaged:'Damaged',tag_mismatch:'Tag does not match',not_located:'Not located'};
function lines(raw:unknown):Line[]{
  if(typeof raw!=='string')return [];
  try{const rows=JSON.parse(raw);return Array.isArray(rows)&&rows.length<=8?rows:[];}catch{return [];}
}
export default function ConsignmentIntakeReview({ops,batch,canEdit}:{
  ops:Ops;batch:Ops['records'][number];canEdit:boolean;
}){
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const original=lines(batch.data.receiptRows),review=ops.records.find(row=>row.kind==='intake_review'&&row.data.batchId===batch.id);
  const stock=original.map(line=>ops.records.find(row=>row.id===line.id&&row.kind==='stock_item'&&row.status==='received'&&row.data.batchIntakeId===batch.id&&row.data.sku===line.sku));
  const actionable=original.length>0&&stock.every(Boolean)&&original.length===batch.data.itemCount;
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!canEdit||busy||!actionable)return;
    setBusy(true);setError('');
    const data=new FormData(event.currentTarget);
    const observed=original.map((row,index)=>({id:row.id,version:stock[index]!.version,result:data.get(row.id)}));
    try{
      await ops.create({kind:'intake_review',title:'Reviewed intake handoff',data:{batchId:batch.id,batchVersion:batch.version,
        reference:String(data.get('reference')??''),observationsA:JSON.stringify(observed.slice(0,4)),
        observationsB:JSON.stringify(observed.slice(4)),verified:data.get('verified')==='on'}});
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not seal the review. Refresh before retrying.');}
    finally{setBusy(false);}
  }
  if(review)return <section aria-label="Sealed intake handoff" style={{overflowWrap:'anywhere'}}>
    <h4>Sealed intake handoff</h4><p>{String(review.data.reference)} · {String(review.data.discrepancies)} discrepancies</p>
    <ul>{lines(review.data.recordedRows).map(row=><li key={row.id}>{row.sku}: {outcomes[row.result as keyof typeof outcomes]??'Unclassified'}
      <ConsignmentIntakeFloorResolution ops={ops} review={review} canEdit={canEdit} line={row}/>
    </li>)}</ul>
  </section>;
  return <details style={{overflowWrap:'anywhere'}}>
    <summary>Review physical intake handoff</summary>
    <p>Compare every original tag with its physical item before putting stock on the floor. This records exceptions only; it does not move stock or change balances.</p>
    {!actionable?<p role="status">One or more original items are no longer available in the received stage. No review can be sealed here.</p>:
    <form aria-label="Review physical intake handoff" onSubmit={submit} style={{display:'grid',gap:12,minWidth:0}}>
      {original.map(line=><label key={line.id}>{line.sku}<select name={line.id} defaultValue="" required style={{width:'100%'}}>
        <option value="">Choose physical finding</option>{Object.entries(outcomes).map(([value,text])=><option key={value} value={value}>{text}</option>)}
      </select></label>)}
      <label>Handoff evidence reference <input name="reference" required minLength={3} maxLength={80} style={{maxWidth:'100%'}}/></label>
      <label><input name="verified" type="checkbox" required/> I checked every original tag and recorded the actual findings.</label>
      {error&&<p role="alert">{error}</p>}
      <button style={buttonStyles.primary} disabled={busy}>Seal intake handoff</button>
    </form>}
  </details>;
}
