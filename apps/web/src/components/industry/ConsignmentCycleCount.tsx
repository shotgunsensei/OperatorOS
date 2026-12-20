'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import ConsignmentDiscrepancyReview,{recountSaveIssue,recoverySaveIssue} from './ConsignmentDiscrepancyReview';
import {findHandoffTag} from './consignment-handoff-tag';
import {getActiveTenantId} from '@/lib/auth';
import {matchConsignmentTag} from './consignment-label';
import {type IndustryRecord,useIndustryRecords} from './useIndustryRecords';

type Observation='seen'|'missing';
type Selection={item:IndustryRecord;observation?:Observation};
const countLimit=12;
// Match parseConsignmentCycleCount; the server remains authoritative and
// retains uniqueness and exact-stock checks.
const countReference=/^[A-Z0-9][A-Z0-9_.:/-]{2,79}$/;
const countReferenceHelp='Start with a letter or number. Use 3–80 letters, numbers, or these marks: - _ . : /. Use a hyphen instead of a space.';
const recordedBin=(item:IndustryRecord)=>typeof item.data.binCode==='string'?item.data.binCode.trim():'';
const panel={...cardStyle,padding:space.md,display:'grid',gap:space.sm};
type SavedLine={id:string;sku:string;title:string;version:number;observation:Observation};
function savedLines(value:unknown):SavedLine[]{
  if(typeof value!=='string')return [];
  try{
    const rows:unknown=JSON.parse(value);
    return Array.isArray(rows)&&rows.every((line):line is SavedLine=>line&&typeof line.id==='string'&&typeof line.sku==='string'&&
      typeof line.title==='string'&&Number.isSafeInteger(line.version)&&line.version>0&&['seen','missing'].includes(line.observation))?rows:[];
  }catch{return [];}
}
function SealedCountItems({record,ops,canEdit}:{record:IndustryRecord;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}){
 const [input,setInput]=useState(''),[query,setQuery]=useState('');
 const lines=savedLines(record.data.lines);
 const scopeReady=ops.canManage&&!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===record.tenantId;
 const tag=scopeReady&&query&&query===input.trim()?findHandoffTag(lines,query):null;
 const line=tag?.status==='unique'?lines.find(x=>x.id===tag.id&&x.observation==='missing'):undefined;
 const exact=line?ops.records.filter(x=>x.tenantId===record.tenantId&&x.kind==='stock_item'&&
   String(x.data.sku).trim().toUpperCase()===line.sku.toUpperCase()):[];
 const eligible=!!line&&exact.length===1&&exact[0].id===line.id&&exact[0].version===line.version&&exact[0].status==='on_floor';
 return <>
  {lines.some(x=>x.observation==='missing')&&<form aria-label="Find missing item in this sealed count" onSubmit={event=>{event.preventDefault();if(scopeReady)setQuery(input.trim());}}>
   <label>Scan a missing-item tag <input value={input} onChange={e=>{setInput(e.target.value);setQuery('');}} required maxLength={48}
    autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"/></label>{' '}
   <button type="submit" disabled={!scopeReady||!input.trim()}>Find exact missing item</button>{' '}
   {input&&<button type="button" onClick={()=>{setInput('');setQuery('');}}>Clear missing-item lookup</button>}
  </form>}
  {input&&<p role="status">{!scopeReady?'Refresh this workspace before checking a sealed count.':!tag?'Submit the tag to check this sealed count.':!line?'No single missing item matches in this sealed count.':
   eligible?'Exact missing item found. Verify the physical finding before recording it.':'This stock tag is stale or ambiguous. No review was opened.'}</p>}
  {input&&!scopeReady&&[recountSaveIssue,recoverySaveIssue].includes(ops.mutationError)&&<p role="alert">{ops.mutationError}</p>}
 <ul>{(input?(eligible&&line?[line]:[]):lines).map(line=><li key={line.id}>
   {line.sku} · {line.title} · {line.observation==='seen'?'Present':'Missing'}
   {line.observation==='missing'&&<ConsignmentDiscrepancyReview count={record} line={line} ops={ops} canEdit={canEdit} initiallyOpen={!!input}/>}
  </li>)}</ul>
 </>;
}
export default function ConsignmentCycleCount({ops,canEdit}:{ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean}) {
  const stock=ops.records.filter(item=>item.kind==='stock_item');
  const eligible=stock.filter(item=>item.status==='on_floor');
  const bins=[...new Set(eligible.map(recordedBin).filter(Boolean))].sort();
  const [bin,setBin]=useState('all');
  const visible=eligible.filter(item=>bin==='all'||(bin==='unassigned'?!recordedBin(item):'bin:'+recordedBin(item)===bin));
  const [selected,setSelected]=useState<Selection[]>([]);
  const [begun,setBegun]=useState(false);
  const [uncheckedOnly,setUncheckedOnly]=useState(false);
  const [reviewedBasis,setReviewedBasis]=useState('');
  const [draftReference,setDraftReference]=useState(''),[draftDiscrepancy,setDraftDiscrepancy]=useState('');
  const scanner=useRef<HTMLInputElement>(null);
  const referenceInput=useRef<HTMLInputElement>(null);
  useEffect(()=>{if(begun&&!ops.loading)scanner.current?.focus();},[begun,ops.loading]);
  const [sku,setSku]=useState('');
  const [expectedSku,setExpectedSku]=useState('');
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const missing=selected.filter(row=>row.observation==='missing').length;
  const unchecked=selected.filter(row=>!row.observation);
  function currentItem(entry:Selection){
    const tag=entry.item.data.sku;
    if(typeof tag!=='string'||!tag.trim())return undefined;
    const matches=matchConsignmentTag(stock,tag);
    const item=matches.length===1?matches[0]:undefined;
    return item?.id===entry.item.id&&item.status==='on_floor'?item:undefined;
  }
  const changed=new Map(selected.flatMap(entry=>{
    const current=currentItem(entry);
    return current&&current.version===entry.item.version&&recordedBin(current)===recordedBin(entry.item)?[]:[[entry.item.id,current] as const];
  }));
  const countRows=uncheckedOnly?selected.filter(row=>!row.observation||changed.has(row.item.id)):selected;
  const readyToReview=canEdit&&!ops.loading&&!ops.working&&!ops.error&&!ops.refreshRequired;
  const basis=JSON.stringify(selected.map(row=>[row.item.id,row.item.version,row.observation]));
  const maySeal=readyToReview&&selected.length>0&&!unchecked.length&&!changed.size;
  function updateChanged(entry:Selection,replace:boolean){
    if(!readyToReview||!changed.has(entry.item.id))return;
    const current=changed.get(entry.item.id);
    if(replace&&!current)return;
    setSelected(rows=>rows.flatMap(row=>row!==entry?[row]:replace&&current?[{item:current}]:[]));
    setReviewedBasis('');setError('');setNotice(replace?'Current tag loaded. Count it again before sealing.':'Unavailable tag removed from this unsealed count.');
    scanner.current?.focus();
  }
  const namedBin=bin.startsWith('bin:');
  const pendingBinItems=namedBin?visible.filter(item=>!selected.some(entry=>entry.item.id===item.id)):[];
  const binIssue=!namedBin?'':!visible.length?'No current items in this named bin.':
    selected.length+pendingBinItems.length>countLimit?'Adding this bin would exceed the 12-item count limit. Choose specific items instead.':
    visible.some(item=>typeof item.data.sku!=='string'||item.data.sku.trim().length>48||
      matchConsignmentTag(stock,item.data.sku).length!==1)?'This bin has missing or duplicate stock tags. Choose specific unique tags instead.':
    selected.some(entry=>visible.some(item=>item.id===entry.item.id&&(item.version!==entry.item.version||recordedBin(item)!==recordedBin(entry.item))))?
      'A selected item in this bin changed. Remove it and select the current item before adding the bin.':
    !pendingBinItems.length?'All loaded on-floor items in this bin are already selected.':'';
  function stageNamedBin(){
    if(!canEdit||begun||!namedBin||binIssue||ops.loading||ops.working||ops.error||ops.refreshRequired)return;
    setSelected([...selected,...pendingBinItems.map(item=>({item}))]);
    setError('');setExpectedSku('');setNotice(pendingBinItems.length+' item(s) added to the expected list; nothing counted yet.');
  }
  function reset(){
    setSelected([]);setBegun(false);setUncheckedOnly(false);setReviewedBasis('');setDraftReference('');setDraftDiscrepancy('');setSku('');setExpectedSku('');setNotice('');setError('');
  }
  function selectExpected(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!canEdit||begun||!expectedSku.trim())return;
    setError('');setNotice('');
    const matches=matchConsignmentTag(stock,expectedSku);
    if(matches.length!==1){
      setError(matches.length?'Duplicate tag. No item was selected.':'No loaded stock has this exact tag.');
      return;
    }
    const match=matches[0];
    if(match.status!=='on_floor'){setError('That item is not on the floor. No item was selected.');return;}
    if(!visible.some(item=>item.id===match.id)){setError('That item is outside the selected bin. No item was selected.');return;}
    if(selected.some(entry=>entry.item.id===match.id)){
      setExpectedSku('');setNotice('That tag is already selected.');return;
    }
    if(selected.length>=countLimit){setError('This spot check already has 12 selected items.');return;}
    setSelected(rows=>rows.length>=countLimit||rows.some(entry=>entry.item.id===match.id)?rows:[...rows,{item:match}]);
    setExpectedSku('');setNotice(match.title+' selected; not counted yet.');
  }
  function scan(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setNotice('');
    const matches=matchConsignmentTag(stock,sku);
    if(matches.length!==1){
      setError(matches.length===0?'Unknown tag. No item was counted.':'Duplicate tag. No item was counted.');return;
    }
    const match=matches[0];
    const entry=selected.find(row=>row.item.id===match.id);
    if(!entry){setError('That item is outside this count. No item was counted.');return;}
    if(changed.has(entry.item.id)){
      setError('Selected stock changed. Review that tag before counting it again.');return;
    }
    if(entry.observation==='seen'){setNotice('Tag already counted.');setSku('');return;}
    setSelected(rows=>rows.map(row=>row===entry?{...row,observation:'seen'}:row));
    setNotice(match.title+' counted.');setSku('');
  }
  async function seal(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setError('');setNotice('');
    const form=new FormData(event.currentTarget);
    const reference=String(form.get('reference')??'').trim().toUpperCase();
    if(!countReference.test(reference)){
      setError(countReferenceHelp);
      referenceInput.current?.focus();
      return;
    }
    if(!maySeal||reviewedBasis!==basis||form.get('reviewed')!=='on')return;
    const discrepancy=missing?String(form.get('discrepancy')??'').trim():'';
    const selection=selected.map(row=>[row.item.id,row.item.version,row.observation] as const);
    try{
      await ops.create({kind:'cycle_count',title:'Inventory cycle count',data:{
        reference,discrepancy,selection:JSON.stringify(selection),reviewed:true,
      }},saved=>{
        const lines=savedLines(saved.data.lines);
        return !!saved.id&&saved.kind==='cycle_count'&&saved.status==='recorded'&&saved.data.sealedByMe===true&&
          saved.data.reference===reference&&saved.data.discrepancy===discrepancy&&
          saved.data.expectedCount===selection.length&&saved.data.missingCount===missing&&
          saved.data.seenCount===selection.length-missing&&lines.length===selection.length&&
          new Set(lines.map(line=>line.id)).size===lines.length&&
          selection.every(([id,version,observation])=>lines.some(line=>line.id===id&&line.version===version&&line.observation===observation));
      });
      reset();setNotice('Count recorded. No inventory or balances were changed.');
    }catch(err){
      setError(err instanceof Error?err.message:'Could not confirm the count. Refresh records before retrying.');
    }
  }
  if(ops.loading)return <p role="status">Refreshing floor records…</p>;
  return <section aria-label="Inventory cycle count" style={panel}>
    <h2>Inventory cycle count</h2>
    <p>Spot-check up to 12 on-floor items. Scanning marks them present; a missing item is documented, never removed from stock automatically.</p>
    {notice&&<p role="status">{notice}</p>}
    {error&&<p role="alert">{error}</p>}
    {!begun?<fieldset>
      <legend>Expected on-floor items</legend>
      <label style={{display:'grid',gap:space.xs,maxWidth:'100%'}}>Filter expected items by bin
        <select value={bin} style={{minHeight:44,minWidth:0,maxWidth:'100%'}} onChange={event=>{setBin(event.target.value);setExpectedSku('');setError('');setNotice('');}}>
          <option value="all">All loaded bins</option>
          {bins.map(code=><option key={code} value={'bin:'+code}>{code}</option>)}
          <option value="unassigned">No bin recorded</option>
          {bin.startsWith('bin:')&&!bins.includes(bin.slice(4))&&<option value={bin}>{bin.slice(4)} (no longer loaded)</option>}
        </select>
      </label>
      <form onSubmit={selectExpected} aria-label="Select an expected item by tag" style={{display:'grid',gap:space.xs,maxWidth:'100%'}}>
        <label style={{display:'grid',gap:space.xs,minWidth:0}}>Scan a tag to select an expected item
          <input required maxLength={48} value={expectedSku} disabled={!canEdit}
            onChange={event=>setExpectedSku(event.target.value)} autoComplete="off" autoCorrect="off"
            autoCapitalize="none" spellCheck={false} enterKeyHint="next" style={{minHeight:44,minWidth:0}}/>
        </label>
        <button type="submit" style={buttonStyles.secondary} disabled={!canEdit||!expectedSku.trim()}>Select exact tag</button>
        <small>This chooses what to count. It does not mark the item present.</small>
      </form>
      {namedBin&&<div style={{display:'grid',gap:space.xs}}>
        <button type="button" style={buttonStyles.secondary}
          disabled={!canEdit||!!binIssue||ops.loading||ops.working||!!ops.error||ops.refreshRequired}
          onClick={stageNamedBin}>Add {pendingBinItems.length} unselected item(s) from this bin to count</button>
        <small>{binIssue||'Stages only loaded on-floor items in this bin. Scan or mark each item separately after starting.'}</small>
      </div>}
      <p aria-live="polite">{selected.length} of {countLimit} selected across all bins</p>
      {!eligible.length?<p>No on-floor items are available for a count.</p>:!visible.length&&<p>No loaded on-floor items match this bin.</p>}
      {visible.map(item=><label key={item.id} style={{display:'block'}}>
        <input type="checkbox" checked={selected.some(row=>row.item.id===item.id)}
          disabled={!canEdit||selected.length>=countLimit&&!selected.some(row=>row.item.id===item.id)}
          onChange={event=>{
            const mark=event.target.checked;
            setSelected(rows=>{
              if(!mark)return rows.filter(row=>row.item.id!==item.id);
              if(rows.length>=countLimit||rows.some(row=>row.item.id===item.id))return rows;
              return [...rows,{item}];
            });
          }}/>
        {String(item.data.sku)} · {item.title}
      </label>)}
      <button type="button" style={buttonStyles.primary} disabled={!canEdit||!selected.length} onClick={()=>{setBegun(true);setExpectedSku('');setNotice('');setError('');}}>Begin selected count</button>
    </fieldset>:<>
      <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!canEdit||ops.working}
        onClick={()=>{setReviewedBasis('');setNotice('');setError('');ops.reload();}}>Refresh floor records</button>
      <form onSubmit={scan}>
        <label>Scan exact count tag <input ref={scanner} maxLength={48} required value={sku} onChange={event=>setSku(event.target.value)}/></label>{' '}
        <button style={buttonStyles.secondary} disabled={!canEdit}>Count exact tag</button>
      </form>
      <label style={{display:'flex',gap:space.xs,minHeight:44,alignItems:'center'}}>
        <input type="checkbox" checked={uncheckedOnly} onChange={event=>setUncheckedOnly(event.target.checked)}/> Show unchecked items only
      </label>
      {uncheckedOnly&&!unchecked.length&&!changed.size&&<p>Every item has been checked. Turn off this filter to review or correct an observation.</p>}
      {!!changed.size&&<p role="status">Some tags changed after selection. Review only those tags; the other observations stay in this count.</p>}
      <ul>{countRows.map(entry=><li key={entry.item.id}>
        {String(entry.item.data.sku)} · {entry.item.title} · {changed.has(entry.item.id)?'Needs a fresh observation':entry.observation==='seen'?'Present':entry.observation==='missing'?'Missing':'Not checked'}{' '}
        {changed.has(entry.item.id)?<div>
          {changed.get(entry.item.id)?<button type="button" style={{...buttonStyles.secondary,minHeight:44}}
            disabled={!readyToReview} onClick={()=>updateChanged(entry,true)}>Use current tag: {entry.item.title}</button>:
            <p>This exact tag is no longer uniquely available on the floor.</p>}
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!readyToReview}
            onClick={()=>updateChanged(entry,false)}>Remove from count: {entry.item.title}</button>
        </div>:entry.observation==='seen'?<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!canEdit||ops.working}
          aria-label={'Undo present: '+entry.item.title}
          onClick={()=>{
            setSelected(rows=>rows.map(row=>row===entry?{...row,observation:undefined}:row));
            setError('');setNotice(entry.item.title+' returned to unchecked.');
            scanner.current?.focus();
          }}>Undo present</button>:<button type="button" style={buttonStyles.secondary} disabled={!canEdit}
          aria-label={(entry.observation==='missing'?'Clear missing: ':'Mark missing: ')+entry.item.title}
          onClick={()=>{setError('');setNotice('');setSelected(rows=>rows.map(row=>row===entry?{...row,observation:entry.observation==='missing'?undefined:'missing'}:row));}}>
          {entry.observation==='missing'?'Clear missing':'Mark missing'}
        </button>}
      </li>)}</ul>
      <p>Expected {selected.length} · Present {selected.filter(row=>row.observation==='seen').length} · Missing {missing}</p>
      <form onSubmit={seal} aria-label="Seal cycle count" style={{display:'grid',gap:space.sm}}>
        <label>{missing?'Correction work reference':'Count reference'} <input ref={referenceInput} name="reference" required maxLength={80}
          autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="e.g. OPENING-BIN-01"
          aria-describedby="cycle-count-reference-help" aria-invalid={error===countReferenceHelp}
          value={draftReference} onChange={event=>{setDraftReference(event.target.value);if(error===countReferenceHelp)setError('');}}/></label>
        <small id="cycle-count-reference-help">{countReferenceHelp}</small>
        {missing>0&&<label>Discrepancy or follow-up note <textarea name="discrepancy" value={draftDiscrepancy} onChange={event=>setDraftDiscrepancy(event.target.value)} minLength={5} maxLength={240} required/></label>}
        <label><input type="checkbox" name="reviewed" required checked={maySeal&&reviewedBasis===basis} disabled={!maySeal} onChange={event=>setReviewedBasis(event.target.checked?basis:'')}/> I reviewed each selected item and this does not change stock.</label>
        <div><button style={buttonStyles.primary} disabled={!maySeal||reviewedBasis!==basis}>Seal reviewed count</button>{' '}
        <button type="button" style={buttonStyles.secondary} disabled={ops.working} onClick={reset}>Discard this count</button></div>
      </form>
    </>}
    <section aria-label="Sealed cycle counts">
      <h3>Sealed cycle counts</h3>
      {ops.records.filter(record=>record.kind==='cycle_count').map(record=><details key={record.id}>
        <summary>{String(record.data.reference)} · Expected {String(record.data.expectedCount)} · Present {String(record.data.seenCount)} · Missing {String(record.data.missingCount)}</summary>
        <p>Count {record.id}</p>
        {Boolean(record.data.discrepancy)&&<p>{String(record.data.discrepancy)}</p>}
        <SealedCountItems key={record.version} record={record} ops={ops} canEdit={canEdit}/>
      </details>)}
    </section>
  </section>;
}
