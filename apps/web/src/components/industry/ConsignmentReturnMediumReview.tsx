'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const panel={...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const outcomes={unresolved:'Medium unresolved',external_cash:'Outside cash documented',external_card:'Outside card refund documented',
  documented_external_store_credit:'Outside store credit already documented'};
export default function ConsignmentReturnMediumReview({item,ops,canEdit}:{
  item:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;
}){
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const history=ops.records.filter(row=>row.kind==='return_medium_review'&&row.data.returnId===item.id);
  const initial=history.find(row=>row.data.priorReviewId===null),followup=initial&&history.find(row=>row.data.priorReviewId===initial.id);
  const pending=!history.length||(history.length===1&&initial?.data.medium==='unresolved');
  async function record(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!pending||!canEdit||busy)return;
    const f=new FormData(e.currentTarget);
    setBusy(true);setError('');
    try{
      await ops.create({kind:'return_medium_review',title:'Reviewed original refund medium',data:{
        returnId:item.id,returnVersion:item.version,cents:Number(item.data.refundedItemCents),
        refundReference:String(item.data.refundReference),medium:String(f.get('medium')??''),priorReviewId:initial?.id??null,
        evidenceReference:String(f.get('evidence')??''),reason:String(f.get('reason')??''),reviewed:f.get('verified')==='on',
      }});
      ops.reload();
    }catch(e){setError(e instanceof Error?e.message:'Could not verify the original return evidence.');}
    finally{setBusy(false);}
  }
  return <section aria-label="Original refund medium evidence" style={panel}>
    <h4>Original refund medium evidence</h4>
    <p>A different manager records what the original outside evidence shows. This cannot issue or redeem credit or send money.</p>
    {history.length>0&&<ul>{[initial,followup].filter((row):row is IndustryRecord=>!!row).map(row=><li key={row.id}>
      {outcomes[row.data.medium as keyof typeof outcomes]} · {String(row.data.evidenceReference)} · {String(row.data.recordedOn)} UTC
    </li>)}</ul>}
    {pending&&canEdit&&<form aria-label="Review original refund medium" style={panel} onSubmit={record}>
      <label>Observed refund medium <select name="medium" required defaultValue="">
        <option value="">Choose the documented outcome</option>
        {Object.entries(outcomes).filter(([key])=>!initial||key!=='unresolved').map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Independent evidence reference <input name="evidence" required minLength={3} maxLength={80}/></label>
      <label>Evidence review note <textarea name="reason" required minLength={10} maxLength={160}/></label>
      <label><input name="verified" type="checkbox" required/> I reviewed the original evidence for this exact outside refund. This records evidence only.</label>
      <button style={buttonStyles.primary} disabled={busy}>{initial?'Seal follow-up evidence':'Seal refund medium evidence'}</button>
    </form>}
    {!!history.length&&!initial&&<p>No intact evidence chain is available.</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
