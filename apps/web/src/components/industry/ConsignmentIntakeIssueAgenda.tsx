'use client';
import {useEffect,useId,useRef,useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import {buildIntakeIssueAgenda} from './consignment-intake-issue-agenda';
import ConsignmentIntakeFloorResolution from './ConsignmentIntakeFloorResolution';
import ConsignmentIntakeResolutionCohort,{type IntakeExceptionPin} from './ConsignmentIntakeResolutionCohort';
const labels={damaged:'Damaged at handoff',tag_mismatch:'Tag mismatch',not_located:'Not located',condition_review:'Condition review needed'};
type FindingFilter='all'|keyof typeof labels;
const limit=25;
export default function ConsignmentIntakeIssueAgenda({tenantId,ops,canEdit}:{
 tenantId:string;ops:ReturnType<typeof useIndustryRecords>;canEdit:boolean;
}){
 const [selected,setSelected]=useState(''),[offset,setOffset]=useState(0),[filter,setFilter]=useState('all');
 const [tag,setTag]=useState('');
 const [scan,setScan]=useState(''),[cohortKeys,setCohortKeys]=useState<string[]>([]),[cohortError,setCohortError]=useState(''),[cohortOpened,setCohortOpened]=useState(false),[cohortBusy,setCohortBusy]=useState(false),[cohortSource,setCohortSource]=useState<{batch:IndustryRecord;review:IndustryRecord;pins:IntakeExceptionPin[]}|null>(null);
 const [batchScope,setBatchScope]=useState('');
 const [finding,setFinding]=useState<FindingFilter>('all');
 const search=useRef<HTMLInputElement>(null);
 const scanHint=useId();
 const reviewHeading=useRef<HTMLHeadingElement>(null);
 const reviewTrigger=useRef<HTMLButtonElement|null>(null);
 const returnFocus=useRef(false);
 const exactTag=tag.trim().toUpperCase();
 function filterByTag(value:string){setTag(value);setOffset(0);setSelected('');}
 const scoped=ops.canManage&&!ops.loading&&!ops.error&&!ops.refreshRequired&&getActiveTenantId()===tenantId;
 const {issues,withheld}=scoped?buildIntakeIssueAgenda(tenantId,ops.records):{issues:[],withheld:0};
 // Scope by exact immutable evidence, not a receipt reference that may be reused.
 const batchKey=(issue:(typeof issues)[number])=>JSON.stringify([tenantId,issue.batch.id,issue.batch.version]);
 const batches=new Map(issues.map(issue=>[batchKey(issue),issue.batch]));
 const visible=issues.filter(issue=>(!batchScope||batchKey(issue)===batchScope)&&(filter==='all'||issue.retained===(filter==='retained'))&&
   (finding==='all'||issue.finding===finding)&&(!exactTag||issue.line.sku.trim().toUpperCase()===exactTag));
 const cohortIssues=cohortKeys.map(key=>issues.find(issue=>issue.key===key));
 const cohortCurrent=cohortIssues.every((issue):issue is (typeof issues)[number]=>!!issue);
 const cohortFirst=cohortIssues[0];
 const cohortPins: IntakeExceptionPin[]=cohortCurrent?cohortIssues.map(issue=>({stockId:issue!.stock.id,stockVersion:issue!.stock.version,expectedFinding:issue!.finding,sku:issue!.line.sku,title:issue!.stock.title})):[];
 const cohortReady=scoped&&canEdit&&!ops.working&&!cohortBusy&&!cohortOpened&&!selected;
 function addCohortTag(){
   if(!cohortReady||cohortKeys.length>=8)return;
   const key=scan.trim().toUpperCase(),matches=issues.filter(issue=>issue.line.sku.trim().toUpperCase()===key);
   const item=matches[0],physical=ops.records.filter(r=>r.tenantId===tenantId&&['stock_item','owned_stock_item'].includes(r.kind)&&typeof r.data.sku==='string'&&r.data.sku.trim().toUpperCase()===key);
   if(!key||matches.length!==1||physical.length!==1||physical[0].id!==item.stock.id||cohortKeys.includes(item.key)||cohortFirst&&(item.batch.id!==cohortFirst.batch.id||item.batch.version!==cohortFirst.batch.version||item.review.id!==cohortFirst.review.id||item.review.version!==cohortFirst.review.version)){
     setCohortError('Scan a unique unresolved tag from the same original intake handoff. Process another intake batch separately.');return;
   }
   setCohortKeys(v=>[...v,item.key]);setScan('');setCohortError('');
 }
 const exact=visible.find(issue=>issue.key===selected);
 const selectedEvidence=exact?.key;
 useEffect(()=>{
   if(selectedEvidence)reviewHeading.current?.focus();
   else if(returnFocus.current){
     returnFocus.current=false;
     const trigger=reviewTrigger.current;
     if(trigger?.isConnected&&!trigger.disabled)trigger.focus();
     else search.current?.focus();
   }
 },[selectedEvidence]);
 function openIssue(key:string,trigger:HTMLButtonElement|null){
   if(getActiveTenantId()!==tenantId||cohortOpened)return;
   reviewTrigger.current=trigger;
   setSelected(key);
 }
 const first=visible[0];
 const start=Math.min(offset,Math.max(0,(Math.ceil(visible.length/limit)-1)*limit));
 return <details>
   <summary>Review open receiving issues</summary>
   <section aria-label="Receiving issue agenda" style={{display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
   <p>Open a current physical issue across signed batch handoffs. This does not change receiving or floor stock until the existing review is explicitly confirmed.</p>
   {(scoped||cohortOpened)&&<section aria-label="Scan original intake exception group" style={{display:'grid',gap:space.sm,minWidth:0}}>
     <h3>Resolve a physically retrieved intake group</h3>
     <p>Scan two to eight original exception tags from one intake handoff, then complete each independent inspection decision together.</p>
     <label>Physical receiving exception tag<input value={scan} onChange={e=>setScan(e.target.value)} maxLength={48} autoComplete="off" disabled={!cohortReady} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();addCohortTag();}}} style={{width:'100%',minHeight:44,boxSizing:'border-box'}}/></label>
     <button type="button" style={buttonStyles.secondary} disabled={!cohortReady||!scan.trim()||cohortKeys.length>=8} onClick={addCohortTag}>Add physical exception tag</button>
     {cohortKeys.map((key,i)=><div key={key}>{cohortIssues[i]?.line.sku??'Original tag changed'} <button type="button" disabled={!cohortReady} onClick={()=>setCohortKeys(v=>v.filter(k=>k!==key))}>Remove</button></div>)}
     {!cohortCurrent&&<p role="alert">Original receiving evidence changed. Remove and rescan the affected tags before starting a new review.</p>}
     {cohortError&&<p role="alert">{cohortError}</p>}
     {!cohortOpened&&<button type="button" style={buttonStyles.primary} disabled={!cohortReady||!cohortCurrent||cohortKeys.length<2} onClick={()=>{if(!cohortFirst||!cohortCurrent)return;setCohortSource({batch:cohortFirst.batch,review:cohortFirst.review,pins:cohortPins});setCohortOpened(true);}}>Start exact physical exception group review</button>}
     {cohortOpened&&cohortSource&&<ConsignmentIntakeResolutionCohort key={cohortKeys.join('|')} batch={cohortSource.batch} review={cohortSource.review} records={ops.records} canEdit={scoped&&canEdit&&!ops.working&&cohortCurrent} initialPins={cohortSource.pins} onBusy={setCohortBusy} onRecorded={()=>{setCohortOpened(false);setCohortSource(null);setCohortKeys([]);setCohortBusy(false);ops.reload();}}/>}
     {cohortOpened&&<button type="button" style={buttonStyles.secondary} disabled={cohortBusy} onClick={()=>{setCohortOpened(false);setCohortSource(null);}}>Close group review without recording</button>}
   </section>}
   {!scoped?<p role="status">Refresh or reselect the shop before opening a receiving issue.</p>:<>
     <label style={{display:'grid',gap:space.xs}}>Filter by exact receiving tag
       <input ref={search} type="search" aria-describedby={scanHint} value={tag} maxLength={64} autoComplete="off" autoCapitalize="none"
         spellCheck={false} style={{minHeight:44,minWidth:0,boxSizing:'border-box'}}
         onChange={event=>filterByTag(event.target.value)} onKeyDown={event=>{
           if(event.key!=='Enter'||event.nativeEvent.isComposing)return;
           event.preventDefault();
           if(!exactTag||!canEdit||ops.working||getActiveTenantId()!==tenantId||visible.length!==1)return;
           if(exact){reviewHeading.current?.focus();return;}
           openIssue(visible[0].key,null);
         }}/>
     </label>
     <small id={scanHint}>Scan or type a full tag, then press Enter to open its exact review. Nothing is saved or moved.</small>
     {tag&&<button type="button" style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}}
       onClick={()=>{filterByTag('');search.current?.focus();}}>Clear receiving tag filter</button>}
     {batches.size>0||batchScope?<label style={{display:'grid',gap:space.xs,minWidth:0}}>Original intake batch
       <select value={batchScope} style={{minHeight:44,minWidth:0,maxWidth:'100%'}}
         onChange={event=>{setBatchScope(event.currentTarget.value);setOffset(0);setSelected('');}}>
         <option value="">All loaded batches</option>
         {batchScope&&!batches.has(batchScope)&&<option value={batchScope}>Previously selected batch is no longer current</option>}
         {[...batches].map(([key,batch])=><option key={key} value={key}>
           {String(batch.data.reference??'Original receipt')} · {String(batch.data.receivedOn??'Date not recorded')} · {batch.id.slice(-8)}
         </option>)}
       </select>
     </label>:null}
     <label>Receiving issue status <select value={filter} onChange={event=>{setFilter(event.target.value);setOffset(0);setSelected('');}}>
       <option value="all">All actionable issues</option>
       <option value="new">Not yet retained at this revision</option>
       <option value="retained">Previously retained at this revision</option>
     </select></label>
     <label style={{display:'grid',gap:space.xs}}>Physical finding
       <select value={finding} style={{minHeight:44,minWidth:0}}
         onChange={event=>{setFinding(event.currentTarget.value as FindingFilter);setOffset(0);setSelected('');}}>
         <option value="all">All physical findings</option>
         {Object.entries(labels).map(([value,label])=><option value={value} key={value}>{label}</option>)}
       </select>
     </label>
     {!exact&&(tag||batchScope||filter!=='all'||finding!=='all')&&
       <button type="button" style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}}
         onClick={()=>{
           filterByTag('');setBatchScope('');setFilter('all');setFinding('all');
           search.current?.focus();
         }}>Clear receiving issue filters</button>}
     {visible.length>0&&<p role="status">{visible.length} matching receiving issue{visible.length===1?'':'s'} in loaded records.</p>}
     {first&&<button type="button" style={{...buttonStyles.secondary,minHeight:44,justifySelf:'start'}}
       disabled={!canEdit||ops.working||!!exact||cohortOpened} onClick={event=>{
         if(getActiveTenantId()!==tenantId)return;
         setOffset(0);openIssue(first.key,event.currentTarget);
       }}>Review first matching issue · {first.line.sku}</button>}
     {withheld>0&&<p>{withheld} original evidence entr{withheld===1?'y':'ies'} withheld: sources or current stock did not match.</p>}
     {!visible.length&&<p role="status">{batchScope&&!batches.has(batchScope)?'The exact selected batch is no longer current in loaded records. Select another batch or show all.':exactTag?'No matching open issue for that exact tag in this view.':finding!=='all'||batchScope?'No open receiving issues match these filters.':'No exact actionable receiving issues in this view.'}</p>}
     <ul aria-label="Current receiving issues">{visible.slice(start,start+limit).map(issue=><li key={issue.key}>
       <p>{issue.line.sku} · {labels[issue.finding]} · Batch {String(issue.batch.data.reference??'Original receipt')}
       {issue.retained?' · Retained in receiving':''}</p>
       <button type="button" style={buttonStyles.secondary} disabled={!canEdit||ops.working||cohortOpened}
         onClick={event=>openIssue(issue.key,event.currentTarget)}>Open exact receiving issue {issue.line.sku}</button>
     </li>)}</ul>
     {start>0&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setOffset(start-limit);setSelected('');}}>Previous receiving issues</button>}
     {start+limit<visible.length&&<button type="button" style={buttonStyles.secondary} onClick={()=>{setOffset(start+limit);setSelected('');}}>More receiving issues</button>}
     {selected&&!exact&&<p role="status">The selected source is no longer current in this view. Review the remaining issues.</p>}
     {exact&&<section aria-label={'Exact original receiving issue '+exact.line.sku}>
       <h3 ref={reviewHeading} tabIndex={-1} style={{margin:0,scrollMarginTop:96}}>Review receiving tag {exact.line.sku}</h3>
       <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={ops.working}
         onClick={()=>{returnFocus.current=true;setSelected('');}}>Close receiving issue review</button>
       <p>Original handoff {String(exact.review.data.reference??exact.review.id)} · Current stock version {exact.stock.version}</p>
       <ConsignmentIntakeFloorResolution key={exact.key} ops={ops} review={exact.review} canEdit={canEdit} line={exact.line}/>
     </section>}
   </>}
   </section>
 </details>;
}
