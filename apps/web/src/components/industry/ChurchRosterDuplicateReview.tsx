'use client';

import { useState,type FormEvent } from 'react';
import { buttonStyles,space } from '@/lib/design-tokens';
import { getActiveTenantId } from '@/lib/auth';
import type { IndustryRecord } from './useIndustryRecords';
import { planChurchRoster } from '../../../../../packages/sdk/src/church-roster-import.js';

const path='/api/modules/church-ops/industry-operations/roster-duplicate-review';
type Evidence={id:string;version:number;name:string;team:string|null;status:string;createdAt:string;referenceCategories:string[]};
type Result={left:Evidence;right:Evidence;labelMatch:'same-import-label'|'different-import-label'|'unverified-label';
  consolidation:'blocked-no-stable-source';referenceCoverage:'selected-operational-history-only'};
const label=(row:IndustryRecord)=>row.title+' · '+String(row.data.team??'No team')+' · '+row.status+' · v'+row.version+' · '+row.id.slice(0,8);
const similar=(first:IndustryRecord,second:IndustryRecord)=>{
  if(typeof first.data.team!=='string'||typeof second.data.team!=='string')return false;
  try{return planChurchRoster([{name:first.title,team:first.data.team}],[{name:second.title,team:second.data.team}])[0].action==='existing';}
  catch{return false;}
};
const compareText={
  'same-import-label':'Same normalized name and team. This only identifies a possible duplicate label, not the same person.',
  'different-import-label':'The normalized name and team do not match under the import comparison.',
  'unverified-label':'At least one historical label could not be compared reliably.',
};
export default function ChurchRosterDuplicateReview({tenantId,roster,disabled}:{
  tenantId:string;roster:readonly IndustryRecord[];disabled:boolean;
}){
  const [leftId,setLeft]=useState(''),[rightId,setRight]=useState(''),[onlySimilar,setOnlySimilar]=useState(true);
  const [working,setWorking]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<Result|null>(null);
  const left=roster.find(row=>row.id===leftId),right=roster.find(row=>row.id===rightId);
  const options=left?roster.filter(row=>row.id!==left.id&&(!onlySimilar||similar(left,row))):[];
  const snapshot=result&&result.left.id===left?.id&&result.left.version===left?.version&&
    result.right.id===right?.id&&result.right.version===right?.version?result:null;
  async function review(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    if(!left||!right||left.id===right.id||disabled||working)return;
    setWorking(true);setResult(null);setError('');
    try{
      if(getActiveTenantId()!==tenantId)throw new Error('Select the same organization before reviewing.');
      const params=new URLSearchParams({leftId:left.id,leftVersion:String(left.version),rightId:right.id,rightVersion:String(right.version)});
      const response=await fetch(path+'?'+params,{headers:{'X-Tenant-Id':tenantId},credentials:'same-origin',cache:'no-store',redirect:'error'});
      if(getActiveTenantId()!==tenantId)throw new Error('Organization changed. Check the roster again.');
      const body=await response.json();
      if(!response.ok)throw new Error(typeof body.error==='string'?body.error:'Could not verify roster evidence.');
      if(body.left?.id!==left.id||body.left?.version!==left.version||body.right?.id!==right.id||body.right?.version!==right.version||
          body.consolidation!=='blocked-no-stable-source')throw new Error('The roster evidence no longer matches your selection.');
      setResult(body);
    }catch(e){setError(e instanceof Error?e.message:'Could not verify roster evidence.');}
    finally{setWorking(false);}
  }
  return <details style={{marginBlock:space.sm}}>
    <summary>Review possible duplicate roster entries</summary>
    <p>Compare the exact entries and known historical references. This review cannot merge, retire, or relink anyone.</p>
    {roster.length<2?<p>At least two roster entries are needed.</p>:<form aria-label="Compare roster entries" onSubmit={e=>void review(e)}
      style={{display:'grid',gap:space.sm}}>
      <label>First roster entry <select style={{width:'100%'}} required value={leftId} onChange={e=>{
        setLeft(e.target.value);setRight('');setError('');setResult(null);
      }}><option value="">Choose an entry</option>{roster.map(row=><option key={row.id} value={row.id}>{label(row)}</option>)}</select></label>
      <label><input type="checkbox" checked={onlySimilar} onChange={e=>{
        setOnlySimilar(e.target.checked);setRight('');setError('');setResult(null);
      }}/> Only show entries with the same import label</label>
      <label>Second roster entry <select style={{width:'100%'}} required value={rightId} disabled={!left} onChange={e=>{
        setRight(e.target.value);setError('');setResult(null);
      }}><option value="">Choose another entry</option>{options.map(row=><option key={row.id} value={row.id}>{label(row)}</option>)}</select></label>
      {left&&options.length===0&&<p>No other entries fit this selection. Uncheck the label filter to compare a different entry.</p>}
      <button type="submit" style={buttonStyles.secondary} disabled={disabled||working||!left||!right}>
        {working?'Checking roster evidence…':'Compare exact entries'}</button>
    </form>}
    {error&&<p role="alert">{error}</p>}
    {snapshot&&<section aria-label="Roster duplicate evidence" aria-live="polite">
      <h4>Consolidation withheld</h4>
      <p>{compareText[snapshot.labelMatch]}</p>
      <p>Current import receipts record batch counts and hashes, not a verified source-person identifier bound to each created row. Before consolidation can be enabled, each row needs a stable identifier from a verified source, tied to its immutable import receipt, and a manager must sign off on both exact versions and reference checks.</p>
      <ul>{[snapshot.left,snapshot.right].map(entry=><li key={entry.id} style={{overflowWrap:'anywhere'}}>
        <strong>{entry.name} · {entry.team??'No team'} · {entry.status}</strong>
        <p>Entry {entry.id} · v{entry.version} · Added {entry.createdAt.slice(0,10)}</p>
        <p>{entry.referenceCategories.length?'Recorded history: '+entry.referenceCategories.join(' · '):
          'No references found in the selected operational checks. This does not make the entry safe to merge.'}</p>
      </li>)}</ul>
      <p>Only existence is reported for checked operational history, including archived records. This is not a complete reference check. No records changed.</p>
    </section>}
  </details>;
}
