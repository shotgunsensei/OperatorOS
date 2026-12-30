'use client';
import {useState} from 'react';
import {getActiveTenantId} from '@/lib/auth';
import {buttonStyles,cardStyle,space} from '@/lib/design-tokens';
import type {IndustryRecord,useIndustryRecords} from './useIndustryRecords';
import ConsignmentPayoutApproval,{payoutApprovalEvidence} from './ConsignmentPayoutApproval';
import {exactPayoutWorksheet,latestPayoutStatement} from './consignment-payout-exact-receipt';
const money=(n:number)=>(n/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
/** Existing manager authority only. This is an actionable reviewer inbox, not a bookkeeper grant. */
export function independentPayoutWork(tenantId:string,records:IndustryRecord[]){
 const own=records.filter(r=>r.tenantId===tenantId),drafts=own.filter(r=>r.kind==='payout_worksheet');
 return drafts.flatMap(draft=>{
  const state=payoutApprovalEvidence(draft,own);
  if(state.state!=='pending'&&state.state!=='conflict')return [];
  const party=own.find(r=>r.kind==='consignor'&&r.id===draft.data.consignorId&&r.status==='active');
  const source=party?latestPayoutStatement(own,tenantId,party.id):null;
  const lines=exactPayoutWorksheet(draft,source??undefined,tenantId);
  const hasPayout=own.some(r=>r.kind==='recorded_batch_payout'&&r.data.worksheetId===draft.id);
  const current=!!lines&&!!party&&!hasPayout&&lines.every(line=>own.some(r=>r.kind==='stock_item'&&r.id===line.id&&r.version===line.version&&r.status==='sold'&&r.data.consignorId===party.id&&r.data.sku===line.sku));
  return [{draft,state,party,lines,current,actionable:current&&state.state==='pending'&&state.request.data.recordedByMe===false}];
 });
}
export default function ConsignmentIndependentPayoutDesk({tenantId,ops,onOpen,canEdit}:{tenantId:string;canEdit:boolean;ops:ReturnType<typeof useIndustryRecords>;onOpen:(partyId:string,draftId:string)=>void}){
 const [mode,setMode]=useState<'review'|'mine'|'blocked'>('review');const [selected,setSelected]=useState('');
 if(!ops.canManage||getActiveTenantId()!==tenantId)return null;
 const work=independentPayoutWork(tenantId,ops.records),categories={review:work.filter(r=>r.actionable),mine:work.filter(r=>r.current&&r.state.state==='pending'&&r.state.request.data.recordedByMe===true),blocked:work.filter(r=>!r.actionable&&!(r.current&&r.state.state==='pending'&&r.state.request.data.recordedByMe===true))};
 const entries=categories[mode];
 return <section aria-label="Independent payout review desk" style={{...cardStyle,padding:space.sm,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
 <h3 style={{margin:0}}>Independent payout review desk</h3><p style={{margin:0}}>Find requests from a different authorized manager, open the exact worksheet and record an independent decision there. No new permissions or money movement.</p>
 <div style={{display:'flex',flexWrap:'wrap',gap:space.xs}}>{([['review','Review other requests'],['mine','My pending requests'],['blocked','Blocked or changed']] as const).map(([key,label])=><button key={key} type="button" aria-pressed={mode===key} style={buttonStyles.secondary} onClick={()=>{setSelected('');setMode(key);}}>{label} ({categories[key].length})</button>)}</div>
 {!ops.consignmentPayoutApproval&&<p role="status">New approval decisions are disabled. Existing request evidence remains visible.</p>}
 {!entries.length&&<p>No requests in this work queue.</p>}
 {entries.map(r=><article key={r.draft.id} style={{...cardStyle,padding:space.sm,display:'grid',gap:space.xs,minWidth:0}}><strong>{r.party?.title??'Consignor needs review'}</strong><span>{String(r.draft.data.month)} · {money(Number(r.draft.data.totalCents))}</span>{r.state.state==='pending'&&<span>Request {String(r.state.request.data.reference)} · {r.state.request.data.eligible===true?'Meets threshold':'Below threshold; defer only'}</span>}
 {!r.current?<p role="status">Current stock, archive or recorded payout no longer matches. Review with finance; do not approve from this queue.</p>:r.state.state==='conflict'?<p role="status">Conflicting request evidence. No decision is offered.</p>:!r.actionable?<p>Waiting for a different authorized reviewer.</p>:null}
 {r.actionable&&ops.consignmentPayoutApproval&&<button type="button" style={buttonStyles.primary} disabled={ops.working||ops.refreshRequired} onClick={()=>setSelected(selected===r.draft.id?'':r.draft.id)}>{selected===r.draft.id?'Close independent decision':'Review exact unpaid lines here'}</button>}
 {selected===r.draft.id&&r.actionable&&ops.consignmentPayoutApproval&&<section aria-label="Exact independent worksheet review"><ul>{r.lines?.map(line=><li key={line.id}>{line.sku} · {line.title} · {money(line.consignorCents)}</li>)}</ul><ConsignmentPayoutApproval key={tenantId+':'+r.draft.id} draft={r.draft} ops={ops} canEdit={canEdit&&!ops.working&&!ops.refreshRequired}/></section>}
 {r.party&&<button type="button" style={buttonStyles.secondary} disabled={ops.working||ops.refreshRequired} onClick={()=>{if(getActiveTenantId()===tenantId)onOpen(r.party!.id,r.draft.id);}}>{r.actionable&&ops.consignmentPayoutApproval?'Open exact worksheet for independent decision':'Open retained worksheet evidence'}</button>}</article>)}
 </section>;
}
