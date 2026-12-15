'use client';
import {useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import type {useIndustryRecords} from './useIndustryRecords';
import {buildIntakeIssueAgenda} from './consignment-intake-issue-agenda';
import ConsignmentIntakeFloorResolution from './ConsignmentIntakeFloorResolution';
const labels={damaged:'Damaged at handoff',tag_mismatch:'Tag mismatch',not_located:'Not located',condition_review:'Condition review needed'};
const limit=25;
export default function ConsignmentIntakeIssueAgenda({tenantId,ops,canEdit}:{
 tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;
}){
 const [selected,setSelected]=useState(''),[offset,setOffset]=useState(0),[filter,setFilter]=useState('all');
 const scoped=ops.canManage&&!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===tenantId;
 const {issues,withheld}=scoped?buildIntakeIssueAgenda(tenantId,ops.records):{issues:[],withheld:0};
 const visible=issues.filter(issue=>filter==='all'||issue.retained===(filter==='retained'));
 const exact=visible.find(issue=>issue.key===selected);
 const start=Math.min(offset,Math.max(0,(Math.ceil(visible.length/limit)-1)*limit));
 return <details>
   <summary>Review open receiving issues</summary>
   <section aria-label="Receiving issue agenda" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
   <p>Open a current physical issue across signed batch handoffs. This does not change receiving or floor stock until the existing review is explicitly confirmed.</p>
   {!scoped?<p role="status">Refresh or reselect the shop before opening a receiving issue.</p>:<>
     <label>Receiving issue status <select value={filter} onChange={event=>{setFilter(event.target.value);setOffset(0);setSelected('');}}>
       <option value="all">All actionable issues</option>
       <option value="new">Not yet retained at this revision</option>
       <option value="retained">Previously retained at this revision</option>
     </select></label>
     {withheld>0&&<p>{withheld} original evidence entr{withheld===1?'y':'ies'} withheld: sources or current stock did not match.</p>}
     {!visible.length&&<p>No exact actionable receiving issues in this view.</p>}
     <ul aria-label="Current receiving issues">{visible.slice(start,start+limit).map(issue=><li key={issue.key}>
       <p>{issue.line.sku} · {labels[issue.finding]} · Batch {String(issue.batch.data.reference??'Original receipt')}
       {issue.retained?' · Retained in receiving':''}</p>
       <button type="button" style={buttonStyles.secondary} disabled={!canEdit||ops.working}
         onClick={()=>{if(getActiveTenantId()===tenantId)setSelected(issue.key);}}>Open exact receiving issue {issue.line.sku}</button>
     </li>)}</ul>
     {start>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setOffset(start-limit);setSelected('');}}>Previous receiving issues</button>}
     {start+limit<visible.length&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setOffset(start+limit);setSelected('');}}>More receiving issues</button>}
     {selected&&!exact&&<p role="status">The selected source is no longer current in this view. Review the remaining issues.</p>}
     {exact&&<section aria-label={'Exact original receiving issue '+exact.line.sku}>
       <p>Original handoff {String(exact.review.data.reference??exact.review.id)} · Current stock version {exact.stock.version}</p>
       <ConsignmentIntakeFloorResolution key={exact.key} ops={ops} review={exact.review} canEdit={canEdit} line={exact.line}/>
     </section>}
   </>}
   </section>
 </details>;
}
