'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const pane={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const retainedReasons={condition_unresolved:'Condition still unresolved',tag_unverified:'Exact tag still unverified',
  item_not_found:'Item still not located',insufficient_evidence:'Insufficient physical evidence'};
const issues={damaged:'Previously damaged',tag_mismatch:'Previously mismatched tag',not_located:'Previously not located',condition_review:'Present at handoff, but condition was not approved'};
export default function ConsignmentIntakeFloorResolution({ops,review,canEdit,line}:{
  ops:ReturnType<typeof useIndustryRecords>;review:IndustryRecord;canEdit:boolean;line:{id:string;sku:string;result?:string};
}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const decisions=ops.records.filter(row=>row.kind==='intake_floor_resolution'&&row.tenantId===review.tenantId&&
    row.data.handoffId===review.id&&row.data.stockId===line.id);
  const existing=decisions.find(row=>row.data.decision!=='retain_received');
  const retained=decisions.filter(row=>row.data.decision==='retain_received');
  const original=ops.records.find(row=>row.kind==='stock_item'&&row.id===line.id&&row.data.sku===line.sku);
  const item=original?.status==='received'?original:null;
  const finding=line.result==='present'&&(original?.data.batchCondition==='needs_review'||existing?.data.expectedFinding==='condition_review')?'condition_review':line.result;
  if(!finding||!Object.hasOwn(issues,finding))return null;
  const issue=issues[finding as keyof typeof issues];
  async function save(e:FormEvent<HTMLFormElement>,keep=false){
    e.preventDefault();if(!item||!canEdit||busy||existing||ops.working||ops.refreshRequired||
      (keep&&retained.some(row=>row.data.stockVersion===item.version)))return;
    setBusy(true);setError('');
    const form=new FormData(e.currentTarget);
    try{
      await ops.create({kind:'intake_floor_resolution',title:'Reviewed floor release after intake discrepancy',data:{
        handoffId:review.id,handoffVersion:review.version,stockId:item.id,stockVersion:item.version,expectedFinding:String(finding),
        reference:String(form.get('reference')??''),reason:String(form.get('reason')??''),verified:form.get('verified')==='on',
        ...(keep?{decision:'retain_received',retainedReason:String(form.get('retainedReason')??'')}:{})
      }});
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'The exact original item could not be verified.');}
    finally{setBusy(false);}
  }
  const retainedHistory=retained.length>0&&<ul>{retained.map(entry=><li key={entry.id}>
    Left in receiving · {retainedReasons[String(entry.data.retainedReason) as keyof typeof retainedReasons]??'Evidence retained'} · {String(entry.data.reference)} · {String(entry.data.recordedOn)} UTC
  </li>)}</ul>;
  if(existing)return <>{retainedHistory}<p>Floor release recorded for {line.sku} · {String(existing.data.reference)} · {String(existing.data.recordedOn)} UTC.</p></>;
  if(!item)return <>{retainedHistory}<p>Original {line.sku} is no longer at the received stage. Verify its existing custody history; nothing can be moved here.</p></>;
  return <details style={pane}>
    <summary>{finding==='condition_review'?'Review condition of':'Resolve'} {line.sku} for the floor</summary>
    <p>{issue}. Inspect the item's physical condition and confirm it is shelf-ready with the same original tag. This does not replace the tag, change the price or affect balances.</p>
    {retainedHistory}
    {error&&<p role="alert">{error}</p>}
    {canEdit&&!retained.some(row=>row.data.stockVersion===item.version)&&<details style={pane}>
      <summary>Record review and leave in receiving</summary>
      <p>This preserves the original finding and records why the item is not ready. No stock, price, balance, or location is changed.</p>
      <form aria-label={'Retain intake tag '+line.sku} style={pane} onSubmit={e=>void save(e,true)}>
        <label>Why keep it in receiving? <select name="retainedReason" defaultValue="" required>
          <option value="">Choose an observed reason</option>
          {Object.entries(retainedReasons).map(([value,text])=><option key={value} value={value}>{text}</option>)}
        </select></label>
        <label>Retention evidence reference <input name="reference" minLength={3} maxLength={80} required/></label>
        <label>What was checked <textarea name="reason" minLength={10} maxLength={160} required/></label>
        <label><input type="checkbox" name="verified" required/> I reviewed this exact original intake evidence. Do not enter contact details.</label>
        <button style={buttonStyles.secondary} disabled={busy||ops.working||ops.refreshRequired}>Record evidence and keep in receiving</button>
      </form>
    </details>}
    <form aria-label={'Resolve intake tag '+line.sku} style={pane} onSubmit={e=>void save(e)}>
      <label>Floor resolution reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>What was physically verified <textarea name="reason" minLength={10} maxLength={160} required/></label>
      <label><input type="checkbox" name="verified" required/> The exact original item and tag are present, matched and ready for the floor.</label>
      <button style={buttonStyles.primary} disabled={!canEdit||busy}>Seal finding and place on floor</button>
    </form>
  </details>;
}
