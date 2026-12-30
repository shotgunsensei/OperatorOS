'use client';
import {ConstructionMyPacketCollection} from './ConstructionPacketCollection';
import {ConstructionPacketReviewWorkday} from './ConstructionPacketReviewWorkday';
import {ConstructionPermitConditions} from './ConstructionPermitConditions';
import {ConstructionProjectResponsibility,ConstructionProjectResponsibilityQueue} from './ConstructionProjectResponsibility';
import {ConstructionProjectSelections} from './ConstructionProjectSelections';
import {ConstructionJobDocuments} from './ConstructionJobDocuments';
import {ConstructionSiteContacts} from './ConstructionSiteContacts';
import {ConstructionTurnoverKit} from './ConstructionTurnoverKit';
import {ConstructionTurnoverFieldWork} from './ConstructionTurnoverFieldWork';
import {ConstructionTurnoverSignoffIntake} from './ConstructionTurnoverSignoffIntake';

import { useEffect, useRef, useState, type FormEvent, type CSSProperties } from 'react';
import { ClipboardList, HardHat, CalendarDays, FileCheck2, Wrench, FolderOpen, RefreshCw, Plus } from 'lucide-react';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import { ConstructionSubcontractorReviewDesk } from './ConstructionSubcontractorReviewDesk';
import { ConstructionFieldDay } from './ConstructionFieldDay';
import { ConstructionMyWorkOrders } from './ConstructionMyWorkOrders';
import { ConstructionSubcontractorOrders } from './ConstructionSubcontractorOrders';
import { EquipmentExpiryWorkbench } from './EquipmentExpiryWorkbench';
import { ConstructionEquipmentWarranty } from './ConstructionEquipmentWarranty';
import {ConstructionMaintenanceWorkday} from './ConstructionMaintenanceWorkday';
import {ConstructionMaintenanceReviewWorkday} from './ConstructionMaintenanceReviewWorkday';
import { ConstructionWarrantyClock } from './ConstructionWarrantyClock';
import { ConstructionCallbackDaily } from './ConstructionCallbackDaily';
import {ConstructionWarrantyContactWork} from './ConstructionWarrantyContactWork';
import { ConstructionCallbackTriage } from './ConstructionCallbackTriage';
import { ConstructionWarrantyEvidenceReview } from './ConstructionWarrantyEvidenceReview';
import { ConstructionWarrantyDuplicates } from './ConstructionWarrantyDuplicates';
import { ConstructionWarrantyReviewWork } from './ConstructionWarrantyReviewWork';
import { ConstructionWarrantyResolutionWork } from './ConstructionWarrantyResolutionWork';
import { ConstructionMyWarrantyService } from './ConstructionMyWarrantyService';
import { ConstructionWarrantyAssignedService } from './ConstructionWarrantyAssignedService';
import { ConstructionUnitPriceTemplates } from './ConstructionUnitPriceTemplates';
import { ConstructionEstimateRevisions } from './ConstructionEstimateRevisions';
import { ConstructionEstimateProposal } from './ConstructionEstimateProposal';
import { ConstructionDeadlineCollisions, ConstructionDeadlineFollowThroughInbox } from './ConstructionDeadlineCollisions';
import { ConstructionJurisdictionDeadlines } from './ConstructionJurisdictionDeadlines';
import { ConstructionExceptionDesk } from './ConstructionExceptionDesk';
import { ConstructionCostControls } from './ConstructionCostControls';
import { ConstructionMilestonePreview } from './ConstructionMilestonePreview';
import { ConstructionCrewReviewWork } from './ConstructionCrewReviewWork';
import { ConstructionPersonalCrewWork } from './ConstructionPersonalCrewWork';
import { ConstructionCrewAgenda } from './ConstructionCrewAgenda';
import { ConstructionCrewDispatch } from './ConstructionCrewDispatch';
import { ConstructionResourceScheduling } from './ConstructionResourceScheduling';
import { ConstructionMissingPacketWork } from './ConstructionMissingPacketWork';
import { ConstructionSubmissionPacket } from './ConstructionSubmissionPacket';
import { ConstructionPunchAgenda } from './ConstructionPunchAgenda';
import { ConstructionPunchList } from './ConstructionPunchList';
import { ConstructionProjectHold } from './ConstructionProjectHold';
import { ConstructionJobIntake } from './ConstructionJobIntake';
import { ConstructionInspectionSchedule } from './ConstructionInspectionSchedule';
import { ConstructionInspectionReadiness } from './ConstructionInspectionReadiness';
import { ConstructionPreinspectionDailyReview } from './ConstructionPreinspectionDailyReview';
import { ConstructionPreinspectionPlanningWork } from './ConstructionPreinspectionPlanningWork';
import { ConstructionPreinspectionPlan } from './ConstructionPreinspectionPlan';
import { ConstructionCorrectionReviewWork } from './ConstructionCorrectionReviewWork';
import { ConstructionMyCorrectionWork } from './ConstructionMyCorrectionWork';
import { ConstructionInspectionCorrections } from './ConstructionInspectionCorrections';
import {ConstructionJobSiteAssessments} from './ConstructionLeadSiteHandoff';
import { ConstructionTurnoverAssignmentGroup } from './ConstructionTurnoverAssignmentGroup';
import { ConstructionTurnoverSetup } from './ConstructionTurnoverSetup';
import { ConstructionCloseoutReadiness } from './ConstructionCloseoutReadiness';
import { ConstructionTurnoverPreparationReviewDesk } from './ConstructionTurnoverPreparationReviewDesk';
import { ConstructionTurnoverPlanningWork } from './ConstructionTurnoverPlanningWork';
import { ConstructionCloseoutReviewWork } from './ConstructionCloseoutReviewWork';
import { ConstructionPrivateCloseout } from './ConstructionPrivateCloseout';
import { useIndustryRecords } from './useIndustryRecords';
import { projectSource, turnoverPacket, downloadFieldReport, termIncludes, outstandingInspectionCorrections, estimateDollarsToCents, estimateTotalCents } from './field-service-reports';
import bench from './service-field-workspaces.module.css';
import workflow from './permit-warranty-workflow.module.css';
import { ConstructionChangeOrderPlanner } from './ConstructionChangeOrderPlanner';

const panel = { ...cardStyle, padding: space.lg };
const grid = { display: 'grid', gap: space.md, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,310px),1fr))' };
const stack = { display: 'grid', gap: space.sm };
const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap' as const, gap: space.sm };
const soft = { color: semantic.textMuted };
const titleOf = (status: string) => status.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const formatEstimate = (cents: number) => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
const value = (data: FormData, key: string) => String(data.get(key) ?? '');
type Data = Record<string, string | number | boolean | null>;
import { HomeownerDefectIntake } from './HomeownerDefectIntake';
import { ConstructionHomeownerScheduleStage } from './ConstructionHomeownerScheduleStage';

type Tab = 'field' | 'closeout' | 'warranty' | 'estimates' | 'crew';

export default function ConstructionOperations({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const { records, loading, error, working, canManage, reload, create, update } = useIndustryRecords('permit-warranty', tenantId, canWrite);
  const [projectId, setProjectId] = useState('');
  const [projectSearch,setProjectSearch]=useState('');
  const projectSearchInput=useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<Tab>('field');
  // The workspace reload clears records and rechecks permissions. Restore only
  // the just-confirmed, still exact inspection when those records return.
  const [inspectionMove,setInspectionMove]=useState<{tenant:string;project:string;inspection:string;version:number;notice:string}>();
  const [showProject, setShowProject] = useState(false);
  const [showIntake, setShowIntake] = useState(false);
  const [showCallbackDaily,setShowCallbackDaily]=useState(false);
  const [showCloseoutReviewWork,setShowCloseoutReviewWork]=useState(false);
  const [showWarrantyResolution,setShowWarrantyResolution]=useState(false);
  const [showWarrantyReview,setShowWarrantyReview]=useState(false),[warrantyReviewPending,setWarrantyReviewPending]=useState(false);
  const [showExceptions,setShowExceptions]=useState(false);
  const [showMissingPacketWork,setShowMissingPacketWork]=useState(false);
  const [showMyPacketCollection,setShowMyPacketCollection]=useState(false);
  const [showCrewAgenda,setShowCrewAgenda]=useState(false);
  const [showPersonalCrew,setShowPersonalCrew]=useState(false);
  const [showMyWarrantyService,setShowMyWarrantyService]=useState(false);
  const [showFieldDay,setShowFieldDay]=useState(false),[fieldDayPending,setFieldDayPending]=useState(false);
  const [showCrewReview,setShowCrewReview]=useState(false);
  const [showPunchAgenda,setShowPunchAgenda]=useState(false);
  const [showMyCorrections,setShowMyCorrections]=useState(false);
  const [showCorrectionReviews,setShowCorrectionReviews]=useState(false);
  const [showPreinspectionDaily,setShowPreinspectionDaily]=useState(false);
  const [showPreinspectionPlanning,setShowPreinspectionPlanning]=useState(false);
  const [showEquipmentWorkbench,setShowEquipmentWorkbench]=useState(false);
  const [localError, setLocalError] = useState('');
  const [selectedPermit, setSelectedPermit] = useState('');
  const [packetPermit,setPacketPermit]=useState('');
  const [costEstimate,setCostEstimate]=useState('');
  const [revisionEstimate,setRevisionEstimate]=useState('');
  const [unitEstimate,setUnitEstimate]=useState('');
  const [activeServiceClaim,setActiveServiceClaim]=useState('');
  const [showWorkOrders,setShowWorkOrders]=useState(false);
  const [showMyWorkOrders,setShowMyWorkOrders]=useState(false);
  const [showSubcontractorReviews,setShowSubcontractorReviews]=useState(false);
  const [commitmentScope, setCommitmentScope] = useState('all');
  const [showAllCommitments, setShowAllCommitments] = useState(false);
  const [jump, setJump] = useState<{id:string}>();
  const [exceptionFocus,setExceptionFocus]=useState<{tenantId:string;jobId:string;id:string;version:number;due:string;
    kind:'permit'|'warranty'|'crew'|'inspection'|'project';permitId?:string|null}>();
  useEffect(()=>{
    if(!exceptionFocus||loading)return;
    setExceptionFocus(undefined);
    const {kind}=exceptionFocus;
    const nativeKind=kind==='crew'?'crew_milestone':kind;
    const openStages=kind==='permit'?['pending','submitted','denied']:
      kind==='warranty'?['reported','scheduled']:kind==='inspection'?['scheduled']:kind==='project'?['on_hold']:['scheduled','in_progress','blocked'];
    const current=records.filter(record=>record.id===exceptionFocus.id&&record.tenantId===tenantId&&record.kind===nativeKind&&
      (kind==='project'?record.id===exceptionFocus.jobId:kind==='inspection'?record.data.permitId===exceptionFocus.permitId:record.data.projectId===exceptionFocus.jobId)&&record.version===exceptionFocus.version&&
      record.data[kind==='permit'?'nextDate':kind==='inspection'?'date':kind==='project'?'targetDate':'due']===exceptionFocus.due&&openStages.includes(record.status));
    const hasExactJob=records.some(record=>record.id===exceptionFocus.jobId&&record.tenantId===tenantId&&record.kind==='project');
    const linkedInspection=kind!=='inspection'||(records.some(record=>record.kind==='permit'&&record.id===exceptionFocus.permitId&&record.data.projectId===exceptionFocus.jobId)&&!records.some(record=>record.kind==='inspection_attempt'&&record.data.inspectionId===exceptionFocus.id&&String(record.data.occurred)>=exceptionFocus.due));
    if(!linkedInspection||exceptionFocus.tenantId!==tenantId||!canManage||error||current.length!==1||!hasExactJob){
      setLocalError(kind==='permit'?'The permit follow-up changed or is no longer accessible. Refresh the exception desk.':
        'This follow-up changed or is no longer accessible. Refresh the exception desk.');
      return;
    }
    setProjectId(exceptionFocus.jobId);setSelectedPermit(kind==='permit'?exceptionFocus.id:kind==='inspection'?exceptionFocus.permitId??'':'');setPacketPermit('');
    setTab(kind==='crew'||kind==='warranty'?kind:'field');
    setShowExceptions(false);setJump({id:exceptionFocus.id});
  },[exceptionFocus,loading,records,tenantId,canManage,error]);
  const [evidenceJump,setEvidenceJump]=useState<{tenantId:string;projectId:string;inspectionId:string}>();
  const [recordedVisit,setRecordedVisit]=useState<{tenantId:string;projectId:string;inspectionId:string;attemptId:string;version:number}>();
  const recordedVisitTarget=useRef<HTMLLIElement>(null);
  useEffect(()=>{
    if(!recordedVisit)return;
    const node=recordedVisitTarget.current,details=node?.closest('details');
    if(node&&details){details.open=true;node.focus();}
    setRecordedVisit(undefined);
  },[recordedVisit]);
  const evidenceTarget=useRef<HTMLInputElement>(null);
  const [readinessJump,setReadinessJump]=useState<{tenantId:string;projectId:string;inspectionId:string;correction:{id:string;version:number}}>();
  useEffect(()=>{
    if(evidenceJump&&evidenceTarget.current){
      const details=evidenceTarget.current.closest('details');
      if(details){details.open=true;evidenceTarget.current.focus();}
    }
  },[evidenceJump]);
  useEffect(() => { if(jump) document.getElementById('construction-record-'+jump.id)?.focus(); }, [jump,records]);
  const projects = records.filter(item => item.kind === 'project');
  // Pick a default only on the first successful load. A later refresh can
  // remove access to that job; never quietly open a different job in its place.
  const firstProjectId = projects[0]?.id;
  useEffect(() => {
    if (!projectId && firstProjectId && !loading && !error) setProjectId(firstProjectId);
  }, [projectId, firstProjectId, loading, error]);
  const selected = loading || error ? undefined : projects.find(item => item.id === (projectId || firstProjectId));
  const projectUnavailable = Boolean(projectId && !selected && !loading && !error);
  const projectWords=projectSearch.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matchedProjects=projectWords.length?projects.filter(item=>{
    const searchable=(item.title+' '+String(item.data.site??'')).toLocaleLowerCase();
    return projectWords.every(word=>searchable.includes(word));
  }):projects;
  const selectedOutsideSearch=selected&&!matchedProjects.some(item=>item.id===selected.id)?selected:undefined;
  const permits = records.filter(item => item.kind === 'permit' && item.data.projectId === selected?.id);
  const inspections = records.filter(item => item.kind === 'inspection' && permits.some(permit => permit.id === item.data.permitId));
  const checklist = records.filter(item => item.kind === 'closeout' && item.data.projectId === selected?.id);
  const claims = records.filter(item => item.kind === 'warranty' && item.data.projectId === selected?.id);
  const history = selected ? projectSource(selected, records) : undefined;
  const corrections = outstandingInspectionCorrections(history?.attempts ?? []);
  const projectNames = new Map(projects.map(project => [project.id, project.title]));
  const permitProjects = new Map(records.filter(item => item.kind === 'permit').map(item => [item.id, String(item.data.projectId ?? '')]));
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
  const waiting = records.flatMap(item => {
    let area:Tab, date:unknown, label:string;
    const permitId = item.kind === 'inspection' ? String(item.data.permitId ?? '') : '';
    const jobId = permitId ? permitProjects.get(permitId) : String(item.data.projectId ?? '');
    if (!jobId || !projectNames.has(jobId) || (commitmentScope==='project' && jobId!==selected?.id)) return [];
    if (item.kind==='permit' && item.status!=='issued') { area='field'; date=item.data.nextDate; label='Permit'; }
    else if (item.kind==='inspection' && item.status!=='passed') { area='field'; date=item.data.date; label='Inspection'; }
    else if (item.kind==='crew_milestone' && item.status!=='complete') { area='crew'; date=item.data.due; label='Crew milestone'; }
    else if (item.kind==='closeout' && item.status==='open') { area='closeout'; date=item.data.due; label='Sign-off'; }
    else if (item.kind==='warranty' && item.status!=='resolved') { area='warranty'; date=item.data.due; label='Warranty'; }
    else return [];
    const due=typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)?date:'';
    if(commitmentScope==='due'&&(!due||due>today))return [];
    return [{ id:item.id, title:item.title, status:titleOf(item.status), jobId, permitId, area, due, label }];
  }).sort((a,b)=>(a.due||'9999-99-99').localeCompare(b.due||'9999-99-99')||a.title.localeCompare(b.title));
  const disabled = working || loading;

  async function run(action: () => Promise<unknown>) {
    setLocalError('');
    try { await action(); } catch (err) { setLocalError(err instanceof Error ? err.message : 'The change was not saved.'); }
  }

  function add(event: FormEvent<HTMLFormElement>, kind: string, status: string, details: (form: FormData) => Data, then?: (id: string) => void) {
    event.preventDefault();
    const target = event.currentTarget;
    const fields = new FormData(target);
    void run(async () => {
      const saved = await create({ kind, status, title: value(fields, 'title'), data: details(fields) });
      target.reset();
      if (saved) then?.(saved.id);
    });
  }

  function afterSubmit(event: FormEvent<HTMLFormElement>, action: (form: FormData) => Promise<unknown>) {
    event.preventDefault();
    const target = event.currentTarget;
    const fields = new FormData(target);
    void run(async () => { await action(fields); target.reset(); });
  }

  return <section aria-label="Construction Operations" style={{ display: 'grid', gap: space.md }}>
    <header className={workflow.controlDesk}>
      <div className={workflow.commandHeader}>
        <div>
          <span className={workflow.kicker}>Permit &amp; Warranty · operations</span>
          <h2>Project Control Desk</h2>
          <p>Plan the crew, prepare inspections, finish turnover and resolve warranty work from the actual job records.</p>
        </div>
        <span className={workflow.commandImage} style={{'--permit-brand-image':'url(/app-brand/permit-warranty-thumbnail.webp)'} as CSSProperties} aria-hidden="true"/>
      </div>
      <div className={workflow.primaryActions}>
        <button type="button" style={buttonStyles.primary} aria-expanded={showFieldDay} disabled={fieldDayPending} onClick={()=>setShowFieldDay(v=>!v)}><HardHat size={17} aria-hidden="true"/>{showFieldDay?'Hide my field day':'My field day'}</button>
        {canWrite && <button type="button" style={buttonStyles.primary} aria-expanded={showProject} onClick={() => setShowProject(previous => !previous)}><Plus size={17} aria-hidden="true"/>{showProject ? 'Hide project form' : 'New project'}</button>}
        {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showIntake} onClick={()=>setShowIntake(value=>!value)}>{showIntake?'Hide lead intake':'Lead intake'}</button>}
        <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => { setLocalError(''); void reload(); }}><RefreshCw size={16} aria-hidden="true"/>Refresh</button>
      </div>
      {(projects.length>1||projectSearch)&&!loading&&<div style={stack}>
        <label style={stack}>Find loaded projects<input ref={projectSearchInput} type="search" maxLength={120}
          value={projectSearch} onChange={e=>setProjectSearch(e.target.value)} placeholder="Project name or site"
          style={{width:'min(100%, 24rem)',minWidth:0}}/></label>
        {projectSearch&&<div><button type="button" style={buttonStyles.secondary} onClick={()=>{
          setProjectSearch('');projectSearchInput.current?.focus();
        }}>Clear project search</button></div>}
        {projectWords.length>0&&matchedProjects.length===0&&<p role="status" style={{margin:0}}>
          No loaded projects match. {selected?'Your current project stays open.':null}
        </p>}
      </div>}
      <div className={workflow.projectSelector}>
        {projects.length > 0 && !loading && !error && <label style={{...stack,maxWidth:'100%',minWidth:0}}>Current project
          <select style={{maxWidth:'100%',minWidth:0}} value={selected?.id ?? ''} aria-describedby={projectUnavailable ? 'permit-project-unavailable' : undefined}
            onChange={e => { if(e.target.value){setProjectId(e.target.value);setSelectedPermit('');setPacketPermit('');} }}>
            {projectUnavailable&&<option value="" disabled>Choose a project</option>}
            {selectedOutsideSearch&&<option value={selectedOutsideSearch.id}>{selectedOutsideSearch.title} · {String(selectedOutsideSearch.data.site)} (current)</option>}
            {matchedProjects.map(project => <option key={project.id} value={project.id}>{project.title} · {String(project.data.site)}</option>)}
          </select></label>}
      </div>
    </header>
    {(error || localError) && <p role="alert">{localError || error}</p>}
    {loading && <p role="status">Loading project records…</p>}
    {showFieldDay&&<ConstructionFieldDay key={'field-day:'+tenantId} tenantId={tenantId} canWrite={canWrite} onWorkPending={setFieldDayPending} open={task=>{
      setProjectId(task.projectId);setSelectedPermit('');setPacketPermit('');setShowFieldDay(false);
      setTab(task.kind==='warranty'?'warranty':task.kind==='crew'||task.kind==='scope'?'crew':'field');setJump({id:task.targetId});
      if(task.kind==='warranty')setActiveServiceClaim(task.targetId);
      if(task.kind==='scope')setShowWorkOrders(true);
    }}/>}
      <div className={workflow.deskGroups}>
        <section className={workflow.deskGroup} aria-label="Your assigned work tools">
          <div className={workflow.groupHeader}><span className={workflow.groupIcon}><HardHat size={19} aria-hidden="true"/></span><div><h3>Your assigned work</h3><p>Open the original task or respond from your field day.</p></div></div>
          <div className={workflow.groupActions}>
          <button type="button" style={buttonStyles.secondary} aria-expanded={showMyPacketCollection} onClick={()=>setShowMyPacketCollection(v=>!v)}>{showMyPacketCollection?'Hide my document collection':'My assigned permit document collection'}</button>
          <button type="button" style={buttonStyles.secondary} aria-expanded={showPersonalCrew} onClick={()=>setShowPersonalCrew(v=>!v)}>{showPersonalCrew?'Hide my crew work':'My assigned crew work'}</button>
          <button type="button" style={buttonStyles.secondary} aria-expanded={showMyCorrections} onClick={()=>setShowMyCorrections(v=>!v)}>{showMyCorrections?'Hide my correction work':'My assigned inspection corrections'}</button>
          <button type="button" style={buttonStyles.secondary} aria-expanded={showMyWorkOrders} onClick={()=>setShowMyWorkOrders(v=>!v)}>{showMyWorkOrders?'Hide my work directions':'My assigned subcontractor work'}</button>
          <button type="button" style={buttonStyles.secondary} aria-expanded={showMyWarrantyService} onClick={()=>setShowMyWarrantyService(v=>!v)}>{showMyWarrantyService?'Hide my warranty visits':'My assigned warranty visits'}</button>
          </div>
        </section>
        <section className={workflow.deskGroup} aria-label="Permit & inspection tools">
          <div className={workflow.groupHeader}><span className={workflow.groupIcon}><ClipboardList size={19} aria-hidden="true"/></span><div><h3>Permit & inspection</h3><p>Prepare current documents, evidence and readiness.</p></div></div>
          <div className={workflow.groupActions}>
          <button type="button" style={buttonStyles.secondary} aria-expanded={showExceptions}
          onClick={()=>setShowExceptions(value=>!value)}>{showExceptions?'Hide job exceptions':'Job exceptions'}</button>
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showMissingPacketWork} onClick={()=>setShowMissingPacketWork(v=>!v)}>{showMissingPacketWork?'Hide missing packet references':'Complete missing permit packet references'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showPreinspectionPlanning} onClick={()=>setShowPreinspectionPlanning(v=>!v)}>{showPreinspectionPlanning?'Hide readiness planning':'Plan readiness for upcoming inspections'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showPreinspectionDaily} onClick={()=>setShowPreinspectionDaily(v=>!v)}>{showPreinspectionDaily?'Hide inspection review queue':'Inspection preparation across jobs'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showCorrectionReviews} onClick={()=>setShowCorrectionReviews(v=>!v)}>{showCorrectionReviews?'Hide correction reviews':'Review submitted corrections across jobs'}</button>}
          <button type="button" style={buttonStyles.secondary} aria-expanded={showPunchAgenda} onClick={()=>setShowPunchAgenda(v=>!v)}>{showPunchAgenda?'Hide daily punch desk':'Punch work across jobs'}</button>
          </div>
        </section>
        {canManage&&<section className={workflow.deskGroup} aria-label="Crew & turnover tools">
          <div className={workflow.groupHeader}><span className={workflow.groupIcon}><CalendarDays size={19} aria-hidden="true"/></span><div><h3>Crew & turnover</h3><p>Plan visits and independent completion reviews.</p></div></div>
          <div className={workflow.groupActions}>
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showCrewAgenda}
          onClick={()=>setShowCrewAgenda(value=>!value)}>{showCrewAgenda?'Hide crew agenda':'Crew across jobs'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showCrewReview} onClick={()=>setShowCrewReview(v=>!v)}>{showCrewReview?'Hide crew completion review':'Crew completion review across jobs'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showSubcontractorReviews} onClick={()=>setShowSubcontractorReviews(v=>!v)}>{showSubcontractorReviews?'Hide subcontractor review desk':'Review subcontractor completions across jobs'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showCloseoutReviewWork} onClick={()=>setShowCloseoutReviewWork(v=>!v)}>{showCloseoutReviewWork?'Hide independent closeout reviews':'Review closeout packets across jobs'}</button>}
          </div>
        </section>}
        {canManage&&<section className={workflow.deskGroup} aria-label="Warranty & equipment tools">
          <div className={workflow.groupHeader}><span className={workflow.groupIcon}><Wrench size={19} aria-hidden="true"/></span><div><h3>Warranty & equipment</h3><p>Triage, review and close actual service records.</p></div></div>
          <div className={workflow.groupActions}>
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showCallbackDaily} onClick={()=>setShowCallbackDaily(v=>!v)}>{showCallbackDaily?'Hide callback triage desk':'Callback triage across jobs'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showWarrantyReview} disabled={warrantyReviewPending} onClick={()=>setShowWarrantyReview(v=>!v)}>{showWarrantyReview?'Hide warranty visit review':'Review warranty visits across jobs'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showWarrantyResolution} onClick={()=>setShowWarrantyResolution(v=>!v)}>{showWarrantyResolution?'Hide accepted warranty resolutions':'Resolve accepted warranty callbacks'}</button>}
          {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={showEquipmentWorkbench}
          onClick={()=>setShowEquipmentWorkbench(value=>!value)}>{showEquipmentWorkbench?'Hide equipment date checks':'Equipment date checks'}</button>}

          </div>
        </section>}
      </div>

    {canManage&&<section className={workflow.workdayRail} aria-label="Current manager workday">
      <div className={workflow.workdayHeader}>
        <span className={workflow.groupIcon}><ClipboardList size={19} aria-hidden="true"/></span>
        <div><span className={workflow.kicker}>Operations · workday</span><h3>Current review and maintenance</h3><p>Open the applicable desk, load current records and act on actual work without leaving this page.</p></div>
      </div>
      <div className={workflow.workdayGrid}>
        <div className={workflow.workdayLane}>
          <span className={workflow.workdayStage}>01 · Permit documents</span>
          <ConstructionPacketReviewWorkday key={'packet-review-workday:'+tenantId} tenantId={tenantId} canWrite={canWrite}/>
        </div>
        <div className={workflow.workdayLane}>
          <span className={workflow.workdayStage}>02 · Assigned maintenance</span>
          <ConstructionMaintenanceWorkday key={'maintenance-workday:'+tenantId} tenantId={tenantId} canWrite={canWrite}/>
        </div>
        <div className={workflow.workdayLane}>
          <span className={workflow.workdayStage}>03 · Independent service review</span>
          <ConstructionMaintenanceReviewWorkday key={'maintenance-review-workday:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={id=>{setProjectId(id);setTab('warranty');}}/>
        </div>
      </div>
    </section>}
    {showExceptions&&<ConstructionExceptionDesk key={'job-exceptions:'+tenantId} tenantId={tenantId} canManage={canManage} canWrite={canWrite}
      open={row=>{
        if(row.kind!=='correction'){
          if(disabled||!canManage||row.version===undefined||!row.due)return;
          setLocalError('');setExceptionFocus({tenantId,jobId:row.jobId,id:row.id,version:row.version,due:row.due,kind:row.kind,permitId:row.permitId});reload();return;
        }
        setProjectId(row.jobId);setSelectedPermit('');setPacketPermit('');setTab('field');
        setShowExceptions(false);setJump({id:row.id});}}/>}
    {showCloseoutReviewWork&&canManage&&<><ConstructionTurnoverPlanningWork key={'turnover-planning-work:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={job=>{setProjectId(job);setTab('closeout');setShowCloseoutReviewWork(false);}}/><ConstructionTurnoverPreparationReviewDesk key={'turnover-preparation-review:'+tenantId} tenantId={tenantId} canWrite={canWrite}/><ConstructionCloseoutReviewWork key={'closeout-review-work:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={job=>{setProjectId(job);setTab('closeout');setShowCloseoutReviewWork(false);}}/></>}
    {showWarrantyReview&&canManage&&<ConstructionWarrantyReviewWork key={'warranty-review:'+tenantId} tenantId={tenantId} canWrite={canWrite} onPending={setWarrantyReviewPending}/>}
    {showWarrantyResolution&&canManage&&<ConstructionWarrantyResolutionWork key={'warranty-resolution:'+tenantId} tenantId={tenantId} canWrite={canWrite}
      openJob={(job,id)=>{setProjectId(job);setTab('warranty');setShowWarrantyResolution(false);setJump({id});setActiveServiceClaim(id);}}/>}
    {showCallbackDaily&&canManage&&<ConstructionCallbackDaily key={'callback-daily:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={(job,id)=>{setProjectId(job);setTab('warranty');setShowCallbackDaily(false);setJump({id});}}/>}
    {showEquipmentWorkbench&&canManage&&<EquipmentExpiryWorkbench key={"equipment-work:"+tenantId} tenantId={tenantId} canWrite={canWrite}/>}
    {showMissingPacketWork&&canManage&&<ConstructionMissingPacketWork key={'missing-packet:'+tenantId} tenantId={tenantId} canWrite={canWrite}
      openPermit={(job,id)=>{setProjectId(job);setSelectedPermit(id);setPacketPermit(id);setTab('field');setShowMissingPacketWork(false);setJump({id});}}/>}
    {showPreinspectionPlanning&&canManage&&<ConstructionPreinspectionPlanningWork key={'prep-planning:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={(job,id,permit)=>{setProjectId(job);setSelectedPermit(permit);setPacketPermit('');setTab('field');setShowPreinspectionPlanning(false);setJump({id});}}/>}
    {showPreinspectionDaily&&canManage&&<ConstructionPreinspectionDailyReview key={'prep-daily:'+tenantId} tenantId={tenantId} canWrite={canWrite}
      openJob={(job,id,permit)=>{setProjectId(job);setSelectedPermit(permit);setPacketPermit('');setTab('field');setShowPreinspectionDaily(false);setJump({id});}}/>}
    {showPunchAgenda&&<ConstructionPunchAgenda key={'punch-agenda:'+tenantId} tenantId={tenantId} canWrite={canWrite} canManage={canManage}
      openJob={(job,id)=>{setProjectId(job);setSelectedPermit('');setPacketPermit('');setTab('field');setShowPunchAgenda(false);setJump({id});}}/>}
    {showCorrectionReviews&&canManage&&<ConstructionCorrectionReviewWork key={'correction-reviews:'+tenantId} tenantId={tenantId} canWrite={canWrite}
      openJob={(job,id)=>{setProjectId(job);setSelectedPermit('');setPacketPermit('');setTab('field');setShowCorrectionReviews(false);setJump({id});}}/>}
    {showMyPacketCollection&&<ConstructionMyPacketCollection key={'my-packet-collection:'+tenantId} tenantId={tenantId} canWrite={canWrite}/>}
    {showMyCorrections&&<ConstructionMyCorrectionWork key={'my-corrections:'+tenantId} tenantId={tenantId} canWrite={canWrite}
      openJob={(job,id)=>{setProjectId(job);setSelectedPermit('');setPacketPermit('');setTab('field');setShowMyCorrections(false);setJump({id});}}/>}
    {showSubcontractorReviews&&canManage&&<ConstructionSubcontractorReviewDesk key={'subcontractor-review:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={id=>{setProjectId(id);setTab('crew');setShowWorkOrders(true);setShowSubcontractorReviews(false);}}/>}
    {showMyWorkOrders&&<ConstructionMyWorkOrders key={'my-work-orders:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={id=>{setProjectId(id);setTab('crew');setShowWorkOrders(true);setShowMyWorkOrders(false);}}/>}
    {showMyWarrantyService&&<ConstructionMyWarrantyService key={'my-warranty:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={(job,claim)=>{setProjectId(job);setTab('warranty');setActiveServiceClaim(claim);setShowMyWarrantyService(false);setJump({id:claim});}}/>}
    {showPersonalCrew&&<ConstructionPersonalCrewWork key={'my-crew:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={(job,id)=>{setProjectId(job);setTab('crew');setShowPersonalCrew(false);setJump({id});}}/>}
    {showCrewReview&&canManage&&<ConstructionCrewReviewWork key={'crew-review:'+tenantId} tenantId={tenantId} canWrite={canWrite} openJob={(job,id)=>{setProjectId(job);setTab('crew');setShowCrewReview(false);setJump({id});}}/>}
    {showCrewAgenda&&canManage&&<ConstructionCrewAgenda key={'crew-across-jobs:'+tenantId} tenantId={tenantId} canWrite={canWrite}/>}
    {showExceptions&&<ConstructionDeadlineFollowThroughInbox key={'follow:'+tenantId} tenantId={tenantId} canWrite={canWrite}/>}
    {showExceptions&&canManage&&<ConstructionDeadlineCollisions key={'mixed:'+tenantId} tenantId={tenantId} canWrite={canWrite}
      open={d=>{setProjectId(d.projectId);setSelectedPermit('');setPacketPermit('');setTab(d.kind==='warranty'?'warranty':'field');
        setShowExceptions(false);setJump({id:d.id});}}/>}
    {showExceptions&&canManage&&<ConstructionJurisdictionDeadlines key={'jurisdiction-deadlines:'+tenantId} tenantId={tenantId} projectId={selected?.id} canWrite={canWrite}
      sources={[...(history?.permits??[]).map(r=>({id:r.id,title:r.title,kind:'permit' as const,version:r.version,permitId:r.id,permitVersion:r.version})),
        ...(history?.inspections??[]).flatMap(r=>{const parent=history?.permits.find(v=>v.id===r.data.permitId);
          return parent?[{id:r.id,title:r.title,kind:'inspection' as const,version:r.version,permitId:parent.id,permitVersion:parent.version}]:[];})]}
      openJob={(jobId,sourceId,permitId)=>{setProjectId(jobId);setSelectedPermit(permitId);setTab('field');setShowExceptions(false);setJump({id:sourceId});}}/>}
    {canManage&&showIntake&&<ConstructionJobIntake key={'lead-intake:'+tenantId} tenantId={tenantId} canWrite={canWrite}
      openJob={id=>{setProjectId(id);setSelectedPermit('');setTab('field');setShowIntake(false);void reload();}}/>}
    {showProject && canWrite && <form style={{ ...panel, ...stack }} onSubmit={e => add(e, 'project', 'active', data => ({ site: value(data, 'site'), owner: value(data, 'owner'), targetDate: value(data, 'targetDate') }), id => { setProjectId(id); setShowProject(false); setTab('field'); })}>
      <h3>Open a project record</h3>
      <label>Project name <input name="title" required minLength={2} maxLength={160} /></label>
      <label>Site or address <input name="site" required maxLength={180} /></label>
      <label>Project lead <input name="owner" required maxLength={120} /></label>
      <label>Target turnover <input name="targetDate" type="date" required /></label>
      <button type="submit" style={buttonStyles.primary} disabled={disabled}>Create project</button>
    </form>}
    {projectUnavailable && <p id="permit-project-unavailable" role="status">The previously open project is no longer available. {projects.length
      ? 'Choose another project to continue, or refresh to check again.' : 'Refresh to check whether any projects are available.'}</p>}
    {!selected && !loading && !error && !projectUnavailable && <p>Start a project to track its permits, inspections, closeout, and warranty items together.</p>}
    {selected && <>
      <div style={grid}>
        <section style={panel} aria-label="Project overview">
          <div className={bench.jobBanner}><span className={bench.eyebrow}>FIELD CONTROL / ACTIVE REGISTER</span><h3 id={'construction-record-'+selected.id} tabIndex={-1}>{selected.title}</h3>
            <span>{String(selected.data.site)} · {history?.evidence.length ?? 0} evidence entries</span>
          </div>
          <p>{String(selected.data.site)} · Lead: {String(selected.data.owner)}</p>
          <p>Target turnover: {String(selected.data.targetDate)} · {titleOf(selected.status)}</p>
          <div className={workflow.progressCards} aria-label="Current project recorded status">
            {[
              {label:'Permits issued',done:permits.filter(item=>item.status==='issued').length,total:permits.length},
              {label:'Inspections passed',done:inspections.filter(item=>item.status==='passed').length,total:inspections.length},
              {label:'Turnover items signed',done:checklist.filter(item=>item.status==='signed').length,total:checklist.length},
              {label:'Callbacks resolved',done:claims.filter(item=>item.status==='resolved').length,total:claims.length},
            ].map(({label,done,total})=><div className={workflow.progressCard} key={label}>
              <strong>{done}/{total} <span>{label.toLowerCase()}</span></strong>
              {total>0?<span className={workflow.progressMeter} aria-hidden="true"><span style={{width:100*done/total+'%'}}/></span>:<small>No records loaded for this stage</small>}
            </div>)}
          </div>
          <small style={soft}>Counts reflect loaded project records, not an official authority or legal sign-off.</small>
          {canManage&&<ConstructionProjectResponsibility key={'project-responsibility:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite}/>}
          {canManage&&<ConstructionJobSiteAssessments key={'job-site-assessments:'+tenantId+':'+selected.id} tenantId={tenantId} jobId={selected.id}/>}
          {canManage&&<ConstructionSiteContacts key={'site-contacts:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} onChanged={()=>void reload()}/>}
          {canManage&&<ConstructionProjectSelections key={'project-selections:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} onPlanned={()=>void reload()}/>}
          {canManage&&<ConstructionProjectHold key={tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} onChanged={reload}/>}
          {canWrite && !canManage && <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void run(() => update(selected, { status: selected.status === 'active' ? 'on_hold' : 'active' }))}>{selected.status === 'active' ? 'Put project on hold' : 'Resume project'}</button>}
        </section>
        <section style={panel} aria-label="Open commitments">
          <h3>Next commitments ({waiting.length})</h3>
          {canManage&&<ConstructionProjectResponsibilityQueue tenantId={tenantId} canWrite={canWrite} openJob={id=>{setProjectId(id);setTab('crew');}}/>}
          <label>Show commitments <select value={commitmentScope} onChange={e=>{setCommitmentScope(e.target.value);setShowAllCommitments(false);}}>
            <option value="all">All projects</option><option value="due">Due today or overdue</option><option value="project">Current project only</option>
          </select></label>
          {waiting.length ? <ol>{waiting.slice(0,showAllCommitments?undefined:6).map(item => <li key={item.id} style={{paddingBlock:4,overflowWrap:'anywhere'}}>
            <button type="button" style={{...buttonStyles.secondary,textAlign:'left'}} onClick={()=>{
              setLocalError('');setProjectId(item.jobId);setSelectedPermit(item.permitId);setTab(item.area);setJump({id:item.id});
            }}>{item.title}</button>
            <div style={soft}>{projectNames.get(item.jobId)} · {item.label}: {item.status} · {item.due ? (item.due<today?'Overdue ':item.due===today?'Due today: ':'Due ')+item.due:'No date recorded'}</div>
          </li>)}</ol> : <p>No open items match this view.</p>}
          {waiting.length>6&&<button type="button" style={buttonStyles.secondary} aria-expanded={showAllCommitments} onClick={()=>setShowAllCommitments(value=>!value)}>{showAllCommitments?'Show first six':'Show all '+waiting.length}</button>}
        </section>
      </div>
      <ConstructionJobDocuments key={'job-documents:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} sourceRevision={String(selected.version)}/>
      <nav aria-label="Construction workspaces" className={workflow.stageNav}>
        {([['crew','Crew milestones',HardHat],['field', 'Permits & inspections',ClipboardList], ['closeout', 'Turnover checklist',FileCheck2], ['warranty', 'Warranty callbacks',Wrench], ['estimates','Job estimates',FolderOpen]] as const).filter(([key])=>key!=='estimates'||canManage).map(([key, label, Icon]) => <button key={key} type="button" aria-pressed={tab === key} className={workflow.stageButton} style={tab === key ? buttonStyles.primary : buttonStyles.secondary} onClick={() => setTab(key)}><Icon size={18} aria-hidden="true"/><span>{label}</span></button>)}
      </nav>
      {tab === 'crew' && <section style={panel} key={selected.id+'-crew'}>
        <h3>Crew milestones</h3>
        <p>Keep an internal work plan with crew, dates, holds and proof. This does not reserve external crew calendars or dispatch notifications.</p>
        {history&&<ConstructionCrewDispatch key={'dispatch:'+tenantId+':'+selected.id} tenantId={tenantId}
          projectId={selected.id} canWrite={canWrite} canManage={canManage} milestones={history.milestones} onMilestoneCompleted={reload}/>}
        {history&&canManage&&<ConstructionResourceScheduling key={'resource:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite}/>}
        <button type="button" style={buttonStyles.secondary} aria-expanded={showWorkOrders} onClick={()=>setShowWorkOrders(value=>!value)}>
          {showWorkOrders?'Hide subcontractor work orders':'Subcontractor work orders'}
        </button>
        {showWorkOrders&&<ConstructionSubcontractorOrders key={'work-orders:'+tenantId+':'+selected.id}
          tenantId={tenantId} projectId={selected.id} canWrite={canWrite} canManage={canManage} focusId={jump?.id}/>}
        {history?.milestones.length===0 && <p>No crew work is scheduled for this project.</p>}
        <div style={grid}>
          {history?.milestones.map(m=><article key={m.id} style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}}>
            <h4 id={'construction-record-'+m.id} tabIndex={-1}>{m.title} · {titleOf(m.status)}</h4>
            <p>{String(m.data.crew)} · {String(m.data.workArea)}</p>
            <p>Planned {String(m.data.start)} through {String(m.data.due)}</p>
            {m.data.blocker && <p><strong>{m.status==='blocked'?'On hold:':'Last hold:'}</strong> {String(m.data.blocker)}</p>}
            {m.data.completed && <p>Completed {String(m.data.completed)} · {String(m.data.completionNote)} · Proof: {String(m.data.proofRef)}</p>}
            {canWrite && canManage && (m.status==='blocked'||m.status==='scheduled') && <button type="button" disabled={disabled} style={buttonStyles.secondary}
              onClick={()=>void run(()=>update(m,{status:'in_progress'}))}>{m.status==='blocked'?'Resume crew work':'Start crew work'}</button>}
            {canWrite && canManage && ['scheduled','in_progress'].includes(m.status) && <form style={stack} onSubmit={e=>afterSubmit(e,f=>update(m,{
              status:'blocked',data:{...m.data,blocker:value(f,'blocker')},
            }))}>
              <label>Hold reason <input name="blocker" required maxLength={550} /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record hold</button>
            </form>}
            {canWrite && canManage && m.status==='in_progress' && <form style={stack} onSubmit={e=>afterSubmit(e,f=>update(m,{
              status:'complete',data:{...m.data,completed:value(f,'completed'),completionNote:value(f,'completionNote'),proofRef:value(f,'proofRef')},
            }))}>
              <label>Completion date <input name="completed" type="date" min={String(m.data.start)} required /></label>
              <label>Completed work <textarea name="completionNote" required maxLength={550} /></label>
              <label>Proof reference <input name="proofRef" required maxLength={240} /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record completed crew work</button>
            </form>}
          </article>)}
          {canWrite && canManage && <form style={stack} onSubmit={e=>add(e,'crew_milestone','scheduled',f=>({
            projectId:selected.id,crew:value(f,'crew'),workArea:value(f,'workArea'),start:value(f,'start'),due:value(f,'due'),
            blocker:'',completed:'',completionNote:'',proofRef:'',
          }))}>
            <h4>Plan crew work</h4>
            <label>Milestone title <input name="title" required minLength={2} maxLength={160} /></label>
            <label>Crew or trade lead <input name="crew" required maxLength={120} /></label>
            <label>Work area <input name="workArea" required maxLength={180} /></label>
            <label>Start date <input name="start" type="date" required /></label>
            <label>Due date <input name="due" type="date" required /></label>
            <button type="submit" style={buttonStyles.primary} disabled={disabled}>Add crew milestone</button>
          </form>}
        </div>
      </section>}
      {tab === 'estimates' && canManage && <section style={panel} key={selected.id+'-estimates'}>
        <h3>Job estimates</h3>
        <p>Manager-only. Record draft scope, the presentation date, and the customer's written decision. No estimate is emailed or signed here.</p>
        {history?.estimates.length===0 && <p>No estimates recorded for this project.</p>}
        <div style={grid}>
          {history?.estimates.map(q=><article key={q.id} style={{...cardStyle,padding:space.md,overflowWrap:'anywhere'}}>
            <h4 id={'construction-record-'+q.id} tabIndex={-1}>{q.title} · {titleOf(q.status)}</h4>
            <p>{String(q.data.scope)}</p>
            <p>Labor {formatEstimate(Number(q.data.laborCents))} · Materials {formatEstimate(Number(q.data.materialCents))} · Allowance {formatEstimate(Number(q.data.allowanceCents))}</p>
            <p><strong>{formatEstimate(estimateTotalCents(q.data))}</strong> · Valid through {String(q.data.validThrough)}</p>
            {q.data.presentedOn && <p>Presented {String(q.data.presentedOn)}</p>}
            {q.data.decidedOn && <p>Decision {String(q.data.decidedOn)} · {String(q.data.decisionBy)} · Reference: {String(q.data.approvalRef)}</p>}
            <button type="button" style={buttonStyles.secondary} aria-expanded={revisionEstimate===q.id}
              onClick={()=>setRevisionEstimate(revisionEstimate===q.id?'':q.id)}>{revisionEstimate===q.id?'Hide estimate versions':'Estimate revisions and alternates'}</button>
            {revisionEstimate===q.id&&<ConstructionEstimateRevisions key={tenantId+':'+q.id} tenantId={tenantId} projectId={selected.id}
              estimateId={q.id} canWrite={canWrite} open={id=>{setRevisionEstimate('');setJump({id});void reload();}}/>}
            <button type="button" style={buttonStyles.secondary} aria-expanded={unitEstimate===q.id}
              onClick={()=>setUnitEstimate(unitEstimate===q.id?'':q.id)}>{unitEstimate===q.id?'Hide unit-price templates':'Unit-price templates'}</button>
            {unitEstimate===q.id&&<ConstructionUnitPriceTemplates key={'pricing:'+tenantId+':'+q.id} tenantId={tenantId}
              projectId={selected.id} estimateId={q.id} canWrite={canWrite}
              reopen={()=>{setUnitEstimate('');setJump({id:q.id});void reload();}}/>}
            {['presented','accepted','declined'].includes(q.status)&&<ConstructionEstimateProposal key={'proposal:'+tenantId+':'+q.id+':'+q.version} tenantId={tenantId} projectId={selected.id} estimateId={q.id} canWrite={canWrite} canReview={q.status!=='declined'}/> }
            {q.status==='accepted'&&<button type="button" style={buttonStyles.secondary} aria-expanded={costEstimate===q.id}
              onClick={()=>setCostEstimate(costEstimate===q.id?'':q.id)}>{costEstimate===q.id?'Hide cost controls':'Estimate vs trade costs'}</button>}
            {q.status==='accepted'&&<ConstructionMilestonePreview key={JSON.stringify([tenantId,selected.id,q.id,q.version])} estimateVersion={q.version} canDownload={canManage&&!loading&&!error}/>}
            {q.status==='accepted'&&costEstimate===q.id&&<ConstructionCostControls key={tenantId+':'+q.id}
              tenantId={tenantId} projectId={selected.id} estimateId={q.id} canWrite={canWrite} onTargetRefresh={reload}/>}
            {canWrite&&q.status==='draft'&&<details><summary>Edit draft pricing and scope</summary>
              <form style={stack} onSubmit={e=>afterSubmit(e,f=>update(q,{data:{...q.data,
                scope:value(f,'draftScope'),laborCents:estimateDollarsToCents(value(f,'draftLabor')),
                materialCents:estimateDollarsToCents(value(f,'draftMaterial')),allowanceCents:estimateDollarsToCents(value(f,'draftAllowance')),
                validThrough:value(f,'draftValidThrough'),
              }}))}>
                <label>Draft scope <textarea name="draftScope" defaultValue={String(q.data.scope)} required maxLength={1400}/></label>
                <label>Draft labor (USD) <input name="draftLabor" inputMode="decimal" defaultValue={(Number(q.data.laborCents)/100).toFixed(2)} required/></label>
                <label>Draft materials (USD) <input name="draftMaterial" inputMode="decimal" defaultValue={(Number(q.data.materialCents)/100).toFixed(2)} required/></label>
                <label>Draft allowance (USD) <input name="draftAllowance" inputMode="decimal" defaultValue={(Number(q.data.allowanceCents)/100).toFixed(2)} required/></label>
                <label>Draft valid through <input type="date" name="draftValidThrough" defaultValue={String(q.data.validThrough)} required/></label>
                <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Save draft changes</button>
              </form>
            </details>}
            {canWrite && q.status==='draft' && <form style={stack} onSubmit={e=>afterSubmit(e,f=>update(q,{status:'presented',data:{
              ...q.data,presentedOn:value(f,'presented'),
            }}))}>
              <label>Date presented <input type="date" name="presented" max={String(q.data.validThrough)} required /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record presentation and lock price</button>
            </form>}
            {canWrite && q.status==='presented' && <form style={stack} onSubmit={e=>afterSubmit(e,f=>update(q,{
              status:value(f,'decision'),data:{...q.data,decidedOn:value(f,'date'),decisionBy:value(f,'person'),approvalRef:value(f,'reference')},
            }))}>
              <label>Decision <select name="decision"><option value="accepted">Accepted</option><option value="declined">Declined</option></select></label>
              <label>Decision date <input type="date" name="date" min={String(q.data.presentedOn)} required /></label>
              <label>Customer decision by <input name="person" required maxLength={120} /></label>
              <label>Written decision reference <input name="reference" required maxLength={240} /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record customer decision</button>
            </form>}
          </article>)}
          {canWrite && <form style={stack} onSubmit={e=>add(e,'job_estimate','draft',f=>({
            projectId:selected.id,scope:value(f,'scope'),laborCents:estimateDollarsToCents(value(f,'labor')),
            materialCents:estimateDollarsToCents(value(f,'materials')),allowanceCents:estimateDollarsToCents(value(f,'allowance')),
            validThrough:value(f,'validThrough'),presentedOn:'',decidedOn:'',decisionBy:'',approvalRef:'',
          }))}>
            <h4>Create estimate draft</h4>
            <label>Estimate or revision title <input name="title" required minLength={2} maxLength={160} /></label>
            <label>Scope and exclusions <textarea name="scope" required maxLength={1400} /></label>
            <label>Labor (USD) <input name="labor" inputMode="decimal" defaultValue="0.00" required /></label>
            <label>Materials (USD) <input name="materials" inputMode="decimal" defaultValue="0.00" required /></label>
            <label>Allowance (USD) <input name="allowance" inputMode="decimal" defaultValue="0.00" required /></label>
            <label>Valid through <input type="date" name="validThrough" required /></label>
            <button type="submit" style={buttonStyles.primary} disabled={disabled}>Save estimate draft</button>
          </form>}
        </div>
        <ConstructionChangeOrderPlanner project={selected} records={records} enabled={canWrite && canManage}
          working={disabled} create={create} update={update} />
      </section>}
      {tab === 'field' && <div style={grid} key={selected.id + '-field'}>
        <section style={panel}>
          <h3>Permit register</h3>
          {permits.length === 0 && <p>No permits recorded for this project.</p>}
          {permits.map(item => <article key={item.id} style={{ marginBottom: space.md }}>
            <h4 id={'construction-record-'+item.id} tabIndex={-1}>{item.title}</h4>
            <p><strong>{titleOf(item.status)}</strong> · {String(item.data.authority)}{item.data.number ? ' · #' + String(item.data.number) : ''}</p>
            {item.status !== 'issued' && <p>Follow up {String(item.data.nextDate)}</p>}
            {item.data.note && <p style={{ whiteSpace: 'pre-wrap' }}>{String(item.data.note)}</p>}
            <button type="button" aria-pressed={selectedPermit === item.id} style={buttonStyles.secondary} onClick={() => setSelectedPermit(selectedPermit === item.id ? '' : item.id)}>View inspections for {item.title}</button>
            {canManage&&<button type="button" style={buttonStyles.secondary} aria-expanded={packetPermit===item.id}
              onClick={()=>setPacketPermit(packetPermit===item.id?'':item.id)}>{packetPermit===item.id?'Hide jurisdiction packet':'Jurisdiction packet and receipts'}</button>}
            {canManage&&item.status==='issued'&&<ConstructionPermitConditions key={'conditions:'+tenantId+':'+item.id} tenantId={tenantId} projectId={selected.id} permitId={item.id} permitVersion={item.version} canWrite={canWrite} onSaved={()=>void reload()} openCloseout={id=>{setTab('closeout');setJump({id});}}/>}
            {canManage&&packetPermit===item.id&&<ConstructionSubmissionPacket key={tenantId+':'+item.id} tenantId={tenantId}
              projectId={selected.id} permitId={item.id} canWrite={canWrite}/>}
            {canWrite && item.status !== 'issued' && <details style={{ marginBlock: space.sm }}>
              <summary>Edit follow-up</summary>
              <form style={stack} onSubmit={e => afterSubmit(e, f => update(item, { data: { ...item.data, nextDate: value(f, 'date') } }))}>
                <label>New follow-up date <input name="date" type="date" required defaultValue={String(item.data.nextDate)} /></label>
                <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Update permit follow-up</button>
              </form>
            </details>}
            {canWrite && (item.status === 'pending' || item.status === 'denied') && <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void run(() => update(item, { status: 'submitted' }))}>Record authority submission status</button>}
            {canWrite && item.status === 'submitted' && <form style={stack} onSubmit={e => afterSubmit(e, f => {
              const outcome = value(f, 'outcome');
              const number = value(f, 'number');
              const note = value(f, 'note');
              if (outcome === 'issued' && !number.trim()) return Promise.reject(new Error('Enter the permit number for an issued permit.'));
              if (outcome === 'denied' && !note.trim()) return Promise.reject(new Error('Record the reason or next correction for a denied permit.'));
              return update(item, { status: outcome, data: { ...item.data, number, note } });
            })}>
              <label>Authority response <select name="outcome"><option value="issued">Issued</option><option value="denied">Denied</option></select></label>
              <label>Permit number <input name="number" maxLength={80} defaultValue={String(item.data.number ?? '')} /></label>
              <label>Decision notes <textarea name="note" maxLength={550} defaultValue={String(item.data.note ?? '')} /></label>
              <button type="submit" style={buttonStyles.primary} disabled={disabled}>Save permit decision</button>
            </form>}
          </article>)}
          {canWrite && <form style={stack} onSubmit={e => add(e, 'permit', 'pending', f => ({ projectId: selected.id, authority: value(f, 'authority'), number: '', nextDate: value(f, 'nextDate'), note: value(f, 'note') }))}>
            <h4>Add permit</h4>
            <label>Permit type <input name="title" required minLength={2} maxLength={160} placeholder="Electrical, building…" /></label>
            <label>Issuing authority <input name="authority" required maxLength={120} /></label>
            <label>Follow-up date <input name="nextDate" type="date" required /></label>
            <label>Application notes <textarea name="note" maxLength={550} /></label>
            <button type="submit" style={buttonStyles.primary} disabled={disabled}>Add permit to project</button>
          </form>}
        </section>
        <section style={panel}>
          <h3>Inspection calendar &amp; results</h3>
          <aside aria-label="Open inspection corrections" style={{ marginBlock: space.md }}>
            <h4>Open inspection corrections ({corrections.length})</h4>
            {corrections.length ? <ul>{corrections.map(attempt => {
              const inspection = inspections.find(item => item.id === attempt.data.inspectionId);
              const due = String(attempt.data.correctionDue);
              return <li key={attempt.id}>
                <button type="button" style={buttonStyles.secondary} onClick={() => {
                  if (!inspection) return;
                  setSelectedPermit(String(inspection.data.permitId));
                  setJump({id:inspection.id});
                }}>{inspection?.title ?? attempt.title}</button>
                <p>{due < today ? 'Overdue' : due === today ? 'Due today' : 'Due'} {due} · {String(attempt.data.findings)}</p>
              </li>;
            })}</ul> : <p>No open corrections from recorded attempts.</p>}
            <small>As recorded in the latest completed visit for each inspection.</small>
          </aside>
          {selected&&history&&<ConstructionInspectionCorrections key={tenantId+':'+selected.id}
            tenantId={tenantId} projectId={selected.id} canWrite={canWrite} canManage={canManage}
            attempts={history.attempts} evidence={history.evidence} focusId={jump?.id}
            openEvidence={inspectionId=>{
              const inspection=inspections.find(source=>source.id===inspectionId);
              if(!canWrite||!inspection)return;
              setSelectedPermit(String(inspection.data.permitId));
              setEvidenceJump({tenantId,projectId:selected.id,inspectionId});
            }}
            openRecordedVisit={(inspectionId,attemptId,version)=>{
              const inspection=inspections.find(source=>source.id===inspectionId);
              const linked=history.attempts.filter(attempt=>attempt.id===attemptId&&attempt.version===version&&
                attempt.data.inspectionId===inspectionId&&attempt.data.outcome==='passed'&&!!attempt.data.reference);
              if(!canManage||!inspection||linked.length!==1)return;
              setJump(undefined);
              setSelectedPermit(String(inspection.data.permitId));
              setRecordedVisit({tenantId,projectId:selected.id,inspectionId,attemptId,version});
            }}
            openReadiness={(inspectionId,correction)=>{
              const inspection=inspections.find(source=>source.id===inspectionId);
              if(!canManage||!inspection)return;
              setSelectedPermit(String(inspection.data.permitId));
              setReadinessJump({tenantId,projectId:selected.id,inspectionId,correction});
            }}/>}
          {selected&&history&&<ConstructionPunchList key={'punch:'+tenantId+':'+selected.id}
            tenantId={tenantId} projectId={selected.id} canWrite={canWrite} canManage={canManage} evidence={history.evidence} focusId={jump?.id} inspections={inspections.flatMap(i=>{const permit=permits.find(p=>p.id===i.data.permitId);return permit?[{id:i.id,title:i.title,version:i.version,permitVersion:permit.version}]:[];})}/>}
          {selectedPermit && <button type="button" style={buttonStyles.secondary} onClick={() => setSelectedPermit('')}>Show inspections for all permits</button>}
          {inspections.filter(item => !selectedPermit || item.data.permitId === selectedPermit).sort((a, b) => String(a.data.date).localeCompare(String(b.data.date))).map(item => <article key={item.id} style={{ marginBottom: space.md }}>
            <h4 id={'construction-record-'+item.id} tabIndex={-1}>{item.title}</h4>
            <p>{String(item.data.date)} · <strong>{titleOf(item.status)}</strong> · {permits.find(permit => permit.id === item.data.permitId)?.title}</p>
            {item.data.inspector && <p>Inspector: {String(item.data.inspector)}</p>}
            {item.data.result && <p style={{ whiteSpace: 'pre-wrap' }}>{String(item.data.result)}</p>}
            {canManage&&<ConstructionInspectionSchedule key={'schedule:'+tenantId+':'+item.id} tenantId={tenantId} projectId={selected.id}
              inspectionId={item.id} canWrite={canWrite} sourceRevision={item.version+':'+String(permits.find(p=>p.id===item.data.permitId)?.version)+':'+
                (history?.attempts.filter(a=>a.data.inspectionId===item.id).map(a=>a.id+':'+a.version).join(',')??'')}
              restoreNotice={inspectionMove?.tenant===tenantId&&inspectionMove.project===selected.id&&inspectionMove.inspection===item.id&&inspectionMove.version===item.version
                ? inspectionMove.notice:undefined}
              onSaved={confirmed=>{setInspectionMove({...confirmed,tenant:tenantId,project:selected.id,inspection:item.id});void reload();}}
              onClose={()=>setInspectionMove(current=>current?.tenant===tenantId&&current.project===selected.id&&current.inspection===item.id?undefined:current)}/>}
            {canManage&&<ConstructionPreinspectionPlan key={'prep:'+tenantId+':'+item.id} tenantId={tenantId} projectId={selected.id} inspectionId={item.id} canWrite={canWrite} nativeRevision={item.version+':'+String(permits.find(p=>p.id===item.data.permitId)?.version)+':'+(history?.attempts.filter(a=>a.data.inspectionId===item.id).map(a=>a.id+':'+a.version).join(',')??'')+':'+(history?.evidence.filter(e=>e.data.inspectionId===item.id).map(e=>e.id+':'+e.version).join(',')??'')}/> }
            {canManage&&<ConstructionInspectionReadiness key={tenantId+':'+item.id} tenantId={tenantId} projectId={selected.id} inspectionId={item.id} canWrite={canWrite}
              target={readinessJump?.tenantId===tenantId&&readinessJump.projectId===selected.id&&readinessJump.inspectionId===item.id
                ?readinessJump.correction:undefined}
              clearTarget={()=>setReadinessJump(undefined)}/>}
            <details className={bench.history} open={jump?.id === item.id || undefined}>
              <summary>Inspection attempt history ({history?.attempts.filter(a => a.data.inspectionId === item.id).length ?? 0})</summary>
              <p>Record a completed authority visit without replacing an earlier result. This does not book a visit or change the calendar status.</p>
              <ol>{history?.attempts.filter(a => a.data.inspectionId === item.id).map(a => <li key={a.id} tabIndex={-1}
                ref={canManage&&recordedVisit?.tenantId===tenantId&&recordedVisit.projectId===selected.id&&recordedVisit.inspectionId===item.id&&
                  recordedVisit.attemptId===a.id&&recordedVisit.version===a.version?recordedVisitTarget:null}>
                <strong>{String(a.data.occurred)} · {a.title} · {a.data.outcome === 'passed' ? 'Passed' : 'Corrections needed'}</strong>
                <p>{String(a.data.inspector)} · {String(a.data.findings)}</p>
                {a.data.correctionDue && <p>Corrections due {String(a.data.correctionDue)}</p>}
                {a.data.reference && <p>Authority reference: {String(a.data.reference)}</p>}
              </li>)}</ol>
              {canWrite && <form style={stack} onSubmit={e => add(e, 'inspection_attempt', 'recorded', f => ({
                inspectionId: item.id, occurred: value(f, 'occurred'), inspector: value(f, 'inspector'),
                outcome: value(f, 'outcome'), findings: value(f, 'findings'), correctionDue: value(f, 'correctionDue'),
                reference: value(f, 'reference'),
              }))}>
                <label>Attempt title <input name="title" required minLength={2} maxLength={160} placeholder="First visit or reinspection" /></label>
                <label>Visit date <input type="date" name="occurred" required /></label>
                <label>Inspector or authority <input name="inspector" required maxLength={120} /></label>
                <label>Recorded outcome <select name="outcome"><option value="passed">Passed</option><option value="corrections_required">Corrections needed</option></select></label>
                <label>Findings or required corrections <textarea name="findings" required maxLength={750} /></label>
                <label>Correction deadline (for corrections only) <input type="date" name="correctionDue" /></label>
                <label>Authority reference <input name="reference" maxLength={240} /></label>
                <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record completed attempt</button>
              </form>}
            </details>
            <details className={bench.history}>
              <summary>Field evidence ({history?.evidence.filter(e => e.data.inspectionId === item.id).length ?? 0})</summary>
              <ul>{history?.evidence.filter(e => e.data.inspectionId === item.id).map(e => <li key={e.id}><strong>{String(e.data.observed)} · {e.title}</strong> {String(e.data.observation)}{e.data.reference && <small>Reference: {String(e.data.reference)}</small>}</li>)}</ul>
              {canWrite && <form style={stack} onSubmit={e => add(e, 'inspection_evidence', 'recorded', f => ({ inspectionId:item.id, observed:value(f,'observed'), category:value(f,'category'), observation:value(f,'observation'), reference:value(f,'reference') }))}>
                <label>Evidence title <input ref={evidenceJump?.tenantId===tenantId&&evidenceJump.projectId===selected.id&&evidenceJump.inspectionId===item.id?evidenceTarget:undefined} name="title" required minLength={2} maxLength={160} placeholder="Door closer on level 2" /></label>
                <div style={row}><label>Observed <input name="observed" type="date" required /></label>
                  <label>Evidence type <select name="category"><option value="field_note">Field note</option><option value="photo_reference">Photo reference</option><option value="report_reference">Inspector report reference</option><option value="correction">Correction / follow-up</option></select></label></div>
                <label>Observation <textarea name="observation" required maxLength={750} /></label>
                <label>Document or photo reference <input name="reference" maxLength={240} placeholder="File name, report ID or document location" /></label>
                <small>Use a reference for photos and reports. This records the location, not an upload. New entries do not overwrite earlier evidence.</small>
                <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record field evidence</button>
              </form>}
            </details>
            {canWrite && item.status === 'scheduled' && <form style={stack} onSubmit={e => afterSubmit(e, f => update(item, { status: value(f, 'result'), data: { ...item.data, result: value(f, 'notes') } }))}>
              <label>Result <select name="result"><option value="passed">Passed</option><option value="failed">Failed / corrections needed</option></select></label>
              <label>Result or corrections <textarea name="notes" required maxLength={550} /></label>
              <button type="submit" style={buttonStyles.primary} disabled={disabled}>Save inspection result</button>
            </form>}
            {canWrite && item.status === 'failed' && <form style={stack} onSubmit={e => afterSubmit(e, f => update(item, { status: 'scheduled', data: { ...item.data, date: value(f, 'date') } }))}>
              <label>Reinspection date <input name="date" type="date" required /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Schedule reinspection</button>
            </form>}
          </article>)}
          {inspections.length === 0 && <p>No inspection dates captured yet.</p>}
          {canWrite && permits.length > 0 && <form key={selectedPermit} style={stack} onSubmit={e => add(e, 'inspection', 'scheduled', f => ({ permitId: value(f, 'permit'), date: value(f, 'date'), inspector: value(f, 'inspector'), result: '' }))}>
            <h4>Schedule inspection</h4>
            <label>Inspection name <input name="title" required minLength={2} maxLength={160} /></label>
            <label>Permit <select name="permit" required defaultValue={selectedPermit}><option value="">Choose permit</option>{permits.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}</select></label>
            <label>Inspection date <input name="date" type="date" required /></label>
            <label>Inspector or office <input name="inspector" maxLength={120} /></label>
            <button type="submit" style={buttonStyles.primary} disabled={disabled}>Add inspection to calendar</button>
          </form>}
        </section>
      </div>}
      {tab === 'closeout' && <section style={panel} key={selected.id + '-closeout'}>
        {canManage&&history&&<ConstructionHomeownerScheduleStage key={'homeowner-stage:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id}
          projectVersion={selected.version} canWrite={canWrite} milestones={history.milestones} openNative={()=>{setTab('estimates');void reload();}}/>}
        {canManage&&<ConstructionCloseoutReadiness key={'readiness:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} projectVersion={selected.version}
          canWrite={canWrite} recordsRevision={records.map(r=>r.id+':'+r.version).join(',')}
          open={issue=>{setTab(issue.kind==='closeout'?'closeout':issue.kind==='crew_milestone'?'crew':'field');
            setSelectedPermit('');setPacketPermit('');setJump({id:issue.id??'add-turnover'});}}/>}
        {canManage && <ConstructionPrivateCloseout key={'private-closeout:'+tenantId+':'+selected.id}
          tenantId={tenantId} projectId={selected.id} canAttest={canWrite&&canManage}/>}
        <div className={bench.jobBanner}><span className={bench.eyebrow}>OWNER HANDOFF</span><h3>Turnover checklist</h3>
          <p>Take a dated copy of the permits, inspection findings, source references, sign-offs and callbacks for this job.</p>
          <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error} onClick={() => downloadFieldReport('turnover-packet',selected.id,turnoverPacket(selected,records,new Date().toISOString()))}>Download draft turnover checklist</button>
        </div>
        {canManage&&<><ConstructionTurnoverSetup key={'turnover-setup:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} onSaved={()=>void reload()}/><ConstructionTurnoverAssignmentGroup key={'turnover-assignment-group:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} onSaved={()=>void reload()}/></>}
        <p>{checklist.length ? checklist.filter(item => item.status === 'signed').length + ' of ' + checklist.length + ' entered items signed.' : 'No handoff requirements entered. Add the items your contract requires.'}</p>
        <div style={grid}>
          {checklist.map(item => <article key={item.id}>
            <h4 id={'construction-record-'+item.id} tabIndex={-1}>{item.title}</h4>
            <p>Due {String(item.data.due)} · {item.status === 'signed' ? 'Signed by ' + String(item.data.signedBy) : 'Awaiting sign-off'}</p>
            {item.data.note && <p>{String(item.data.note)}</p>}
            {item.status==='open'&&<ConstructionTurnoverFieldWork key={'turnover-work:'+tenantId+':'+item.id} tenantId={tenantId} projectId={selected.id} itemId={item.id} canWrite={canWrite} onSaved={()=>void reload()}/>}
            {canManage&&<ConstructionTurnoverKit key={'physical-kit:'+tenantId+':'+item.id} tenantId={tenantId} projectId={selected.id} itemId={item.id} canWrite={canWrite} onSaved={()=>void reload()}/>}
            {canManage&&<ConstructionTurnoverSignoffIntake tenantId={tenantId} projectId={selected.id} itemId={item.id} canWrite={canWrite} onSaved={()=>void reload()}/>}
            {canWrite && item.status === 'open' && <form style={stack} onSubmit={e => afterSubmit(e, f => update(item, { status: 'signed', data: { ...item.data, signedBy: value(f, 'signer') } }))}>
              <label>Sign-off recorded for <input name="signer" required maxLength={120} /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record sign-off</button>
            </form>}
          </article>)}
          {canWrite && <form style={stack} onSubmit={e => add(e, 'closeout', 'open', f => ({ projectId: selected.id, due: value(f, 'due'), signedBy: '', note: value(f, 'note') }))}>
            <h4 id="construction-record-add-turnover" tabIndex={-1}>Add turnover requirement</h4>
            <label>Requirement <input name="title" required minLength={2} maxLength={160} placeholder="Owner acceptance, inspection certificate…" /></label>
            <label>Due date <input name="due" type="date" required /></label>
            <label>Evidence or document reference <input name="note" maxLength={550} /></label>
            <button type="submit" style={buttonStyles.primary} disabled={disabled}>Add checklist item</button>
          </form>}
        </div>
      </section>}
      {tab === 'warranty' && <section style={panel} key={selected.id + '-warranty'}>
        {canManage&&<HomeownerDefectIntake key={'homeowner-defect:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} reloadNative={()=>void reload()}/>}
        {canManage&&<ConstructionWarrantyDuplicates key={'warranty-duplicates:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id}
          canWrite={canWrite} sourceRevision={claims.map(c=>c.id+':'+c.version).sort().join(',')}/> }
        {canManage&&<ConstructionEquipmentWarranty key={'equipment-warranty:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite}/> }
        {canManage&&<ConstructionWarrantyClock key={'clock:'+tenantId+':'+selected.id} tenantId={tenantId} projectId={selected.id} canWrite={canWrite} openClaim={id=>{setJump({id});void reload();}}/>}
        <h3>Warranty callback queue</h3>
        <details className={bench.history}><summary>Coverage register ({history?.terms.length ?? 0})</summary>
          <p>Enter the actual dates and terms from a trade's warranty. Dates help triage callbacks; they do not determine whether a claim is covered.</p>
          <ul>{history?.terms.map(t => <li key={t.id}><strong>{t.title}</strong> · {String(t.data.provider)}<small>{String(t.data.starts)} through {String(t.data.expires)} · {String(t.data.reference)}</small>{String(t.data.terms)}</li>)}</ul>
          {canWrite && <form style={stack} onSubmit={e => add(e,'warranty_term','recorded',f => ({projectId:selected.id,starts:value(f,'starts'),expires:value(f,'expires'),provider:value(f,'provider'),reference:value(f,'reference'),terms:value(f,'terms')}))}>
            <label>Covered system or trade <input name="title" required minLength={2} maxLength={160} placeholder="Roof membrane workmanship" /></label>
            <div style={row}><label>Coverage starts <input type="date" name="starts" required /></label><label>Coverage ends <input type="date" name="expires" required /></label></div>
            <label>Responsible provider <input name="provider" required maxLength={140} /></label>
            <label>Warranty document reference <input name="reference" required maxLength={240} /></label>
            <label>Coverage, exclusions and notice instructions <textarea name="terms" required maxLength={550} /></label>
            <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Add coverage terms</button>
          </form>}
        </details>
        <p>{claims.filter(item => item.status !== 'resolved').length} open callbacks. Record a follow-up, then capture the fix without losing the job relationship.</p>
        <div style={grid}>
          {claims.map(item => <article key={item.id}>
            {canManage&&<ConstructionCallbackTriage key={'triage:'+tenantId+':'+item.id+':'+item.version} tenantId={tenantId}
              projectId={selected.id} claimId={item.id} claimVersion={item.version} canWrite={canWrite}/>}
            {canManage&&<ConstructionWarrantyContactWork key={'contact-work:'+tenantId+':'+item.id+':'+item.version} tenantId={tenantId} projectId={selected.id} claimId={item.id} claimVersion={item.version} canWrite={canWrite}/>}
            {canManage&&<ConstructionWarrantyEvidenceReview key={'evidence:'+tenantId+':'+item.id} tenantId={tenantId} projectId={selected.id}
              claimId={item.id} claimVersion={item.version} canWrite={canWrite}/>}
            <h4 id={'construction-record-'+item.id} tabIndex={-1}>{item.title}</h4>
            <p><strong>{titleOf(item.status)}</strong> · reported {String(item.data.reported)} · follow-up {String(item.data.due)}</p>
            <p>Contact: {String(item.data.contact)}</p>
            {item.data.note && <p style={{ whiteSpace: 'pre-wrap' }}>{String(item.data.note)}</p>}
            {item.data.resolution && <p style={{ whiteSpace: 'pre-wrap' }}><strong>Last resolution:</strong> {String(item.data.resolution)}</p>}
            <button type="button" style={buttonStyles.secondary} aria-expanded={activeServiceClaim===item.id}
              onClick={()=>setActiveServiceClaim(activeServiceClaim===item.id?'':item.id)}>{activeServiceClaim===item.id?'Hide assigned service':'Assigned service visit'}</button>
            {activeServiceClaim===item.id&&<ConstructionWarrantyAssignedService key={tenantId+':'+item.id} tenantId={tenantId}
              projectId={selected.id} claimId={item.id} canWrite={canWrite} canManage={canManage} claimVersion={item.version}
              claimStatus={item.status} onResolved={()=>{void reload();}}/>}
            <details className={bench.history}><summary>Earlier reference-only repair visits ({history?.visits.filter(v=>v.data.claimId===item.id).length ?? 0})</summary>
              <p>These earlier visits record a free-text lead and reference only. Use assigned service for current named technicians and separated review. Neither workflow determines coverage.</p>
              {history?.visits.filter(v=>v.data.claimId===item.id).map(v=><article key={v.id}>
                <h5>{v.title} · {titleOf(v.status)}</h5>
                <p>{String(v.data.assignee)} · Appointment {String(v.data.appointment)}</p>
                {v.data.arrival && <p>Arrived {String(v.data.arrival)}</p>}
                {v.data.completed && <p>Completed {String(v.data.completed)} · {String(v.data.summary)} · Evidence: {String(v.data.evidence)}</p>}
                {canWrite && v.status==='assigned' && <form style={stack} onSubmit={e=>afterSubmit(e,f=>update(v,{status:'arrived',data:{...v.data,arrival:value(f,'arrival')}}))}>
                  <label>Arrival date <input type="date" name="arrival" min={String(v.data.appointment)} required /></label>
                  <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record arrival</button>
                </form>}
                {canWrite && v.status==='arrived' && <form style={stack} onSubmit={e=>afterSubmit(e,f=>update(v,{status:'completed',data:{
                  ...v.data,completed:value(f,'completed'),summary:value(f,'summary'),evidence:value(f,'evidence'),
                }}))}>
                  <label>Completion date <input type="date" name="completed" min={String(v.data.arrival)} required /></label>
                  <label>Repair details <textarea name="summary" required maxLength={750} /></label>
                  <label>Repair evidence reference <input name="evidence" required maxLength={240} /></label>
                  <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Complete repair visit</button>
                </form>}
              </article>)}
              {canWrite && item.status!=='resolved' && <form style={stack} onSubmit={e=>add(e,'warranty_visit','assigned',f=>({
                claimId:item.id,appointment:value(f,'appointment'),assignee:value(f,'assignee'),arrival:'',completed:'',summary:'',evidence:'',
              }))}>
                <label>Visit title <input name="title" required minLength={2} maxLength={160} /></label>
                <label>Assigned technician or trade <input name="assignee" required maxLength={120} /></label>
                <label>Appointment date <input type="date" name="appointment" required /></label>
                <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record assigned visit</button>
              </form>}
            </details>
            <details className={bench.history}><summary>Look up originating job evidence</summary>
              <p>Records from {selected.title}. Use the inspection or document reference to check the original finding; this is not a coverage decision.</p>
              <strong>Coverage windows on the reported date</strong>
              {history?.terms.length ? <ul>{history.terms.map(t => <li key={t.id}><strong>{t.title}</strong> · {termIncludes(t,String(item.data.reported)) ? 'Within recorded dates' : 'Outside recorded dates'}
                <small>{String(t.data.starts)} through {String(t.data.expires)} · {String(t.data.provider)} · {String(t.data.reference)}</small>{String(t.data.terms)}</li>)}</ul> : <p>No warranty terms on file. Request the contract; coverage is unknown.</p>}
              {history?.inspections.length === 0 && <p>No inspections recorded for this job.</p>}
              <ul>{history?.inspections.map(i => <li key={i.id}><strong>{i.title}</strong> · {String(i.data.date)} · {i.status}<small>{history.permits.find(p => p.id === i.data.permitId)?.title} · {String(i.data.result || 'Result not recorded')}</small>
                {history.evidence.filter(e => e.data.inspectionId === i.id).map(e => <p key={e.id}>{String(e.data.observed)} · {e.title}: {String(e.data.observation)} {e.data.reference ? '(' + String(e.data.reference) + ')' : ''}</p>)}
              </li>)}</ul>
              {history?.turnover.map(t => <p key={t.id}><strong>{t.title}</strong> · {t.status === 'signed' ? 'Signed by ' + String(t.data.signedBy) : 'Not signed'} · {String(t.data.note || 'No document reference')}</p>)}
            </details>
            {canWrite && item.status === 'reported' && <form style={stack} onSubmit={e => afterSubmit(e, f => update(item, { status: 'scheduled', data: { ...item.data, due: value(f, 'due') } }))}>
              <label>Visit date <input type="date" name="due" required defaultValue={String(item.data.due)} /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Record scheduled visit</button>
            </form>}
            {canWrite && item.status === 'scheduled' && <form style={stack} onSubmit={e => afterSubmit(e, f => update(item, { status: 'resolved', data: { ...item.data, resolution: value(f, 'resolution') } }))}>
              <label>Resolution notes <textarea name="resolution" required maxLength={550} /></label>
              <button type="submit" style={buttonStyles.primary} disabled={disabled}>Record resolution</button>
            </form>}
            {canWrite && item.status === 'resolved' && <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void run(() => update(item, { status: 'reported' }))}>Reopen callback</button>}
          </article>)}
          {canWrite && <form style={stack} onSubmit={e => add(e, 'warranty', 'reported', f => ({ projectId: selected.id, reported: value(f, 'reported'), due: value(f, 'due'), contact: value(f, 'contact'), note: value(f, 'note'), resolution: '' }))}>
            <h4>Log warranty callback</h4>
            <label>Issue <input name="title" required minLength={2} maxLength={160} /></label>
            <label>Reported on <input name="reported" type="date" required /></label>
            <label>Follow-up by <input name="due" type="date" required /></label>
            <label>Contact / trade lead <input name="contact" required maxLength={120} /></label>
            <label>Issue details <textarea name="note" maxLength={550} /></label>
            <button type="submit" style={buttonStyles.primary} disabled={disabled}>Log callback</button>
          </form>}
        </div>
      </section>}
    </>}
  </section>;
}
