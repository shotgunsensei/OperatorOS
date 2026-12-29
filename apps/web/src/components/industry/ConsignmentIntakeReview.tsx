'use client';
import {useId,useRef,useState,type FormEvent,type RefObject} from 'react';
import {findHandoffTag,nextMatchedIntakeStock} from './consignment-handoff-tag';
import {buttonStyles} from '@/lib/design-tokens';
import ConsignmentIntakeFloorBatch from './ConsignmentIntakeFloorBatch';
import ConsignmentIntakeResolutionCohort from './ConsignmentIntakeResolutionCohort';
import ConsignmentIntakeFloorResolution from './ConsignmentIntakeFloorResolution';
import type {useIndustryRecords} from './useIndustryRecords';
type Ops=ReturnType<typeof useIndustryRecords>;
type Line={id:string;sku:string;result?:string};
const outcomes={present:'Present and matched',damaged:'Damaged',tag_mismatch:'Tag does not match',not_located:'Not located'};
function lines(raw:unknown):Line[]{
  if(typeof raw!=='string')return [];
  try{const rows=JSON.parse(raw);return Array.isArray(rows)&&rows.length<=8?rows:[];}catch{return [];}
}

function HandoffTagScanner({original,form,disabled,onFinding}:{original:Line[];form:RefObject<HTMLFormElement|null>;disabled:boolean;onFinding:(form:HTMLFormElement)=>void}){
 const [value,setValue]=useState(''),[message,setMessage]=useState(''),[pin,setPin]=useState<Line|null>(null);
 const input=useRef<HTMLInputElement>(null);
 function select(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(disabled)return;setPin(null);
  const result=findHandoffTag(original,value);
  if(result.status==='missing'){setMessage('No exact tag in this received batch. Check the original item.');return;}
  if(result.status==='ambiguous'){setMessage('This tag is ambiguous in the original batch. Review the physical evidence.');return;}
  if(result.status!=='unique')return;
  const field=form.current?.elements.namedItem(result.id);
  if(!(field instanceof HTMLSelectElement)||field.disabled){setMessage('The original finding is no longer available. Refresh the batch.');return;}
  field.focus();setValue('');setPin(original.find(line=>line.id===result.id)??null);setMessage('Original tag found. Choose the observed finding; the scan did not mark it present.');
 }
 function quickFinding(result:'present'|'damaged'|'tag_mismatch'){
  if(disabled||!pin)return;
  const current=form.current,field=current?.elements.namedItem(pin.id),match=findHandoffTag(original,pin.sku);
  if(!current||match.status!=='unique'||match.id!==pin.id||!(field instanceof HTMLSelectElement)||field.disabled){setPin(null);setMessage('Original finding changed. Scan the current item again.');return;}
  if(field.value){field.focus();setPin(null);setMessage('This item already has a finding. Review or change it explicitly in its original field.');return;}
  // A deliberate observation changes only the exact selected local draft field.
  field.value=result;onFinding(current);setMessage(pin.sku+': '+outcomes[result]+'. Draft only; seal the complete reviewed handoff separately.');setPin(null);input.current?.focus();
 }
 return <form onSubmit={select} aria-label="Scan a received batch tag" style={{display:'grid',gap:8,minWidth:0}}>
  <label>Scan an original handoff tag <input ref={input} value={value} required maxLength={48} autoComplete="off" autoCorrect="off"
    autoCapitalize="none" spellCheck={false} enterKeyHint="search" disabled={disabled}
    onChange={e=>{setValue(e.target.value);setMessage('');setPin(null);}} style={{maxWidth:'100%'}}/></label>
  <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
   <button type="submit" style={buttonStyles.secondary} disabled={disabled||!value.trim()}>Find original finding</button>
   <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={()=>{setValue('');setMessage('');setPin(null);input.current?.focus();}}>Ready for next handoff tag</button>
  </div>
  {pin&&<section aria-label="Physical observation shortcuts" style={{display:'grid',gap:8,minWidth:0,border:'1px solid #8795a8',padding:10,borderRadius:10,overflowWrap:'anywhere'}}><strong>Observed item: {pin.sku}</strong><small>Choose only what you physically observed. The scan itself did not select any outcome.</small><div style={{display:'flex',flexWrap:'wrap',gap:8}}>{(['present','damaged','tag_mismatch'] as const).map(result=><button type="button" key={result} style={{...buttonStyles.secondary,minHeight:44}} disabled={disabled} onClick={()=>quickFinding(result)}>{outcomes[result]}</button>)}</div></section>}
  {message&&<p role="status">{message}</p>}
 </form>;
}

export default function ConsignmentIntakeReview({ops,batch,canEdit,onOpenMatched}:{
  ops:Ops;batch:Ops['records'][number];canEdit:boolean;
  onOpenMatched?:(batch:Ops['records'][number],review:Ops['records'][number],exact:Ops['records'][number])=>void;
}){
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[cohortBusy,setCohortBusy]=useState(false);
  const [progress,setProgress]=useState<{key:string;count:number}|null>(null);
  const handoffForm=useRef<HTMLFormElement>(null),submitting=useRef(false),nextHint=useId();
  const original=lines(batch.data.receiptRows),review=ops.records.find(row=>row.kind==='intake_review'&&row.data.batchId===batch.id);
  const stock=original.map(line=>ops.records.find(row=>row.id===line.id&&row.kind==='stock_item'&&row.status==='received'&&row.data.batchIntakeId===batch.id&&row.data.sku===line.sku));
  const actionable=original.length>0&&stock.every(Boolean)&&original.length===batch.data.itemCount;
  // Draft findings belong only to the exact observed revisions, never to a refreshed version.
  const draftKey=JSON.stringify([batch.tenantId,batch.id,batch.version,stock.map(item=>item?{id:item.id,version:item.version}:null)]);
  const checkedCount=progress?.key===draftKey?progress.count:0;
  function countFindings(form:HTMLFormElement){
    const data=new FormData(form);
    const count=original.filter(line=>{
      const value=data.get(line.id);
      return typeof value==='string'&&Object.prototype.hasOwnProperty.call(outcomes,value);
    }).length;
    setProgress({key:draftKey,count});
  }
  function focusNextFinding(){
    const form=handoffForm.current;
    if(!form||!canEdit||busy||!actionable)return;
    const next=original.map(line=>form.elements.namedItem(line.id))
      .find(field=>field instanceof HTMLSelectElement&&!field.disabled&&!field.value);
    if(next instanceof HTMLSelectElement){next.focus();return;}
    const reference=form.elements.namedItem('reference');
    if(reference instanceof HTMLInputElement)reference.focus();
  }
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(!canEdit||busy||submitting.current||ops.refreshRequired||!actionable)return;
    submitting.current=true;setBusy(true);setError('');
    const data=new FormData(event.currentTarget);
    const observed=original.map((row,index)=>({id:row.id,version:stock[index]!.version,result:data.get(row.id)}));
    try{
      await ops.create({kind:'intake_review',title:'Reviewed intake handoff',data:{batchId:batch.id,batchVersion:batch.version,
        reference:String(data.get('reference')??''),observationsA:JSON.stringify(observed.slice(0,4)),
        observationsB:JSON.stringify(observed.slice(4)),verified:data.get('verified')==='on'}});
      ops.reload();
    }catch(err){setError(err instanceof Error?err.message:'Could not seal the review. Refresh before retrying.');}
    finally{submitting.current=false;setBusy(false);}
  }
  const next=review?nextMatchedIntakeStock(batch.tenantId,batch.id,batch.version,review.id,review.version,ops.records):null;
  if(review)return <section aria-label="Sealed intake handoff" style={{overflowWrap:'anywhere'}}>
    <h4>Sealed intake handoff</h4><p>{String(review.data.reference)} · {String(review.data.discrepancies)} discrepancies</p>
    {onOpenMatched&&canEdit&&<section aria-label="Continue matched intake">
      <p>Open the first unchanged received item with a recorded matching handoff and no recorded bin. This does not mark it tagged or place it on the floor.</p>
      {next?<button type="button" style={buttonStyles.secondary} disabled={ops.loading||ops.working||ops.refreshRequired}
        onClick={()=>onOpenMatched(batch,review,next)}>Open next matched item: {String(next.data.sku)}</button>:
        <p>No exact unchanged matched item without a bin is available. Use the original findings for exceptions.</p>}
    </section>}
    {canEdit&&<ConsignmentIntakeFloorBatch key={batch.tenantId+':'+batch.id+':'+review.id} batch={batch} review={review} records={ops.records} disabled={cohortBusy||ops.loading||ops.working||ops.refreshRequired} onReload={ops.reload}/>}
    <ConsignmentIntakeResolutionCohort key={batch.id+':'+review.id} batch={batch} review={review} records={ops.records} canEdit={canEdit&&!ops.loading&&!ops.working&&!ops.refreshRequired} onRecorded={ops.reload} onBusy={setCohortBusy}/>
    <ul>{lines(review.data.recordedRows).map(row=><li key={row.id}>{row.sku}: {outcomes[row.result as keyof typeof outcomes]??'Unclassified'}
      <ConsignmentIntakeFloorResolution ops={ops} review={review} canEdit={canEdit&&!cohortBusy} line={row}/>
    </li>)}</ul>
  </section>;
  return <details style={{overflowWrap:'anywhere'}}>
    <summary>Review physical intake handoff</summary>
    <p>Compare every original tag with its physical item before putting stock on the floor. This records exceptions only; it does not move stock or change balances.</p>
    {!actionable?<p role="status">One or more original items are no longer available in the received stage. No review can be sealed here.</p>:
    <div key={draftKey} style={{display:'grid',gap:12,minWidth:0}}>
    <HandoffTagScanner original={original} form={handoffForm} disabled={busy||!canEdit} onFinding={countFindings}/>
    <form ref={handoffForm} aria-label="Review physical intake handoff" onSubmit={submit}
      onChange={e=>countFindings(e.currentTarget)} style={{display:'grid',gap:12,minWidth:0}}>
      <button type="button" style={buttonStyles.secondary} disabled={busy||!canEdit} onClick={focusNextFinding}
        aria-describedby={nextHint}>Next unchecked tag</button>
      <p id={nextHint}>Jumps to the first tag without a finding, then to the evidence reference. Nothing is marked or saved.</p>
      <p aria-live="polite">{checkedCount} of {original.length} findings selected. {checkedCount===original.length?
        'Confirm the evidence reference before sealing.':'Only findings you select count; scanning a tag just opens it.'}</p>
      {original.map(line=><label key={line.id}>{line.sku}<select name={line.id} defaultValue="" required style={{width:'100%'}}>
        <option value="">Choose physical finding</option>{Object.entries(outcomes).map(([value,text])=><option key={value} value={value}>{text}</option>)}
      </select></label>)}
      <label>Handoff evidence reference <input name="reference" required minLength={3} maxLength={80} style={{maxWidth:'100%'}}/></label>
      <label><input name="verified" type="checkbox" required/> I checked every original tag and recorded the actual findings.</label>
      {error&&<p role="alert">{error}</p>}
      <button style={buttonStyles.primary} disabled={busy}>Seal intake handoff</button>
    </form></div>}
  </details>;
}
