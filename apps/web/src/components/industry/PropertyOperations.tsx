'use client';

import PropertyInternalMaintenanceBatch from './PropertyInternalMaintenanceBatch';
import PropertyInternalMaintenanceAcceptanceBatch from './PropertyInternalMaintenanceAcceptanceBatch';
import PropertyInternalMaintenance from './PropertyInternalMaintenance';
import PropertyReleasedStaffWork from './PropertyReleasedStaffWork';
import PropertyInternalMaintenanceStaffBatch from './PropertyInternalMaintenanceStaffBatch';
import PropertyStaffRescheduleBatch from './PropertyStaffRescheduleBatch';
import PropertyStaffCheckpointDesk from './PropertyStaffCheckpointDesk';
import PropertyMaintenanceIntakeBatch from './PropertyMaintenanceIntakeBatch';
import PropertyUnitIntake from './PropertyUnitIntake';
import PropertyUnitTimeZoneBatch from './PropertyUnitTimeZoneBatch';
import PropertyNativeVendorCloseout from './PropertyNativeVendorCloseout';
import PropertyAssetRegister from './PropertyAssetRegister';
import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent } from 'react';
import { CalendarClock, CheckCircle2, ClipboardList, House, Package, ShieldCheck } from 'lucide-react';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import PropertyPreventiveWorkOrigin from './PropertyPreventiveWorkOrigin';
import PropertyOperationsBlockerDesk from './PropertyOperationsBlockerDesk';
import type {PreventiveNativeOrder} from './PropertyPreventiveWorkOrderDesk';
import PropertyHandoff from './PropertyHandoff';
import {PropertyScheduledHandoff} from './PropertyScheduledHandoff';
import {getActiveTenantId} from '@/lib/auth';
import { useIndustryRecords } from './useIndustryRecords';
import {activeIssueUnit,issueStarter,issueDueDay,matchesWorkQueue} from './hoa-issue-quick-picks';
import {currentMaintenanceOrder,confirmsMaintenanceChange,confirmsNewMaintenanceOrder} from './property-maintenance-exact';

const panel:CSSProperties = {...cardStyle,padding:space.md,display:'grid',gap:space.sm,alignContent:'start',minWidth:0};
const split:CSSProperties = {display:'grid',gap:space.md,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,19rem),1fr))'};
const cluster:CSSProperties = {display:'flex',gap:space.sm,alignItems:'center',flexWrap:'wrap'};
const field:CSSProperties={display:'grid',gap:4,minWidth:0,maxWidth:'100%'};
const workHero:CSSProperties={...panel,padding:'clamp(14px,3vw,24px)',background:'linear-gradient(100deg,#0c2528f7 10%,#13343bf0 65%,#133c42c9),url(/app-brand/hoa-property-management-hero.webp) center/cover #102e32',color:'#f0fdfa',border:'1px solid #4d948a',overflowWrap:'anywhere'};
const workMetrics:CSSProperties={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,108px),1fr))',gap:8,minWidth:0};
const metric:CSSProperties={display:'grid',gap:4,minWidth:0,borderRadius:9,padding:10,border:'1px solid #527d79',background:'#0f2d31d9',overflowWrap:'anywhere'};
const workNavigation:CSSProperties={display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,133px),1fr))',gap:8,minWidth:0};
const priorities={urgent:'Urgent',standard:'Standard',planned:'Planned'} as const;
const categories={plumbing:'Plumbing',electrical:'Electrical',exterior:'Exterior',grounds:'Grounds',common_area:'Common area',other:'Other'} as const;
const issueStarters=[['Water leak','plumbing'],['Power or lighting','electrical'],['Exterior damage','exterior'],['Grounds or landscaping','grounds'],['Common area repair','common_area'],['Other issue','other']] as const;
const phases:Record<string,string>={reported:'Needs assignment',assigned:'Needs scheduling',scheduled:'Scheduled',awaiting_acceptance:'Ready for review',accepted:'Accepted'};
const modes=['Work orders','Visit agenda','Units','Assets','Accepted history','Successor handoff'] as const;
type Mode=typeof modes[number];
function value(data:FormData,key:string){return String(data.get(key)??'').trim()}
function localDay(d:Date) {
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}

export default function PropertyOperations({tenantId,canWrite,preventiveOrder,initialFilter='all'}:{tenantId:string;canWrite:boolean;preventiveOrder?:PreventiveNativeOrder|null;initialFilter?:string}) {
  const ops=useIndustryRecords('hoa-property-management',tenantId,canWrite);
  const [mode,setMode]=useState<Mode>('Work orders');
  const [filter,setFilter]=useState(initialFilter);
  const [unitFilter,setUnitFilter]=useState('all');
  const [workSearch,setWorkSearch]=useState('');
  const workSearchInput=useRef<HTMLInputElement>(null);
  const [selected,setSelected]=useState('');
  const [reviewTarget,setReviewTarget]=useState<{tenantId:string;id:string;unitId:string;version:number}|null>(null);
  const [reviewUnavailable,setReviewUnavailable]=useState(false);
  const [dueTarget,setDueTarget]=useState<string|null>(null);
  const [focusDue,setFocusDue]=useState(false);
  const dueQueueId=useId();
  useEffect(()=>{
    if(!dueTarget||ops.loading)return;
    setDueTarget(null);
    if(dueTarget!==tenantId||getActiveTenantId()!==tenantId||ops.error||ops.refreshRequired)return;
    setSelected('');setFormError('');setUnitFilter('all');setWorkSearch('');setFilter('due');setMode('Work orders');setFocusDue(true);
  },[dueTarget,tenantId,ops.loading,ops.error,ops.refreshRequired]);
  useEffect(()=>{
    if(!focusDue)return;
    setFocusDue(false);
    if(!ops.loading&&!ops.error&&mode==='Work orders')document.getElementById(dueQueueId)?.focus();
  },[focusDue,ops.loading,ops.error,mode,dueQueueId]);
  useEffect(()=>{
    if(!reviewTarget)return;
    if(mode!=='Visit agenda'||reviewTarget.tenantId!==tenantId||getActiveTenantId()!==tenantId){setReviewTarget(null);return;}
    if(ops.loading)return;
    setReviewTarget(null);
    const activeUnit=ops.records.some(r=>r.tenantId===tenantId&&r.kind==='unit'&&r.id===reviewTarget.unitId&&r.status==='active');
    const exact=activeUnit&&!ops.error&&!ops.refreshRequired&&ops.canManage&&ops.records.find(r=>
      r.tenantId===tenantId&&r.kind==='maintenance'&&r.id===reviewTarget.id&&r.version===reviewTarget.version&&
      r.data.unitId===reviewTarget.unitId&&r.status==='awaiting_acceptance');
    if(!exact){setReviewUnavailable(true);return;}
    setMode('Work orders');setFilter('all');setUnitFilter('all');setWorkSearch('');setFormError('');setSelected(exact.id);
  },[reviewTarget,mode,tenantId,ops.loading,ops.error,ops.refreshRequired,ops.canManage,ops.records]);
  useEffect(()=>{ if(selected) document.getElementById('property-work-order-detail')?.focus(); },[selected,mode]);
  const [formError,setFormError]=useState('');
  const [handoffError,setHandoffError]=useState(false);
  const [acceptedFocus,setAcceptedFocus]=useState('');
  const [handoffHandled,setHandoffHandled]=useState(false);
  useEffect(()=>{
    if(!preventiveOrder||handoffHandled||ops.loading||ops.error)return;
    setHandoffHandled(true);
    const exact=ops.canManage&&ops.records.find(row=>row.kind==='maintenance'&&row.tenantId===tenantId&&
      row.id===preventiveOrder.workOrderId&&row.data.unitId===preventiveOrder.unitId);
    if(!exact){setHandoffError(true);return;}
    if(exact.status==='accepted'){setMode('Accepted history');setAcceptedFocus(exact.id);}
    else{setMode('Work orders');setFilter('all');setUnitFilter('all');setWorkSearch('');setSelected(exact.id);}
  },[preventiveOrder,ops.loading,ops.error,ops.records,ops.canManage,handoffHandled,tenantId]);
  useEffect(()=>{
    if(acceptedFocus&&mode==='Accepted history')document.getElementById('property-accepted-work-'+acceptedFocus)?.focus();
  },[acceptedFocus,mode]);
  const units=ops.records.filter(r=>r.kind==='unit');
  const activeUnits=units.filter(r=>activeIssueUnit(r,tenantId));
  const requests=ops.records.filter(r=>r.kind==='maintenance');
  const today=localDay(new Date());
  const unitLabel=(id:unknown)=>{
    const unit=units.find(r=>r.id===id);
    return unit ? String(unit.data.propertyName)+' / '+String(unit.data.unitCode) : 'Unit not in current view';
  };
  const open=requests.filter(r=>r.status!=='accepted');
  const history=requests.filter(r=>r.status==='accepted');
  const isDue=(r:typeof requests[number])=>typeof r.data.dueDate==='string'&&r.data.dueDate<=today;
  const dueCount=open.filter(isDue).length;
  const urgentCount=open.filter(r=>r.data.priority==='urgent').length;
  const searchTerms=workSearch.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const filtered=open.filter(r=>(unitFilter==='all'||r.data.unitId===unitFilter)
    && matchesWorkQueue(filter,r.status,r.data.priority,isDue(r))
    && searchTerms.every(term=>[r.title,unitLabel(r.data.unitId),r.data.assignee,
      priorities[String(r.data.priority) as keyof typeof priorities],
      categories[String(r.data.category) as keyof typeof categories]].some(field=>String(field??'').toLocaleLowerCase().includes(term))))
    .sort((a,b)=>{
      const due=String(a.data.dueDate).localeCompare(String(b.data.dueDate));
      if (due) return due;
      return Number(b.data.priority==='urgent')-Number(a.data.priority==='urgent');
    });
  const visits=open.filter(r=>r.status==='scheduled'&&typeof r.data.scheduledDate==='string')
    .sort((a,b)=>String(a.data.scheduledDate).localeCompare(String(b.data.scheduledDate))||a.title.localeCompare(b.title));
  const reviews=open.filter(r=>r.status==='awaiting_acceptance')
    .sort((a,b)=>String(a.data.dueDate).localeCompare(String(b.data.dueDate))||a.title.localeCompare(b.title));
  function openOrder(id:string){
    setMode('Work orders');setFilter('all');setUnitFilter('all');setWorkSearch('');setFormError('');setSelected(id);
  }
  function openAssetOrder(id:string){
    const order=requests.find(row=>row.id===id&&row.tenantId===tenantId);
    if(getActiveTenantId()!==tenantId)return;
    if(order?.status==='accepted'){setAcceptedFocus(id);setMode('Accepted history');}
    else openOrder(id);
  }
  function assetReference(order:typeof requests[number]){
    if(typeof order.data.assetId!=='string')return null;
    const source=ops.canManage&&ops.records.find(row=>row.kind==='property_asset'&&row.id===order.data.assetId);
    return <p style={{overflowWrap:'anywhere'}}>Registered asset: {source?source.title+' · '+String(source.data.assetTag):'Original asset reference retained'} · Reviewed version {String(order.data.assetVersion)}</p>;
  }
  function reviewCurrent(r:typeof requests[number]){
    if(reviewTarget||!ops.canManage||ops.loading||ops.working||ops.error||ops.refreshRequired||r.tenantId!==tenantId||
       getActiveTenantId()!==tenantId||r.status!=='awaiting_acceptance'||typeof r.data.unitId!=='string')return;
    setReviewUnavailable(false);
    setReviewTarget({tenantId,id:r.id,version:r.version,unitId:r.data.unitId});ops.reload();
  }
  const record=open.find(r=>r.id===selected);
  const canEdit=canWrite&&!ops.loading&&!ops.working&&!ops.error&&!ops.refreshRequired;
  function quickIssue(event:MouseEvent<HTMLButtonElement>,title:string,category:string){
    if(!canEdit||getActiveTenantId()!==tenantId)return;
    const form=event.currentTarget.form;
    const titleField=form?.elements.namedItem('title');
    const categoryField=form?.elements.namedItem('category');
    if(!(titleField instanceof HTMLInputElement)||!(categoryField instanceof HTMLSelectElement))return;
    const next=issueStarter(titleField.value,categoryField.value,categoryField.dataset.chosen==='yes',title,category);
    titleField.value=next.title;categoryField.value=next.category;
    categoryField.dataset.chosen='yes';
  }
  function quickIssueField(event:MouseEvent<HTMLButtonElement>,name:string,next:string){
    if(!canEdit||getActiveTenantId()!==tenantId)return;
    const field=event.currentTarget.form?.elements.namedItem(name);
    if(field instanceof HTMLInputElement||field instanceof HTMLSelectElement)field.value=next;
  }
  async function submit(event:FormEvent<HTMLFormElement>, action:(data:FormData)=>Promise<unknown>,reset=true) {
    event.preventDefault();
    if(!canEdit||getActiveTenantId()!==tenantId)return;
    const form=event.currentTarget;
    setFormError('');
    try{await action(new FormData(form));if(reset)form.reset()}
    catch(e){setFormError(e instanceof Error?e.message:'The work order change could not be saved.')}
  }
  const preventiveOrigin=(r:typeof requests[number])=>ops.canManage&&canWrite&&typeof r.data.unitId==='string'&&
    (r.title==='Preventive inspection work order'||preventiveOrder?.workOrderId===r.id)&&
    <PropertyPreventiveWorkOrigin key={tenantId+':'+r.id+':'+r.version} tenantId={tenantId} workOrderId={r.id}
      unitId={r.data.unitId} version={r.version} state={r.status}/>;
  const patch=(item:typeof requests[number], status:string, data:typeof item.data,propertyTriageReason?:string)=>{
    const current=ops.records.find(row=>row.id===item.id);
    if(!canEdit||getActiveTenantId()!==tenantId||!current||!currentMaintenanceOrder(item,current,tenantId)||
      !activeUnits.some(unit=>unit.id===current.data.unitId)||
      (item.status==='awaiting_acceptance'&&!ops.canManage))
      throw new Error('Reload the exact work order and check review permissions before saving.');
    const reviewedPatch={status,data,...(propertyTriageReason?{propertyTriageReason}:{})};
    return ops.update(current,reviewedPatch,saved=>confirmsMaintenanceChange(current,status,data,saved));
  };
  return <section aria-labelledby="property-operations" style={{display:'grid',gap:space.md}}>
    <header style={workHero}>
      <div style={{...cluster,alignItems:'flex-start'}}><img src="/app-brand/hoa-property-management-mark.svg" alt="" width={44} height={44}/><div style={{minWidth:0}}><small style={{color:'#a7f3d0',letterSpacing:'.12em',fontWeight:800}}>PROPERTY DESK / MAINTENANCE</small><h1 id="property-operations" style={{margin:'4px 0 0',fontSize:'clamp(22px,4vw,34px)'}}>Property work orders</h1></div></div>
      <p style={{margin:0,color:'#d1fae5',lineHeight:1.5}}>Give each issue an owner and a date. Review the work before marking it accepted.</p>
      {!ops.loading&&!ops.error&&!ops.refreshRequired&&<div style={workMetrics} aria-label="Current native work order status">
        {([['Units',units.length,'#ccfbf1'],['Open orders',open.length,'#ccfbf1'],['Due or overdue',dueCount,'#fde68a'],['Urgent',urgentCount,'#fecaca'],['Awaiting acceptance',reviews.length,'#a7f3d0']] as const).map(([name,total,color])=><div key={name} style={metric}><span style={{fontSize:12,color:'#d1fae5'}}>{name}</span><strong style={{fontSize:'1.65rem',color}}>{total}</strong></div>)}
      </div>}
      {!ops.loading&&!ops.error&&!ops.refreshRequired&&<div style={cluster}>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={ops.working||Boolean(reviewTarget)||Boolean(dueTarget)} onClick={()=>{
          if(getActiveTenantId()!==tenantId||ops.working||dueTarget||reviewTarget)return;
          setDueTarget(tenantId);ops.reload();
        }}>Review due and overdue work</button>
        {(['urgent','awaiting_acceptance'] as const).map(priority=><button type="button" key={priority} style={{...buttonStyles.secondary,minHeight:44}} disabled={ops.working||Boolean(reviewTarget)||Boolean(dueTarget)} aria-pressed={mode==='Work orders'&&filter===priority} onClick={()=>{
          if(getActiveTenantId()!==tenantId||ops.working||ops.refreshRequired)return;
          setSelected('');setFormError('');setUnitFilter('all');setWorkSearch('');setMode('Work orders');setFilter(priority);
        }}>{priority==='urgent'?'Review urgent work':'Review work awaiting acceptance'}</button>)}
      </div>}
    </header>
    <nav aria-label="Property work areas" style={workNavigation}>{modes.filter(x=>!['Successor handoff','Assets'].includes(x)||ops.canManage).map(x=>{const Icon=({ 'Work orders':ClipboardList,'Visit agenda':CalendarClock,'Units':House,'Assets':Package,'Accepted history':CheckCircle2,'Successor handoff':ShieldCheck })[x];return <button type="button" key={x} aria-pressed={mode===x} style={{...(mode===x?buttonStyles.primary:buttonStyles.secondary),minHeight:60,minWidth:0,display:'flex',gap:7,alignItems:'center',justifyContent:'flex-start',textAlign:'left',whiteSpace:'normal'}} onClick={()=>{setDueTarget(null);setMode(x);setFormError('')}}><Icon size={19} aria-hidden="true"/>{x}</button>})}<button type="button" style={{...buttonStyles.secondary,minHeight:60,whiteSpace:'normal'}} disabled={ops.loading||ops.working} onClick={()=>void ops.reload()}>Refresh records</button></nav>
    {!ops.loading&&!ops.error&&ops.canManage&&mode==='Successor handoff'&&<PropertyHandoff key={'property-handoff:'+tenantId} ops={ops} canEdit={canEdit} today={today} onReview={openOrder}/>}
    {ops.loading&&<p role="status">Loading property records.</p>}
    {handoffError&&<p role="alert">The exact linked work order is no longer available in this workspace.</p>}
    {ops.error&&<p role="alert">{ops.error}</p>}
    {formError&&<p role="alert">{formError}</p>}
    {ops.refreshRequired&&<p role="status">Refresh records before saving another change.</p>}
    {!ops.loading&&!ops.error&&mode==='Work orders'&&<div style={split}>
      <section style={{...panel,overflowWrap:'anywhere'}} id={dueQueueId} tabIndex={-1} aria-label="Maintenance due queue">
        <h2 style={{margin:0}}>Maintenance due queue</h2>
        <div style={cluster}>
          <label style={field}>Queue view<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All open</option><option value="due">Due or overdue</option><option value="urgent">Urgent only</option>{Object.entries(phases).filter(([k])=>k!=='accepted').map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label>
          <label style={field}>Filter by unit<select value={unitFilter} onChange={e=>setUnitFilter(e.target.value)}><option value="all">All units</option>{units.map(u=><option key={u.id} value={u.id}>{unitLabel(u.id)}</option>)}</select></label>
        </div>
        {(open.length>0||workSearch)&&<div style={cluster}>
          <label style={{...field,minWidth:0}}>Find open work orders
            <input ref={workSearchInput} type="search" value={workSearch} maxLength={120}
              onChange={e=>setWorkSearch(e.target.value)} placeholder="Title, property, unit or assignee" style={{maxWidth:'100%'}}/>
          </label>
          {workSearch&&<button type="button" style={buttonStyles.secondary} onClick={()=>{
            setWorkSearch('');workSearchInput.current?.focus();
          }}>Clear work order search</button>}
        </div>}
        {!filtered.length&&<p role={workSearch?'status':undefined}>{open.length?'No open work orders match these filters.':'No open work orders in this workspace.'}</p>}
        <ul style={{display:'grid',gap:space.sm,margin:0,padding:0,listStyle:'none'}}>
          {filtered.map(r=><li key={r.id} style={{...panel,overflowWrap:'anywhere',borderInlineStart:'4px solid '+(r.data.priority==='urgent'?'#dc2626':isDue(r)?'#d97706':'#0f766e')}}>
            <strong>{r.title}</strong><span style={{fontSize:13,color:semantic.textMuted}}>{unitLabel(r.data.unitId)}</span><div style={cluster}><span style={{fontSize:12,fontWeight:750,border:'1px solid currentColor',padding:'3px 7px',borderRadius:6,color:r.data.priority==='urgent'?'#fca5a5':'#99f6e4'}}>{priorities[String(r.data.priority) as keyof typeof priorities]}</span><span style={{fontSize:12,fontWeight:750,border:'1px solid currentColor',padding:'3px 7px',borderRadius:6,color:'#d1d5db'}}>{phases[r.status]}</span></div>
            <span>{r.data.dueDate===today?'Due today':isDue(r)?'Overdue':'Due'}: {String(r.data.dueDate)}</span>
            {r.data.assignee&&<small>Assigned to {String(r.data.assignee)}</small>}
            <button type="button" aria-pressed={selected===r.id} onClick={()=>{setSelected(r.id);setFormError('')}} style={buttonStyles.secondary}>Open work order<span className="sr-only">: {r.title}</span></button>
          </li>)}
        </ul>
      </section>
      <div style={{display:'grid',alignContent:'start',gap:space.md}}>
        {record && <section style={panel} aria-label="Work order details" id="property-work-order-detail" tabIndex={-1}>
          <h2 style={{margin:0}}>{record.title}</h2>
          <div>{unitLabel(record.data.unitId)} · {categories[String(record.data.category) as keyof typeof categories]}</div>
          {assetReference(record)}
          <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{String(record.data.description)}</p>
          {record.data.scheduledDate&&<span>Scheduled: {String(record.data.scheduledDate)}</span>}
          {record.data.resolution&&<span>Resolution: {String(record.data.resolution)}</span>}
          {record.data.reviewNote&&<span>Last review note: {String(record.data.reviewNote)}</span>}
          {preventiveOrigin(record)}
          {canWrite&&['scheduled','awaiting_acceptance'].includes(record.status)&&activeUnits.filter(unit=>unit.id===record.data.unitId).map(unit=>
            <PropertyInternalMaintenance key={record.id+':'+record.version+':'+unit.version} unit={unit} work={record} canManage={ops.canManage} disabled={!canEdit} onChanged={()=>ops.reload()}/>)}

          {canWrite&&ops.canManage&&['scheduled','awaiting_acceptance'].includes(record.status)&&activeUnits.filter(unit=>unit.id===record.data.unitId).map(unit=><PropertyNativeVendorCloseout key={'vendor:'+record.id+':'+record.version+':'+unit.version} unit={unit} work={record} disabled={!canEdit} onChanged={()=>ops.reload()}/>)}

          {canWrite&&ops.canManage&&['reported','assigned'].includes(record.status)&&!record.data.assetId&&!['Preventive inspection work order','Corrective follow-up after preventive inspection'].includes(record.title)&&<details key={record.id+':triage:'+record.version}><summary>Review and correct unstarted work triage</summary>
            <form style={field} onSubmit={e=>void submit(e,async form=>{
              if(form.get('triageConfirmed')!=='on')throw new Error('Confirm the exact revised internal triage.');
              const data={category:value(form,'triageCategory'),priority:value(form,'triagePriority'),dueDate:value(form,'triageDue'),...(record.status==='assigned'?{assignee:value(form,'triageAssignee')}:{})};
              if(Object.entries(data).every(([k,v])=>record.data[k]===v))throw new Error('Choose at least one actual triage change.');
              await patch(record,record.status,data,value(form,'triageReason'));
            },false)}>
              <p>Correct the current internal category, urgency, deadline or mistaken staff text before work begins. Unit, stage, original report and scheduling stay unchanged. No notice or dispatch is sent.</p>
              <label style={field}>Reviewed category<select name="triageCategory" defaultValue={String(record.data.category)} required disabled={!canEdit}>{Object.entries(categories).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label>
              <label style={field}>Reviewed priority<select name="triagePriority" defaultValue={String(record.data.priority)} required disabled={!canEdit}>{Object.entries(priorities).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label>
              <label style={field}>Reviewed internal due date<input type="date" name="triageDue" defaultValue={String(record.data.dueDate)} required disabled={!canEdit}/></label>
              {record.status==='assigned'&&<label style={field}>Correct responsible staff or vendor text<input name="triageAssignee" required maxLength={120} defaultValue={String(record.data.assignee??'')} disabled={!canEdit}/></label>}
              <label style={field}>Reason for correcting internal triage<textarea name="triageReason" required minLength={8} maxLength={500} rows={3} disabled={!canEdit}/></label>
              <label><input type="checkbox" name="triageConfirmed" required disabled={!canEdit}/> Confirm reviewed operational changes only.</label><button style={buttonStyles.primary} disabled={!canEdit}>Save reviewed triage</button>
            </form></details>}
          {canWrite&&record.status==='reported'&&<form style={field} key={record.id+'-assignment'} onSubmit={e=>void submit(e,form=>patch(record,'assigned',{assignee:value(form,'assignee')}))}>
            <label style={field}>Responsible staff member or vendor<input required name="assignee" maxLength={120}/></label>
            <button disabled={!canEdit} style={buttonStyles.primary}>Assign work order</button>
          </form>}
          {canWrite&&record.status==='assigned'&&<form style={field} key={record.id+'-schedule'} onSubmit={e=>void submit(e,form=>patch(record,'scheduled',{scheduledDate:value(form,'date')}))}>
            <label style={field}>Scheduled work date<input name="date" type="date" required/></label>
            <button disabled={!canEdit} style={buttonStyles.primary}>Schedule work</button>
          </form>}
          {canWrite&&record.status==='scheduled'&&<details key={record.id+'-reschedule'}>
            <summary>Change visit date</summary>
            <form style={field} key={record.id+':'+String(record.data.scheduledDate)} onSubmit={e=>void submit(e,async form=>{
              const next=value(form,'date');
              if(next===record.data.scheduledDate)return;
              await patch(record,'scheduled',{scheduledDate:next});
            },false)}>
              <label style={field}>New visit date<input name="date" type="date" required defaultValue={String(record.data.scheduledDate)}/></label>
              <small>This changes the visit date, not the work-order deadline.</small>
              <button disabled={!canEdit} style={buttonStyles.primary}>Save new visit date</button>
            </form>
          </details>}
          {canWrite&&record.status==='scheduled'&&<form style={field} key={record.id+'-resolution'} onSubmit={e=>void submit(e,form=>patch(record,'awaiting_acceptance',{resolution:value(form,'resolution')}))}>
            <label style={field}>Work completed and items to verify<textarea name="resolution" required maxLength={2000} rows={3}/></label>
            <button style={buttonStyles.primary} disabled={!canEdit}>Submit for acceptance</button>
          </form>}
          {canWrite&&record.status==='awaiting_acceptance'&&!ops.canManage&&<p>A manager must review the submitted work. You can view the pending resolution.</p>}
          {canWrite&&ops.canManage&&record.status==='awaiting_acceptance'&&<form style={field} key={record.id+'-acceptance'} onSubmit={e=>{
            const action=(e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
            void submit(e,async form=>{
              const note=value(form,'note');
              if(!note)throw new Error('Enter a review note.');
              if(action==='return') return patch(record,'scheduled',{reviewNote:note,resolution:null});
              await patch(record,'accepted',{reviewNote:note});
              setSelected('');setAcceptedFocus(record.id);setMode('Accepted history');
            });
          }}>
            <label style={field}>Review outcome or rework needed<textarea name="note" required maxLength={1000} rows={3}/></label>
            <div style={cluster}><button disabled={!canEdit} value="accept" style={buttonStyles.primary}>Accept completed work</button><button disabled={!canEdit} value="return" style={buttonStyles.secondary}>Send back for rework</button></div>
          </form>}
          {ops.canManage&&canWrite&&typeof record.data.unitId==='string'&&<PropertyOperationsBlockerDesk
            key={tenantId+':'+record.id+':'+record.version} tenantId={tenantId} unitId={record.data.unitId} workId={record.id} workOptions={open.filter(r=>r.tenantId===tenantId&&['reported','assigned','scheduled','awaiting_acceptance'].includes(r.status)&&activeUnits.some(u=>u.id===r.data.unitId)).map(r=>({unitId:String(r.data.unitId),workId:r.id,workVersion:r.version,label:r.title+' | '+unitLabel(r.data.unitId)}))}/>}
          <button type="button" style={buttonStyles.secondary} onClick={()=>setSelected('')}>Close work order</button>
        </section>}
        {canWrite&&ops.canManage&&<PropertyMaintenanceIntakeBatch tenantId={tenantId} units={activeUnits} disabled={!canEdit} onChanged={()=>ops.reload()}/>}
        {canWrite&&<form style={panel} aria-label="Report an issue" onReset={event=>{
          const category=event.currentTarget.elements.namedItem('category');
          if(category instanceof HTMLSelectElement)delete category.dataset.chosen;
        }} onSubmit={e=>void submit(e,async form=>{
          if(getActiveTenantId()!==tenantId||!activeUnits.some(unit=>unit.id===value(form,'unit')))throw new Error('Select an active unit in this workspace.');
          const title=value(form,'title'),data={
            unitId:value(form,'unit'),category:value(form,'category'),priority:value(form,'priority'),
            description:value(form,'summary'),dueDate:value(form,'due'),assignee:null,scheduledDate:null,resolution:null,reviewNote:null,
          };
          await ops.create({kind:'maintenance',status:'reported',title,data},saved=>confirmsNewMaintenanceOrder(tenantId,title,data,ops.records.map(row=>row.id),saved));
        })}>
          <h2 style={{margin:0}}>Report an issue</h2>
          <div role="group" aria-label="Common issue starters" style={cluster}>
            {issueStarters.map(([title,category])=><button type="button" key={category} style={{...buttonStyles.secondary,minHeight:44}}
              disabled={!canEdit} onClick={event=>quickIssue(event,title,category)}>{title}</button>)}
          </div>
          <label style={field}>Linked unit<select name="unit" required defaultValue=""><option value="">Select a unit</option>{activeUnits.map(u=><option key={u.id} value={u.id}>{unitLabel(u.id)}</option>)}</select></label>
          {!activeUnits.length&&<button type="button" onClick={()=>setMode('Units')} style={buttonStyles.secondary}>Add your first unit</button>}
          <label style={field}>Issue title<input name="title" required minLength={2} maxLength={160}/></label>
          <label style={field}>Category<select name="category" defaultValue="other" onChange={event=>{event.currentTarget.dataset.chosen='yes';}}>{Object.entries(categories).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label>
          <label style={field}>Priority<select name="priority" defaultValue="standard">{Object.entries(priorities).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label>
          <div role="group" aria-label="Quick priority" style={cluster}>
            {Object.entries(priorities).map(([key,label])=><button type="button" key={key} style={{...buttonStyles.secondary,minHeight:44}}
              disabled={!canEdit} onClick={event=>quickIssueField(event,'priority',key)}>{label}</button>)}
          </div>
          <label style={field}>Due date<input name="due" type="date" required/></label>
          <div role="group" aria-label="Quick deadline" style={cluster}>
            {[[0,'Today'],[1,'Tomorrow'],[7,'In one week']].map(([offset,label])=>{
              const date=issueDueDay(today,Number(offset));
              return <button type="button" key={offset} style={{...buttonStyles.secondary,minHeight:44}} disabled={!canEdit||!date}
                onClick={event=>{if(date)quickIssueField(event,'due',date);}}>{label}</button>;
            })}
          </div>
          <label style={field}>What needs attention?<textarea name="summary" rows={3} required maxLength={2000}/></label>
          <button disabled={!canEdit||!activeUnits.length} style={buttonStyles.primary}>Add to due queue</button>
        </form>}
      </div>
    </div>}
    {mode==='Visit agenda'&&reviewTarget&&<p role="status">Checking the current work order and managed unit…</p>}
    {mode==='Visit agenda'&&reviewUnavailable&&<p role="alert">This exact work order changed, its unit is unavailable, or it is no longer awaiting manager acceptance. Review the refreshed agenda.</p>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&<section style={panel} aria-label="Maintenance visit agenda">
      <header><h2 style={{margin:0}}>Maintenance visit agenda</h2><p style={{marginBottom:0,color:semantic.textMuted}}>See scheduled visits by work date, then review completed work. A visit date is separate from the deadline.</p></header>
      <div style={split}>
        {([
          ['Scheduled today',visits.filter(r=>r.data.scheduledDate===today),'No visits scheduled today.'],
          ['Ready for acceptance',reviews,'No completed work waiting for review.'],
          ['Past scheduled date',visits.filter(r=>String(r.data.scheduledDate)<today),'No earlier visits still open.'],
          ['Upcoming visits',visits.filter(r=>String(r.data.scheduledDate)>today),'No upcoming visits scheduled.'],
        ] as const).map(([label,items,empty])=><section key={label} aria-label={label} style={{...panel,borderBlockStart:'3px solid '+(label==='Past scheduled date'?'#d97706':label==='Scheduled today'?'#0f766e':label==='Ready for acceptance'?'#64748b':'#94a3b8')}}>
          <h3 style={{margin:0}}>{label} ({items.length})</h3>
          {!items.length?<p style={{margin:0,color:semantic.textMuted}}>{empty}</p>:<ul style={{display:'grid',gap:space.sm,margin:0,padding:0,listStyle:'none'}}>
            {items.map(r=><li key={r.id} style={{...panel,borderInlineStart:'3px solid '+(label==='Past scheduled date'?'#d97706':'#0f766e')}}>
              <strong style={{overflowWrap:'anywhere'}}>{r.title}</strong>
              <span style={{overflowWrap:'anywhere'}}>{unitLabel(r.data.unitId)}</span>
              {r.status!=='awaiting_acceptance'&&<span>Owner: {String(r.data.assignee??'Unassigned')}</span>}
              <small>Scheduled: {String(r.data.scheduledDate)} · Due: {String(r.data.dueDate)}</small>
              <button type="button" style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}} disabled={r.status==='awaiting_acceptance'&&(!ops.canManage||ops.working||ops.refreshRequired||!!reviewTarget)} onClick={()=>r.status==='awaiting_acceptance'?reviewCurrent(r):openOrder(r.id)}>{r.status==='awaiting_acceptance'?'Review work':'Open visit'}<span className="sr-only">: {r.title}</span></button>
            </li>)}
          </ul>}
        </section>)}
      </div>
      {ops.canManage&&<PropertyScheduledHandoff key={'scheduled-handoff:'+tenantId} tenantId={tenantId} today={today}
        records={ops.records} disabled={ops.working||ops.refreshRequired||Boolean(reviewTarget)}/>}
    </section>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&canWrite&&<header style={{...panel,paddingBlock:12}}><h2 style={{margin:0}}>Visit work tools</h2><p style={{margin:0,color:semantic.textMuted}}>Record staff acknowledgments and progress, then handle exceptions and group actions.</p></header>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&canWrite&&<><PropertyInternalMaintenanceStaffBatch tenantId={tenantId} disabled={!canEdit} onChanged={()=>ops.reload()} acknowledge/><PropertyInternalMaintenanceStaffBatch tenantId={tenantId} disabled={!canEdit} onChanged={()=>ops.reload()}/><PropertyStaffCheckpointDesk tenantId={tenantId} disabled={!canEdit} onChanged={()=>ops.reload()} staff/></>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&ops.canManage&&canWrite&&<PropertyReleasedStaffWork tenantId={tenantId} records={ops.records} disabled={!canEdit} onOpen={openOrder}/>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&ops.canManage&&canWrite&&<PropertyStaffCheckpointDesk tenantId={tenantId} disabled={!canEdit} onChanged={()=>ops.reload()}/>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&ops.canManage&&canWrite&&<PropertyStaffRescheduleBatch tenantId={tenantId} disabled={!canEdit} onChanged={()=>ops.reload()}/>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&ops.canManage&&canWrite&&<PropertyInternalMaintenanceBatch tenantId={tenantId} visits={open.filter(row=>['reported','assigned','scheduled'].includes(row.status))} units={activeUnits} disabled={!canEdit} onChanged={()=>ops.reload()}/>}
    {!ops.loading&&!ops.error&&mode==='Visit agenda'&&ops.canManage&&canWrite&&<PropertyInternalMaintenanceAcceptanceBatch tenantId={tenantId} reviews={reviews} units={activeUnits} disabled={!canEdit} onChanged={()=>ops.reload()}/>}
    {!ops.loading&&!ops.error&&mode==='Units'&&<div style={split}>
      <section style={panel} aria-label="Unit directory"><h2 style={{margin:0}}>Unit directory</h2>
        {!units.length&&<p>No units in this organization's workspace.</p>}{units.map(u=><article key={u.id} style={panel}><strong>{unitLabel(u.id)}</strong><span>{open.filter(r=>r.data.unitId===u.id).length} open orders</span><button type="button" style={buttonStyles.secondary} onClick={()=>{setUnitFilter(u.id);setFilter('all');setMode('Work orders')}}>View unit queue</button></article>)}
      </section>
      {canWrite&&ops.canManage&&<PropertyUnitTimeZoneBatch tenantId={tenantId} disabled={!canEdit}/>}
      {canWrite&&ops.canManage&&<PropertyUnitIntake tenantId={tenantId} disabled={!canEdit} onChanged={()=>ops.reload()}/>}
      {canWrite&&<form style={panel} onSubmit={e=>void submit(e,form=>ops.create({kind:'unit',status:'active',title:value(form,'property')+' / '+value(form,'code'),data:{propertyName:value(form,'property'),unitCode:value(form,'code')}}))}>
        <h2 style={{margin:0}}>Register a unit</h2>
        <label style={field}>Association or property name<input required name="property" maxLength={110}/></label>
        <label style={field}>Unit or shared-area code<input required name="code" maxLength={45}/></label>
        <small>Common areas can be tracked under their own unit code. Do not enter access codes.</small>
        <button disabled={!canEdit} style={buttonStyles.primary}>Save unit</button>
      </form>}
    </div>}
    {!ops.loading&&!ops.error&&ops.canManage&&mode==='Assets'&&<PropertyAssetRegister key={'property-asset-register:'+tenantId} tenantId={tenantId} ops={ops} canEdit={canEdit} onOpenOrder={openAssetOrder}/>}
    {!ops.loading&&!ops.error&&mode==='Accepted history'&&<section style={panel} aria-label="Accepted maintenance history"><h2 style={{margin:0}}>Accepted work</h2>
      {!history.length&&<p>No work orders have been accepted.</p>}
      {history.map(r=><article key={r.id} id={'property-accepted-work-'+r.id} tabIndex={-1} style={panel}><strong>{r.title}</strong><span>{unitLabel(r.data.unitId)} · {String(r.data.assignee)} · scheduled {String(r.data.scheduledDate)}</span>{assetReference(r)}<span>Resolution: {String(r.data.resolution)}</span><span>Acceptance note: {String(r.data.reviewNote)}</span>{preventiveOrigin(r)}{canWrite&&activeUnits.filter(unit=>unit.id===r.data.unitId).map(unit=><PropertyInternalMaintenance key={r.id+':'+r.version+':'+unit.version} unit={unit} work={r} canManage={ops.canManage} disabled={!canEdit} onChanged={()=>ops.reload()}/>)}{canWrite&&ops.canManage&&activeUnits.filter(unit=>unit.id===r.data.unitId).map(unit=><PropertyNativeVendorCloseout key={'vendor:'+r.id+':'+r.version+':'+unit.version} unit={unit} work={r} disabled={!canEdit} onChanged={()=>ops.reload()}/>)}</article>)}
    </section>}
  </section>;
}
