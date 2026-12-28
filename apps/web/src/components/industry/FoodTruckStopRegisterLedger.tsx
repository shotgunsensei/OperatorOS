'use client';

import { useEffect,useRef,useState,type FormEvent } from 'react';
import { foodRegisterApi as api,getActiveTenantId,type FoodStopLedgerDrawer,type FoodStopLedgerReport,type FoodStopLedgerState } from '@/lib/auth';
import FoodTruckStopItemTrace from './FoodTruckStopItemTrace';
import {canExportReviewedStop,reviewedStopCsv} from './food-stop-ledger-export';
import { buttonStyles,cardStyle,semantic } from '@/lib/design-tokens';

const button={...buttonStyles.secondary,minHeight:46} as const;
const field={minHeight:44,width:'100%',boxSizing:'border-box',background:semantic.bg,color:semantic.text,
  border:'1px solid '+semantic.border,borderRadius:6,padding:8} as const;
const panel={...cardStyle,display:'grid',gap:8,padding:12,minWidth:0} as const;
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=(cents:number|null)=>cents===null?'Not available':currency.format(cents/100);
const date=(time:string)=>new Date(time).toLocaleString();
const text=(form:FormData,key:string)=>String(form.get(key)??'').trim();
const status:Record<FoodStopLedgerState,string>={
  no_drawers:'No closed cash drawers linked.',
  no_sales:'No paid receipts in the linked drawers.',
  refund_allocation_unknown:'Contribution withheld: original product, tax and tip amounts cannot safely be separated from recorded refunds.',
  cash_unreconciled:'Contribution withheld: linked cash or original receipts do not reconcile.',
  drawer_variance:'Contribution withheld: at least one linked drawer has an unresolved difference.',
  direct_costs_missing:'Record food, labor and fees under manager actuals. Enter zero for a category that does not apply.',
  needs_review:'Confirm the allocations and recorded direct costs before showing contribution.',
  reviewed:'Manager reviewed the linked cash drawers and recorded direct costs.',
};
type CandidatePage={drawers:FoodStopLedgerDrawer[];nextCursor:string|null};
type Pending=()=>Promise<unknown>;
const confirmedError=(error:unknown)=>typeof error==='object'&&error!==null&&'code' in error&&typeof error.code==='string'
  &&error.code!=='REGISTER_STOP_LEDGER_RETRY';
const responseText=(error:unknown)=>typeof error==='object'&&error!==null&&'error' in error&&typeof error.error==='string'
  ?error.error:'Could not confirm the latest report. Try the same action again.';

export default function FoodTruckStopRegisterLedger({tenant,stop}:{tenant:string;stop:string}){
  const [report,setReport]=useState<FoodStopLedgerReport|null>(null);
  const [reportAttempted,setReportAttempted]=useState(false);
  const [options,setOptions]=useState<CandidatePage|null>(null);
  const [selected,setSelected]=useState('');
  const [drawerFilter,setDrawerFilter]=useState('');
  const [remove,setRemove]=useState('');
  const [error,setError]=useState('');
  const [statusText,setStatusText]=useState('');
  const [busy,setBusy]=useState(false);
  const [pending,setPending]=useState<Pending|null>(null);
  const running=useRef(false);
  const exportRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>exportRequest.current?.abort(),[tenant,stop]);
  const disabled=busy||!!pending;
  async function run(work:()=>Promise<void>){
    if(running.current)return;
    running.current=true;setBusy(true);setError('');
    try{await work();}
    catch(e){setError(responseText(e));}
    finally{running.current=false;setBusy(false);}
  }
  const refresh=()=>void run(async()=>{
    // A failed recheck must not leave old contribution figures or a prepared
    // review visible as if they still describe the current drawer evidence.
    setReportAttempted(true);setReport(null);setOptions(null);setSelected('');setDrawerFilter('');setRemove('');setStatusText('');
    setReport(await api.stopLedger(tenant,stop));
  });
  const choices=(after?:string)=>void run(async()=>{
    const page=await api.stopLedgerCandidates(tenant,stop,after);
    setOptions(prev=>{
      const rows=after?[...(prev?.drawers??[]),...page.drawers]:page.drawers;
      const seen=new Set<string>();
      return {...page,drawers:rows.filter(item=>!seen.has(item.id)&&Boolean(seen.add(item.id)))};
    });
    if(!after){setSelected('');setDrawerFilter('');}
  });
  function attempt(action:Pending){
    void run(async()=>{
      setPending(()=>action);setStatusText('');
      try{await action();}
      catch(e){
        if(confirmedError(e))setPending(null);
        else{setReport(null);setOptions(null);setSelected('');setRemove('');}
        throw e;
      }
      setPending(null);setOptions(null);setRemove('');setSelected('');setDrawerFilter('');
      setStatusText('Stop register review updated.');
      setReport(null);setReport(await api.stopLedger(tenant,stop));
    });
  }
  function allocate(event:FormEvent<HTMLFormElement>,drawer:FoodStopLedgerDrawer,action:'link'|'unlink'){
    event.preventDefault();if(disabled)return;
    const reason=text(new FormData(event.currentTarget),'reason'), id=crypto.randomUUID();
    attempt(async()=>{
      const saved=await api.allocateStopDrawer(tenant,stop,drawer.id,id,{action,revision:drawer.revision,reason});
      if(saved?.id!==id||saved.stopId!==stop||saved.drawerId!==drawer.id||saved.action!==action||
        saved.revision!==drawer.revision+1||saved.reason!==reason||!Number.isFinite(Date.parse(saved.recordedAt))){
        throw new Error('Stop drawer action receipt could not be verified.');
      }
    });
  }
  function confirm(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(disabled||!report||report.state!=='needs_review')return;
    const form=new FormData(event.currentTarget);
    if(!form.has('confirmed'))return;
    const reason=text(form,'reason'), basisDigest=report.basisDigest,id=crypto.randomUUID();
    attempt(async()=>{
      const saved=await api.confirmStopLedger(tenant,stop,id,{basisDigest,allCashDrawers:true,reason});
      if(saved?.id!==id||saved.basisDigest!==basisDigest||!Number.isSafeInteger(saved.contributionCents)||
        !Number.isFinite(Date.parse(saved.reviewedAt))){
        throw new Error('Stop ledger review receipt could not be verified.');
      }
    });
  }
  function exportReview(){
    const selectedReport=report;
    if(running.current||disabled||!selectedReport?.review||!canExportReviewedStop(stop,selectedReport))return;
    const ctrl=new AbortController();exportRequest.current?.abort();exportRequest.current=ctrl;
    void run(async()=>{
      setStatusText('');
      try{
        const current=await api.stopLedgerReviewExport(tenant,stop,selectedReport.basisDigest,selectedReport.review!.id,ctrl.signal);
        if(ctrl.signal.aborted)return;
        const csv=reviewedStopCsv(tenant,stop,selectedReport,current);
        if(!csv||getActiveTenantId()!==tenant)throw new Error('The exact review changed.');
        const href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
        const link=document.createElement('a');link.href=href;link.download='reviewed-stop-register-cash-'+stop+'.csv';
        document.body.append(link);
        try{link.click();}finally{link.remove();window.setTimeout(()=>URL.revokeObjectURL(href),1000);}
        setStatusText('Verified reviewed stop snapshot downloaded. Nothing was posted.');
      }catch{
        if(ctrl.signal.aborted)return;
        // A failed or changed export read cannot leave the old manager
        // contribution available for another attempt. Reopen current evidence
        // and review it explicitly before offering a new snapshot.
        setReport(null);setOptions(null);setSelected('');setDrawerFilter('');setRemove('');
        setError('The exact reviewed stop could not be verified. Refresh the register report before exporting again. No file was created.');
      }
    });
  }
  const filter=drawerFilter.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const filteredDrawers=options?.drawers.filter(item=>{
    const key=[item.stationLabel,date(item.closedAt),item.closedAt.slice(0,10),item.id.slice(-6)].join(' ').toLocaleLowerCase();
    return filter.every(part=>key.includes(part));
  })??[];
  const candidate=filteredDrawers.find(item=>item.id===selected);
  return <details><summary>Linked register cash contribution</summary>
    <section aria-label="Linked register cash contribution" style={panel}>
      <p>Cash register evidence for this stop only. It is not whole-stop profit or monetary inventory valuation.</p>
      {error&&<p role="alert">{error}</p>}{statusText&&<p role="status">{statusText}</p>}
      {pending&&<button type="button" disabled={busy} style={button} onClick={()=>attempt(pending)}>Retry original stop action</button>}
      <button type="button" disabled={disabled} style={button} onClick={refresh}>{reportAttempted?'Refresh register report':'Load register report'}</button>
      {report&&<>
        <p>{status[report.state]}</p>
        {report.refundCategories&&<div aria-label="Documented refund categories">
          <p>All {report.refundCategories.refundCount} recorded cash refunds have documented categories.</p>
          <p>Items {money(report.refundCategories.itemsCents)} · Tax {money(report.refundCategories.taxCents)} · Tip {money(report.refundCategories.tipCents)}</p>
          <p>These categories describe the cash returns only. They do not allocate refunds to specific items, restock inventory, or establish tax remittance.</p>
        </div>}
        <dl>
          <dt>Paid cash receipts</dt><dd>{report.cash.receipts}</dd>
          <dt>Cash applied</dt><dd>{money(report.cash.grossCents)}</dd>
          <dt>Cash refunds</dt><dd>{money(report.cash.refundCents)}</dd>
          <dt>Net register cash after refunds</dt><dd>{money(report.cash.netAfterRefundsCents)}</dd>
          <dt>{report.refundCategories?'Net cash sales before taxes and tips':'Register cash before taxes and tips'}</dt><dd>{money(report.cash.beforeTaxAndTipsCents)}</dd>
          {report.refundCategories&&<><dt>Net recorded tax / tips</dt><dd>{money(report.cash.taxCents)} / {money(report.cash.tipCents)}</dd></>}
          <dt>Recorded direct food / labor / fees</dt><dd>{money(report.costs.foodCents)} / {money(report.costs.laborCents)} / {money(report.costs.feesCents)}</dd>
          <dt>Paid receipts with recipe deductions</dt><dd>{report.cash.recipeCoveredReceipts} of {report.cash.receipts}</dd>
          <dt>Reviewed register cash contribution</dt><dd>{money(report.contributionCents)}</dd>
        </dl>
        {report.state==='reviewed'&&<div style={{display:'grid',gap:8}}>
          {canExportReviewedStop(stop,report)?<><button type="button" style={button} disabled={disabled} onClick={exportReview}>Download reviewed stop cash CSV</button>
            <small>Checks the exact current manager review again. Separates item sales, tax, tips, cash returns and recorded direct costs. Not profit, card settlement or a deposit.</small></>:
            <p>CSV withheld: the exact reviewed amounts or refund categories could not all be verified.</p>}
        </div>}
        <FoodTruckStopItemTrace key={report.state+':'+report.basisDigest} tenant={tenant} stop={stop}/>
        <section style={panel} aria-label="Linked closed drawers">
          <h3>Linked closed drawers</h3>
          {report.links.length===0&&<p>No closed drawers assigned.</p>}
          {report.links.map(drawer=><article key={drawer.id}>
            <p>{drawer.stationLabel} · {date(drawer.closedAt)}</p>
            {remove===drawer.id?<form style={panel} onSubmit={e=>allocate(e,drawer,'unlink')}>
              <label>Removal reason<input name="reason" style={field} required maxLength={240}/></label>
              <button style={button} disabled={disabled}>Confirm removal</button>
            </form>:<button type="button" style={button} disabled={disabled} onClick={()=>setRemove(drawer.id)}>Remove this allocation</button>}
          </article>)}
        </section>
        <button type="button" style={button} disabled={disabled} onClick={()=>choices()}>Find unallocated closed drawers</button>
        {options&&options.drawers.length===0&&<p>No unallocated closed drawers on this page.</p>}
        {options&&options.drawers.length>0&&<form aria-label="Allocate a closed drawer" style={panel}
          onSubmit={e=>{e.preventDefault();if(candidate)allocate(e,candidate,'link');}}>
          <label>Filter loaded drawers<input type="search" style={field} value={drawerFilter} disabled={disabled}
            onChange={event=>{setDrawerFilter(event.currentTarget.value);setSelected('');}}
            placeholder="Station, close date, or last 6 characters" maxLength={100}/></label>
          {filter.length>0&&<p role="status">{filteredDrawers.length
            ? `${filteredDrawers.length} of ${options.drawers.length} loaded drawers match.`
            : options.nextCursor?'No matches in loaded drawers. Load more or change the filter.':'No matches in loaded drawers. Change the filter to try again.'}</p>}
          <label>Closed drawer<select style={field} value={candidate?.id??''} onChange={event=>setSelected(event.currentTarget.value)} disabled={disabled||!filteredDrawers.length} required>
            <option value="">Choose a station and close time</option>
            {filteredDrawers.map(item=><option key={item.id} value={item.id}>
              {item.stationLabel} · {date(item.closedAt)} · {item.id.slice(-6)}
            </option>)}
          </select></label>
          <label>Allocation reason<input key={candidate?.id??''} name="reason" style={field} disabled={disabled||!candidate} required maxLength={240}/></label>
          <button style={button} disabled={disabled||!candidate}>Link closed drawer</button>
        </form>}
        {options?.nextCursor&&<button type="button" style={button} disabled={disabled} onClick={()=>choices(options.nextCursor??undefined)}>More closed drawers</button>}
        {report.state==='needs_review'&&<form aria-label="Confirm register contribution" onSubmit={confirm} style={panel}>
          <label><input type="checkbox" name="confirmed" required/> I checked all cash drawers for this stop and its recorded direct costs.</label>
          <label>Review note<input name="reason" style={field} required maxLength={240}/></label>
          <button style={button} disabled={disabled}>Confirm register contribution</button>
        </form>}
      </>}
    </section>
  </details>;
}
