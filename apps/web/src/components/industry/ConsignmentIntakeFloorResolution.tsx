'use client';
import {useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
const pane={...cardStyle,display:'grid',gap:space.sm,padding:space.sm,minWidth:0,overflowWrap:'anywhere' as const};
const issues={damaged:'Previously damaged',tag_mismatch:'Previously mismatched tag',not_located:'Previously not located'};
export default function ConsignmentIntakeFloorResolution({ops,review,canEdit,line}:{
  ops:ReturnType<typeof useIndustryRecords>;review:IndustryRecord;canEdit:boolean;line:{id:string;sku:string;result?:string};
}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const existing=ops.records.find(row=>row.kind==='intake_floor_resolution'&&row.data.handoffId===review.id&&row.data.stockId===line.id);
  const item=ops.records.find(row=>row.kind==='stock_item'&&row.id===line.id&&row.status==='received'&&row.data.sku===line.sku);
  if(!line.result||!Object.hasOwn(issues,line.result))return null;
  const issue=issues[line.result as keyof typeof issues];
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault();if(!item||!canEdit||busy||existing)return;
    setBusy(true);setError('');
    const form=new FormData(e.currentTarget);
    try{
      await ops.create({kind:'intake_floor_resolution',title:'Reviewed floor release after intake discrepancy',data:{
        handoffId:review.id,handoffVersion:review.version,stockId:item.id,stockVersion:item.version,expectedFinding:String(line.result),
        reference:String(form.get('reference')??''),reason:String(form.get('reason')??''),verified:form.get('verified')==='on',
      }});
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'The exact original item could not be verified.');}
    finally{setBusy(false);}
  }
  if(existing)return <p>Floor release recorded for {line.sku} · {String(existing.data.reference)} · {String(existing.data.recordedOn)} UTC.</p>;
  if(!item)return <p>Original {line.sku} is no longer at the received stage. Verify its existing custody history; nothing can be moved here.</p>;
  return <details style={pane}>
    <summary>Resolve {line.sku} for the floor</summary>
    <p>{issue}. Confirm the actual item is shelf-ready with the same original tag. This does not replace the tag, change the price or affect balances.</p>
    <form aria-label={'Resolve intake tag '+line.sku} style={pane} onSubmit={save}>
      <label>Floor resolution reference <input name="reference" minLength={3} maxLength={80} required/></label>
      <label>What was physically verified <textarea name="reason" minLength={10} maxLength={160} required/></label>
      <label><input type="checkbox" name="verified" required/> The exact original item and tag are present, matched and ready for the floor.</label>
      {error&&<p role="alert">{error}</p>}
      <button style={buttonStyles.primary} disabled={!canEdit||busy}>Seal finding and place on floor</button>
    </form>
  </details>;
}
