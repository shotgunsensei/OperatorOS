'use client';
import Link from 'next/link';
import { CalendarDays, Users, ClipboardCheck, DoorOpen, ListMusic, Box, RefreshCw, ArrowRight, HeartHandshake } from 'lucide-react';
import ChurchStaffingCloseout from './ChurchStaffingCloseout';
import ChurchServiceDay,{serviceDayTarget} from './ChurchServiceDay';
import ChurchRoleTemplate from './ChurchRoleTemplate';
import ChurchGivingCountCheck from './ChurchGivingCountCheck';
import ChurchPrivateCare from './ChurchPrivateCare';
import { ChurchGivingLedgerEntry } from './ChurchGivingLedger';
import ChurchRosterDuplicateReview from './ChurchRosterDuplicateReview';
import ChurchRosterTeamChange from './ChurchRosterTeamChange';
import ChurchCoverageReview from './ChurchCoverageReview';

import { useEffect,useMemo,useState, type FormEvent } from 'react';
import {getActiveTenantId} from '@/lib/auth';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import { useIndustryRecords, type IndustryRecord } from './useIndustryRecords';
import { getChurchRunOfShow } from './church-run-of-show';
import {currentChurchCue,confirmsChurchCue,confirmsNewChurchCue} from './church-cue-exact';
import { churchTemplateDates } from './church-template-dates';
import ChurchCampusSchedule from './ChurchCampusSchedule';
import ChurchRosterImport from './ChurchRosterImport';
import ChurchRosterAvailability from './ChurchRosterAvailability';
import { ChurchRoleBrief, ChurchVolunteerAccountLinks, ChurchServiceRoleBriefs, ChurchServicePrepWorkday } from './ChurchVolunteerSelf';
import { ChurchVolunteerInterestManager } from './ChurchVolunteerInterest';
import ChurchResources from './ChurchResources';
import ChurchReadiness from './ChurchReadiness';
import ChurchReadinessQueue,{type ChurchBlockerTarget} from './ChurchReadinessQueue';
import ChurchMyReadinessTasks from './ChurchMyReadinessTasks';
import ChurchAdultServiceDoor from './ChurchAdultServiceDoor';
import ChurchNoShowReview from './ChurchNoShowReview';
import { ManagerSubstitutionOffer,ReplacementRequestQueue } from './ChurchSubstitutionOffer';
import ChurchCoverageShortlist from './ChurchCoverageShortlist';
import ChurchCoverageReconciliation from './ChurchCoverageReconciliation';
import ChurchFutureRoleRelease from './ChurchFutureRoleRelease';
import ChurchCueBatch from './ChurchCueBatch';
import ChurchCueRetime from './ChurchCueRetime';
import { ChurchProducerCoordinator } from './ChurchProducer';
import {ChurchProducerResourceManager} from './ChurchProducerResources';
import ChurchVolunteerQualifications from './ChurchVolunteerQualifications';
import ChurchQualificationRenewal from './ChurchQualificationRenewal';
import { churchVolunteerWindow } from '@operatoros/sdk/church-volunteer-window';
import { ChurchNewcomerCoordinator } from './ChurchNewcomerFollowup';
import { ChurchServiceFollowupCoordinator,ChurchServiceFollowupQueue } from './ChurchServiceFollowup';
import ChurchAdultAttendance from './ChurchAdultAttendance';
import ChurchAdultAttendanceBatch from './ChurchAdultAttendanceBatch';
import ChurchServicePrintPacket from './ChurchServicePrintPacket';
import ChurchCommunicationDrafts from './ChurchCommunicationDrafts';
import { ChurchFreeEventCoordinator,type ChurchCapacityReceipt } from './ChurchFreeEvents';
import { ChurchSmallGroupCoordinator } from './ChurchSmallGroups';
import { churchScheduleConflicts, type ChurchScheduleConflict } from './church-availability';
import { churchReadiness, downloadFieldReport, receiptPerson } from './field-service-reports';
import {rosterReview,qualificationReview,coverageWorklistMatches,type CoverageWorklist} from './church-coverage-readiness';
import bench from './service-field-workspaces.module.css';

const pane = { ...cardStyle, padding: space.lg };
const tiles = { display: 'grid', gap: space.md, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%, 260px),1fr))' };
const line = { display: 'flex', flexWrap: 'wrap' as const, alignItems: 'center', gap: space.sm };
const form = { display: 'grid', gap: space.sm };
const muted = { color: semantic.textMuted };
type Data = Record<string, string | number | boolean | null>;
const conflictLabel:Record<ChurchScheduleConflict,string>={unavailable:'Unavailable on this date',same_start:'Assigned to another service at the same start',overlap:'Assigned to another service during this staffing window'};
const weekdays=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

export default function ChurchOperations({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const { records, loading, error, working, canManage, refreshRequired, reload, create, update } = useIndustryRecords('church-ops', tenantId, canWrite);
  const [capacityReceipt,setCapacityReceipt]=useState<(ChurchCapacityReceipt&{tenantId:string})|null>(null);
  const confirmedCapacity=canManage&&canWrite&&capacityReceipt?.tenantId===tenantId?capacityReceipt:null;
  const [newcomerReceipt,setNewcomerReceipt]=useState<{tenantId:string;id:string}|null>(null);
  const [view, setView] = useState<'services' | 'roster' | 'resources' | 'giving' | 'care'>('services');
  const [mode, setMode] = useState<'upcoming' | 'attention' | 'all'>('upcoming');
  const [serviceLocation,setServiceLocation]=useState('');
  const [serviceId, setServiceId] = useState('');
  const [serviceSearch,setServiceSearch]=useState('');
  useEffect(()=>setServiceSearch(''),[tenantId]);
  const [roleWorklist,setRoleWorklist]=useState<{tenantId:string;serviceId:string;mode:CoverageWorklist}>({tenantId:'',serviceId:'',mode:'all'});
  const [blockerJump,setBlockerJump]=useState<ChurchBlockerTarget|null>(null);
  const [replacementJump,setReplacementJump]=useState<{tenantId:string;roleId:string;roleVersion:number;serviceVersion:number;requestId:string;reviewedVacancy?:true;candidate?:{id:string;version:number}}|null>(null);
  const [shortlistReceipt,setShortlistReceipt]=useState<{slot:string;receiptId:string}|null>(null);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  // A required fresh read temporarily removes every private role desk. Keep
  // the user's disclosure choice only for the exact role/tenant revision.
  const [openNoShowScopes,setOpenNoShowScopes]=useState<ReadonlySet<string>>(()=>new Set());
  useEffect(()=>{setOpenNoShowScopes(previous=>previous.size?new Set():previous);},[tenantId]);
  useEffect(()=>{if(!loading&&(!canManage||!canWrite||error))setOpenNoShowScopes(previous=>previous.size?new Set():previous);},[loading,canManage,canWrite,error]);
  const [localError, setLocalError] = useState('');
  const [cueNotice,setCueNotice]=useState<{tenantId:string;serviceId:string;text:string}|null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editingService, setEditingService] = useState('');
  const [templateId,setTemplateId] = useState('');
  const [showTemplates,setShowTemplates] = useState(false);
  const [savedDefaults,setSavedDefaults] = useState<{ id:string; name:string; time:string; location:string; date:string } | null>(null);
  const [templateEditor,setTemplateEditor] = useState<'new' | IndustryRecord | null>(null);
  const [retiringTemplate,setRetiringTemplate] = useState<IndustryRecord | null>(null);
  const volunteers = records.filter(r => r.kind === 'volunteer');
  const activeVolunteers = volunteers.filter(r => r.status === 'active');
  const services = records.filter(r => r.kind === 'service').sort((a, b) => [a.data.date, a.data.time].join(' ').localeCompare([b.data.date, b.data.time].join(' ')));
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  // One assessment feeds both the schedule worklist and the selected service.
  // A previously recorded confirmation is not proof that today's availability
  // or required qualification still covers the service window.
  const assessments=useMemo(()=>{
    const scoped=records.filter(row=>row.tenantId===tenantId);
    const byService=new Map<string,IndustryRecord[]>();
    for(const slot of scoped){
      if(slot.kind!=='coverage'||typeof slot.data.serviceId!=='string')continue;
      const rows=byService.get(slot.data.serviceId)??[];rows.push(slot);byService.set(slot.data.serviceId,rows);
    }
    const result=new Map<string,{slots:IndustryRecord[];total:number;pending:number;review:IndustryRecord[];
      conflicts:Map<string,ChurchScheduleConflict>;needsProof:(id:string,code:unknown)=>boolean;reasons:Map<string,string[]>}>();
    for(const service of scoped){
      if(service.kind!=='service')continue;
      const slots=byService.get(service.id)??[];
      const conflicts=churchScheduleConflicts(service,scoped);
      const campusZone=service.data.recurringCampusId?scoped.find(row=>row.kind==='church_campus'&&row.id===service.data.recurringCampusId)?.data.timeZone:undefined;
      const window=(!service.data.recurringCampusId||typeof campusZone==='string')?churchVolunteerWindow(service.data,typeof campusZone==='string'?campusZone:undefined):null;
      const needsProof=(id:string,code:unknown)=>canManage&&!!qualificationReview(id,code,scoped,tenantId,window,canManage);
      const reasons=new Map<string,string[]>();
      if(service.status==='planned')for(const slot of slots){
        if(slot.status==='open')continue;
        const volunteerId=String(slot.data.volunteerId??'');
        const conflict=conflicts.get(volunteerId);
        const issues=[rosterReview(slot,scoped,tenantId),conflict?conflictLabel[conflict]:null,
          service.data.recurringCampusId&&!window?.knownZone?'The campus staffing clock could not be verified.':null,
          qualificationReview(volunteerId,slot.data.qualificationCode,scoped,tenantId,window,canManage)].filter((issue):issue is string=>!!issue);
        if(issues.length)reasons.set(slot.id,issues);
      }
      const review=slots.filter(slot=>reasons.has(slot.id));
      result.set(service.id,{slots,total:slots.length,pending:slots.filter(slot=>slot.status!=='confirmed').length,review,conflicts,needsProof,reasons});
    }
    return result;
  },[records,tenantId,canManage]);
  const needsCoverage = (id: string) => {
    const state=assessments.get(id);
    return !state?.total||!!state.pending||!!state.review.length;
  };
  const savedLocation=(record:IndustryRecord)=>typeof record.data.location==='string'?record.data.location.trim():'';
  const serviceLocations=[...new Set(services.map(savedLocation).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const visibleServices = services.filter(r => (!serviceLocation||savedLocation(r)===serviceLocation)&&
    (mode === 'all' || (r.status === 'planned' && (mode !== 'attention' || needsCoverage(r.id)))));
  const selected = visibleServices.find(r => r.id === serviceId)
    ?? visibleServices.find(r => r.status === 'planned' && String(r.data.date) >= today)
    ?? visibleServices.find(r => r.status === 'planned') ?? visibleServices[0];
  const scopedServices=services.filter(row=>row.tenantId===tenantId);
  const todayServices=scopedServices.filter(row=>row.status==='planned'&&row.data.date===today);
  const nextService=scopedServices.find(row=>row.status==='planned'&&String(row.data.date)>today);
  const coverageNext=scopedServices.find(row=>row.status==='planned'&&String(row.data.date)>=today&&needsCoverage(row.id));
  const folded=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
  const searchTerms=folded(serviceSearch.trim()).split(/\s+/).filter(Boolean);
  const matchedServices=searchTerms.length?scopedServices.filter(row=>searchTerms.every(term=>folded([row.title,row.data.date,row.data.time,row.data.location,row.status].join(' ')).includes(term))):[];
  function selectWorkday(id:string){
    const exact=scopedServices.find(row=>row.id===id);
    if(!currentDesk||!exact)return;
    setMode('all');setServiceLocation('');setServiceId(exact.id);setReplacementJump(null);setBlockerJump(null);setServiceSearch('');
  }
  const template = showCreate ? services.find(entry => entry.id === templateId) : undefined;
  const templates = records.filter(row => row.kind === 'service_template' && row.status === 'active')
    .sort((a,b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const planningDefaults = savedDefaults ?? (template ? {
    id:template.id, name:template.title, time:String(template.data.time), location:String(template.data.location), date:'',
  } : null);
  const editingTemplate = templateEditor && templateEditor !== 'new' ? templateEditor : null;
  useEffect(()=>{if(!canManage||!canWrite)setReplacementJump(null);},[canManage,canWrite,tenantId]);
  const declineCounts=new Map<string,number>();
  const openDeclined=new Map<string,IndustryRecord[]>();
  if(canWrite&&canManage){
    for(const receipt of records){
      if(receipt.kind!=='coverage_receipt'||receipt.status!=='recorded'||receipt.data.toStatus!=='open'||
        receipt.data.source!=='volunteer-self-decline')continue;
      const key=JSON.stringify([receipt.data.serviceId,receipt.data.coverageId,receipt.data.version]);
      declineCounts.set(key,(declineCounts.get(key)??0)+1);
    }
    for(const role of records){
      const serviceId=role.data.serviceId;
      if(role.kind!=='coverage'||role.status!=='open'||role.data.volunteerId||typeof serviceId!=='string'||
        declineCounts.get(JSON.stringify([serviceId,role.id,role.version]))!==1)continue;
      const roles=openDeclined.get(serviceId)??[];
      roles.push(role);
      openDeclined.set(serviceId,roles);
    }
  }
  function reopenedRoles(service:IndustryRecord) {
    if(service.status!=='planned'||!openDeclined.has(service.id))return [];
    const campus=records.find(row=>row.kind==='church_campus'&&row.id===service.data.recurringCampusId&&row.status==='active');
    if(typeof campus?.data.timeZone!=='string')return [];
    const window=churchVolunteerWindow(service.data,campus.data.timeZone);
    return window?.knownZone&&window.duration&&window.instant>Date.now()?(openDeclined.get(service.id)??[]):[];
  }
  const selectedDeclines=selected?reopenedRoles(selected):[];
  const assessment=selected?assessments.get(selected.id):undefined;
  const slots=assessment?.slots??[];
  const blackouts=records.filter(row=>row.kind==='volunteer_blackout'&&row.status==='blocked');
  const conflictFor=(id:unknown)=>typeof id==='string'?assessment?.conflicts.get(id):undefined;
  const needsProof=(id:string,code:unknown)=>assessment?.needsProof(id,code)??false;
  const chosenVolunteer=(id:string,code:unknown)=>activeVolunteers.find(person=>person.id===id&&!conflictFor(id)&&!needsProof(id,code));
  const renderVolunteer=(person:IndustryRecord,code:unknown)=>{
    const conflict=conflictFor(person.id),unqualified=needsProof(person.id,code);
    return <option key={person.id} value={person.id} disabled={!!conflict||unqualified}>
      {person.title} · {String(person.data.team)}{conflict?' · '+conflictLabel[conflict]:''}{unqualified?' · Missing verified role qualification':''}
    </option>;
  };
  const conflictedSlots=assessment?.review??[];
  const roleMode=roleWorklist.tenantId===tenantId&&roleWorklist.serviceId===selected?.id?roleWorklist.mode:'all';
  const nextOpenRole=slots.find(slot=>slot.status==='open'&&!slot.data.volunteerId);
  function startRoleReview(role:IndustryRecord,candidate?:IndustryRecord){
    if(!canWrite||!canManage||disabled||error||getActiveTenantId()!==tenantId||!selected||selected.tenantId!==tenantId||
      selected.status!=='planned'||typeof selected.data.recurringCampusId!=='string'||role.tenantId!==tenantId||role.data.serviceId!==selected.id||
      role.status!=='open'||role.data.volunteerId||candidate&&(candidate.tenantId!==tenantId||candidate.status!=='active'))return;
    setRoleWorklist({tenantId,serviceId:selected.id,mode:'attention'});
    setReplacementJump({tenantId,roleId:role.id,roleVersion:role.version,serviceVersion:selected.version,requestId:crypto.randomUUID(),
      reviewedVacancy:true,...(candidate?{candidate:{id:candidate.id,version:candidate.version}}:{})});
  }
  const roleAttention=slots.filter(slot=>coverageWorklistMatches(slot.status,!!assessment?.reasons.has(slot.id),'attention')).length;
  const activeRun = selected ? getChurchRunOfShow(selected, records) : undefined;
  const cues = activeRun?.cues ?? [];
  const currentCue = activeRun?.current;
  const nextCue = activeRun?.next;
  const open = slots.filter(r => r.status === 'open').length;
  const assigned = slots.filter(r => r.status === 'assigned').length;
  const confirmed = slots.filter(r => r.status === 'confirmed').length;
  const disabled = working || loading || refreshRequired;
  const givingAllowed=canWrite&&canManage&&!disabled&&!error&&getActiveTenantId()===tenantId;
  const activeView=(view==='giving'&&!givingAllowed||view==='care'&&!canWrite)?'services':view;
  const ready = slots.length > 0 && confirmed === slots.length && conflictedSlots.length===0 && !disabled && !error;

  // This workday navigates to the exact already-authorized operating desk.
  // It never changes a role, closes a service or attests physical readiness.
  const currentDesk=!disabled&&!error&&getActiveTenantId()===tenantId;
  const openBlockers=selected?records.filter(row=>row.tenantId===tenantId&&row.kind==='service_blocker'&&row.data.serviceId===selected.id&&row.status==='open').length:0;
  const waitingCues=cues.filter(c=>c.status==='waiting').length;
  const focusStage=selected?.status==='completed'?'after-action':openBlockers?'readiness':roleAttention||!slots.length?'coverage':waitingCues?'cues':'readiness';
  function focusWorkday(stage:'readiness'|'coverage'|'arrival'|'cues'|'after-action'|'service'){
    if(!currentDesk||!selected||selected.tenantId!==tenantId||stage==='arrival'&&(!canManage||!canWrite)||stage==='after-action'&&(!canManage||!canWrite||selected.status!=='completed'))return;
    const id=stage==='service'?'church-selected-service-'+selected.id:serviceDayTarget(selected.id,stage);
    const target=document.getElementById(id);if(!target)return;
    const first=target.querySelector('details');if(stage!=='service'&&first instanceof HTMLDetailsElement)first.open=true;
    target.focus({preventScroll:true});target.scrollIntoView({block:'start'});
  }
  function openRosterDesk(id:'church-free-event-desk'|'church-small-group-desk'){
    if(!canWrite||!canManage||!currentDesk)return;
    setView('roster');setShowCreate(false);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(getActiveTenantId()!==tenantId)return;
      const target=document.getElementById(id);if(!target)return;
      const details=target.querySelector('details');if(details instanceof HTMLDetailsElement)details.open=true;
      target.focus({preventScroll:true});target.scrollIntoView({block:'start'});
    }));
  }

  async function handle(action: () => Promise<unknown>, success?: () => void) {
    setLocalError('');
    try { await action(); success?.(); }
    catch (err) { setLocalError(err instanceof Error ? err.message : 'The change was not saved.'); }
  }

  function cueServiceCurrent(service:IndustryRecord){
    return canWrite&&!disabled&&!error&&getActiveTenantId()===tenantId&&service.tenantId===tenantId&&
      service.status==='planned'&&records.some(row=>row.id===service.id&&row.kind==='service'&&row.tenantId===tenantId&&
        row.version===service.version&&row.status==='planned');
  }
  function changeCue(service:IndustryRecord,cue:IndustryRecord,status:'waiting'|'done'){
    const current=records.find(row=>row.id===cue.id);
    if(!cueServiceCurrent(service)||!current||!currentChurchCue(service,cue,current,tenantId)||cue.status===status)return;
    setCueNotice(null);
    void handle(()=>update(current,{status},saved=>confirmsChurchCue(service,current,status,saved)),()=>{
      if(getActiveTenantId()===tenantId)setCueNotice({tenantId,serviceId:service.id,text:status==='done'?
        'Completed: '+cue.title+'. Progress follows the exact saved run sheet.':'Reopened: '+cue.title+'. Review the next waiting cue.'});
    });
  }
  function createCue(event:FormEvent<HTMLFormElement>,service:IndustryRecord){
    event.preventDefault();
    if(!cueServiceCurrent(service))return;
    const target=event.currentTarget,fields=new FormData(target);
    const title=String(fields.get('title')??'').trim();
    const data={serviceId:service.id,time:String(fields.get('time')??''),owner:String(fields.get('owner')??'').trim(),
      instruction:String(fields.get('instruction')??'').trim()};
    const existing=records.map(row=>row.id);
    setCueNotice(null);
    void handle(()=>create({kind:'service_cue',title,status:'waiting',data},saved=>confirmsNewChurchCue(service,title,data,existing,saved)),()=>{
      if(getActiveTenantId()!==tenantId)return;
      target.reset();setCueNotice({tenantId,serviceId:service.id,text:'Added to run sheet: '+title+'.'});
      const input=target.elements.namedItem('title');if(input instanceof HTMLInputElement)input.focus();
    });
  }

  function openSavedTemplate(entry: IndustryRecord, date='') {
    setTemplateId('');
    setSavedDefaults({id:entry.id,name:String(entry.data.serviceName),time:String(entry.data.time),
      location:String(entry.data.location),date});
    setShowCreate(true);
    requestAnimationFrame(()=>document.getElementById('church-service-plan-form')?.focus());
  }

  function submit(event: FormEvent<HTMLFormElement>, kind: string, status: string, details: (fields: FormData) => Data, success?: (id: string) => void) {
    event.preventDefault();
    const target = event.currentTarget;
    const fields = new FormData(target);
    void handle(async () => {
      const item = await create({ kind, status, title: String(fields.get('title') ?? ''), data: details(fields) });
      target.reset();
      if (item) success?.(item.id);
    });
  }

  return <section aria-label="Church Operations" style={{ display: 'grid', gap: space.md }}>
    <header style={{ ...pane, borderLeft: '4px solid var(--industry-accent, #a78bfa)',minWidth:0,overflowWrap:'anywhere' }}>
      <div style={{display:'flex',alignItems:'center',gap:10}}><span aria-hidden="true" style={{width:46,height:46,flexShrink:0,background:'center / contain no-repeat url(/app-brand/church-ops-mark.svg)'}}/><div><p style={{...muted,margin:0,fontSize:12,letterSpacing:'.09em',fontWeight:800}}>CHURCH OPERATIONS</p><h2 style={{margin:'3px 0'}}>Service Planning & Volunteer Coverage</h2></div></div>
      <p>Plan each service, fill its roles from your roster, and confirm coverage before the day-of handoff.</p>
      <nav aria-label="Church workspaces" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,158px),1fr))',gap:8}}>
          <Link href="/church-work" style={{...buttonStyles.primary,minHeight:44,display:'flex',alignItems:'center',gap:8,textDecoration:'none'}}><HeartHandshake aria-hidden="true" size={19}/>My Church work</Link>
        <button type="button" aria-pressed={activeView === 'services'} style={{...(activeView === 'services' ? buttonStyles.primary : buttonStyles.secondary),minHeight:44}} onClick={() => { setView('services'); setShowCreate(false); }}><CalendarDays aria-hidden="true" size={17}/>Service plan</button>
        <button type="button" aria-pressed={activeView === 'roster'} style={{...(activeView === 'roster' ? buttonStyles.primary : buttonStyles.secondary),minHeight:44}} onClick={() => { setView('roster'); setShowCreate(false); }}><Users aria-hidden="true" size={17}/>Volunteer roster ({activeVolunteers.length})</button>
        <button type="button" aria-pressed={activeView==='resources'} style={{...(activeView==='resources'?buttonStyles.primary:buttonStyles.secondary),minHeight:44}}
          onClick={()=>{setView('resources');setShowCreate(false);}}><Box aria-hidden="true" size={17}/>Rooms and equipment</button>
        {canWrite&&<button type="button" aria-pressed={activeView==='care'} style={activeView==='care'?buttonStyles.primary:buttonStyles.secondary}
          onClick={()=>{setView('care');setShowCreate(false);}}>Private care</button>}
        {givingAllowed&&<button type="button" aria-pressed={activeView==='giving'} style={activeView==='giving'?buttonStyles.primary:buttonStyles.secondary}
          onClick={()=>{setView('giving');setShowCreate(false);}}>Check a giving deposit</button>}
        <button type="button" style={buttonStyles.secondary} disabled={working || loading} onClick={() => { setLocalError('');setCueNotice(null); void reload(); }}><RefreshCw aria-hidden="true" size={16}/>Refresh</button>
      </nav>
    </header>
    {activeView==='giving'&&canWrite&&!disabled&&!error&&getActiveTenantId()===tenantId&&<ChurchGivingLedgerEntry key={tenantId+':finance-ledger'} tenantId={tenantId}/>}
    {(error || localError) && <p role="alert">{localError || error}</p>}
    {loading && <p role="status">Loading church records…</p>}
    {activeView==='services'&&<section aria-label="Service operations workday" style={{...pane,padding:0,overflow:'hidden',minWidth:0,overflowWrap:'anywhere'}}>
      <div style={{padding:'clamp(14px,3vw,24px)',color:'#fff',backgroundImage:'linear-gradient(90deg,rgba(31,21,59,.97),rgba(46,29,80,.78) 66%,rgba(27,20,49,.58)),url(/app-brand/church-ops-hero.webp)',backgroundSize:'cover',backgroundPosition:'center'}}>
        <small style={{letterSpacing:'.12em',fontWeight:800}}>SERVICE WORKDAY / SELECTED PLAN</small>
        <h3 style={{margin:'7px 0',fontSize:'clamp(21px,3vw,28px)'}}>{selected?.title??'Choose or plan the next service'}</h3>
        {selected?<p style={{margin:'4px 0'}}>{String(selected.data.date)} · {String(selected.data.time)} local · {String(selected.data.location)}</p>:<p>Plan, staff and hand off the actual service. Each team retains its own permission and responsibilities.</p>}
        {selected&&<strong>{selected.status==='completed'?'Recorded held':selected.status==='cancelled'?'Cancelled':'Open service plan'}</strong>}
      </div>
      <div style={{padding:14,display:'grid',gap:12}}>
       {!currentDesk&&<p role="status" style={muted}>Current service records require a refresh. No new review is opened from this desk.</p>}
       {scopedServices.length>0&&<>
        <div aria-label="Quick service selection" style={{display:'grid',gap:8,gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,168px),1fr))'}}>
         {todayServices.slice(0,6).map(row=><button key={row.id} type="button" aria-pressed={selected?.id===row.id} style={{...(selected?.id===row.id?buttonStyles.primary:buttonStyles.secondary),minHeight:52,whiteSpace:'normal',textAlign:'left'}} disabled={!currentDesk} onClick={()=>selectWorkday(row.id)}><strong>Today · {String(row.data.time)}</strong><br/>{row.title} · {String(row.data.location)}</button>)}
         {nextService&&<button type="button" style={{...buttonStyles.secondary,minHeight:52,whiteSpace:'normal',textAlign:'left'}} disabled={!currentDesk} onClick={()=>selectWorkday(nextService.id)}><strong>Next scheduled service</strong><br/>{String(nextService.data.date)} · {nextService.title}</button>}
         {coverageNext&&<button type="button" style={{...buttonStyles.secondary,minHeight:52,whiteSpace:'normal',textAlign:'left'}} disabled={!currentDesk} onClick={()=>selectWorkday(coverageNext.id)}><strong>Next service needing coverage</strong><br/>{String(coverageNext.data.date)} · {coverageNext.title}</button>}
        </div>
        {todayServices.length>6&&<small>{todayServices.length-6} additional planned services today. Find them below.</small>}
        <label style={{display:'grid',gap:5,fontWeight:700}}>Find a loaded service by name, location, date or time
         <input type="search" value={serviceSearch} maxLength={100} autoComplete="off" placeholder="Sanctuary, Sunday, 2026-12-29…" disabled={!currentDesk} onChange={e=>setServiceSearch(e.target.value)} style={{width:'100%',minWidth:0,minHeight:44,boxSizing:'border-box'}}/>
        </label>
        {searchTerms.length>0&&<section aria-label="Matching loaded service plans" style={{display:'grid',gap:6}}>
         <p role="status" style={{margin:0}}>{matchedServices.length} matching loaded service{matchedServices.length===1?'':'s'}. {matchedServices.length>8?'Showing the first eight; refine the search.':''}</p>
         {matchedServices.slice(0,8).map(row=><button key={row.id} type="button" aria-pressed={selected?.id===row.id} style={{...buttonStyles.secondary,minHeight:44,textAlign:'left',whiteSpace:'normal'}} disabled={!currentDesk} onClick={()=>selectWorkday(row.id)}>{String(row.data.date)} · {String(row.data.time)} · {row.title} · {String(row.data.location)} ({row.status})</button>)}
        </section>}
        <label style={{display:'grid',gap:5,fontWeight:700}}>Choose service for workday<select style={{width:'100%',minWidth:0,minHeight:44}} disabled={!currentDesk}
         value={selected?.id??''} onChange={e=>selectWorkday(e.target.value)}>
         <option value="">Choose a service</option>{scopedServices.map(row=><option key={row.id} value={row.id}>{String(row.data.date)} · {String(row.data.time)} · {row.title} ({row.status})</option>)}</select></label>
       </>}
       {selected&&<>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,135px),1fr))',gap:8}}>
         {([{heading:'Open blockers',value:openBlockers,icon:ClipboardCheck},{heading:'Confirmed roles',value:confirmed+' / '+slots.length,icon:Users},{heading:'Waiting run-sheet cues',value:waitingCues,icon:ListMusic}]).map(item=><article key={item.heading} style={{border:'1px solid rgba(167,139,250,.35)',borderRadius:10,padding:12,display:'grid',gap:4,minWidth:0}}>
           <item.icon aria-hidden="true" size={19} color="#b8a0f2"/><strong style={{fontSize:23}}>{currentDesk?item.value:'—'}</strong><small style={muted}>{item.heading}</small></article>)}
        </div>
        <p style={{margin:0,...muted}}>Recorded service records only. These counts do not establish attendance, readiness in the building or safeguarding clearance.</p>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,180px),1fr))',gap:8}}>
         {selected.status==='planned'&&<button type="button" style={{...buttonStyles.primary,minHeight:44,whiteSpace:'normal'}} disabled={!currentDesk} onClick={()=>focusWorkday(focusStage)}>
           <ArrowRight aria-hidden="true" size={18}/>{focusStage==='readiness'?'Review current service readiness':focusStage==='coverage'?'Review selected service staffing':'Open selected run of show'}</button>}
         <button type="button" style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}} disabled={!currentDesk} onClick={()=>focusWorkday('service')}>Open selected service desk</button>
         {canWrite&&canManage&&selected.status==='planned'&&<button type="button" style={{...buttonStyles.secondary,minHeight:44,whiteSpace:'normal'}} disabled={!currentDesk} onClick={()=>focusWorkday('arrival')}><DoorOpen aria-hidden="true" size={17}/>Open adult arrival desk</button>}
         {canWrite&&canManage&&selected.status==='completed'&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!currentDesk} onClick={()=>focusWorkday('after-action')}>Open selected service closeout</button>}
        </div>
       </>}
       {canWrite&&canManage&&currentDesk&&<div style={{display:'flex',flexWrap:'wrap',gap:8,borderTop:'1px solid rgba(167,139,250,.35)',paddingTop:10}}>
        <div style={{flex:'1 1 180px',minWidth:0}}><strong>Free event coordination</strong><p style={{margin:'4px 0',...muted}}>{records.filter(row=>row.tenantId===tenantId&&row.kind==='church_free_event'&&row.status==='open').length} free events open for registration in the loaded workspace</p><button type="button" style={{...buttonStyles.secondary,minHeight:44}} onClick={()=>openRosterDesk('church-free-event-desk')}>Open event coordination</button></div>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} onClick={()=>openRosterDesk('church-small-group-desk')}>Open small-group coordination</button>
       </div>}
      </div>
    </section>}
    {activeView==='care' ? <ChurchPrivateCare key={tenantId} tenantId={tenantId}/> : activeView==='giving' ? <ChurchGivingCountCheck key={tenantId} tenantId={tenantId}/> : activeView === 'roster' ? <div style={tiles}>
      <section style={pane}>
        <h3>Teams & volunteers</h3>
        {canWrite&&canManage&&<ChurchVolunteerAccountLinks key={tenantId+':volunteer-links'} tenantId={tenantId} roster={volunteers} disabled={disabled||!!error}/>}
        {canWrite&&canManage&&<ChurchVolunteerInterestManager key={tenantId+':volunteer-interest'} tenantId={tenantId} disabled={disabled||!!error}/> }
        {canWrite&&canManage&&<ChurchCommunicationDrafts key={tenantId+':communication-drafts'} records={records} disabled={disabled||!!error}
          create={create} update={update} run={handle}/>}
        {confirmedCapacity&&<p role="status">Registration limit increased to {confirmedCapacity.capacity} ·
          {' '}{confirmedCapacity.promotedCount} promoted from the waitlist · Receipt {confirmedCapacity.receiptId}.</p>}
        {canWrite&&canManage&&<div id="church-free-event-desk" tabIndex={-1} style={{scrollMarginTop:16,minWidth:0}}><ChurchFreeEventCoordinator key={tenantId+':free-events'} tenantId={tenantId} records={records} disabled={disabled||!!error}
          create={create} update={update} run={handle} reload={reload}
          onCapacityReceipt={receipt=>setCapacityReceipt({...receipt,tenantId})}/></div>}
        {canWrite&&canManage&&<div id="church-small-group-desk" tabIndex={-1} style={{scrollMarginTop:16,minWidth:0}}><ChurchSmallGroupCoordinator key={tenantId+':small-groups'} records={records} disabled={disabled||!!error}
          create={create} update={update} run={handle} onScheduleChanged={reload}/></div>}
        {canWrite&&canManage&&<ChurchNewcomerCoordinator key={tenantId+':newcomer'} tenantId={tenantId} records={records} disabled={disabled||!!error}
          create={create} run={handle} receiptId={newcomerReceipt?.tenantId===tenantId?newcomerReceipt.id:undefined}
          onReassigned={id=>{setNewcomerReceipt({tenantId,id});reload();}} onOptOut={reload} onDueChanged={reload}/>}
        {canWrite&&canManage&&<ChurchQualificationRenewal key={tenantId} tenantId={tenantId} records={records} disabled={disabled||!!error} reload={reload}/>}
        {canWrite&&canManage&&<ChurchVolunteerQualifications records={records} disabled={disabled||!!error} create={create} update={update} run={handle}/>}
        {canWrite&&canManage&&<ChurchRosterDuplicateReview key={tenantId+':roster-duplicates'} tenantId={tenantId} roster={volunteers} disabled={disabled||!!error}/>}
        {canWrite&&canManage&&<ChurchRosterTeamChange key={tenantId+':roster-team-change'} tenantId={tenantId} roster={volunteers} disabled={disabled||!!error} onChanged={reload}/>}
        <ChurchRosterImport key={tenantId+':roster-import'} tenantId={tenantId} canManage={canWrite && canManage}
          disabled={disabled || !!error} onComplete={reload}/>
        {volunteers.length === 0 ? <p>No volunteers added yet.</p> : <ul>
          {volunteers.map(person => <li key={person.id}>
            <strong>{person.title}</strong> · {String(person.data.team)} · {person.status === 'active' ? 'Available for assignment' : 'Inactive'}
            {person.data.roleNotes && <p>{String(person.data.roleNotes)}</p>}
            {canWrite && <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void handle(() => update(person, { status: person.status === 'active' ? 'inactive' : 'active' }))}>{person.status === 'active' ? 'Mark inactive' : 'Reactivate'}</button>}
            {canWrite && canManage && <details style={{marginBlock:space.sm}}>
              <summary>Unavailable dates for {person.title}</summary>
              <p>Record dates only, not a private reason. Dates include the first and last day.</p>
              <ul>{blackouts.filter(block=>block.data.volunteerId===person.id).map(block=><li key={block.id}>
                {String(block.data.from)} through {String(block.data.through)}{' '}
                <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error}
                  aria-label={'Clear unavailable dates '+String(block.data.from)+' through '+String(block.data.through)}
                  onClick={()=>void handle(()=>update(block,{status:'withdrawn'}))}>Clear dates</button>
              </li>)}</ul>
              {person.status==='active' && <form style={form} onSubmit={event=>{
                event.preventDefault();
                const target=event.currentTarget;
                const fields=new FormData(target);
                void handle(()=>create({kind:'volunteer_blackout',status:'blocked',title:'Volunteer unavailable',
                  data:{volunteerId:person.id,from:String(fields.get('from')),through:String(fields.get('through'))}}),()=>target.reset());
              }}>
                <label>First unavailable date <input name="from" type="date" required /></label>
                <label>Last unavailable date <input name="through" type="date" required /></label>
                <button type="submit" style={buttonStyles.secondary} disabled={disabled || !!error}>Save unavailable dates</button>
              </form>}
              {person.status==='active'&&<ChurchRosterAvailability key={tenantId+':'+person.id+':'+person.version} tenantId={tenantId} person={person} disabled={disabled||!!error} onChanged={reload}/>}
            </details>}
          </li>)}
        </ul>}
      </section>
      {canWrite && <form style={{ ...pane, ...form }} onSubmit={e => submit(e, 'volunteer', 'active', f => ({ team: String(f.get('team')), roleNotes: String(f.get('notes')) }))}>
        <h3>Add a volunteer</h3>
        <label>Volunteer name <input name="title" required minLength={2} maxLength={160} /></label>
        <label>Team <input name="team" required maxLength={90} placeholder="Hospitality, Worship, Media…" /></label>
        <label>Role notes <textarea name="notes" maxLength={300} /></label>
        <button type="submit" style={buttonStyles.primary} disabled={disabled}>Add to roster</button>
      </form>}
    </div> : activeView==='resources' ? <ChurchResources key={tenantId} tenantId={tenantId} records={records} today={today} canWrite={canWrite}
      canManage={canManage} disabled={disabled||!!error} reload={reload} create={create} update={update} run={handle}/> : <>
      <div style={line}>
        <label>Show services <select value={mode} onChange={e => { const value = e.target.value; setMode(value === 'all' || value === 'attention' ? value : 'upcoming'); }}>
          <option value="upcoming">Open service plans</option><option value="attention">Needs coverage</option><option value="all">All service plans</option>
        </select></label>
        {(serviceLocations.length>1||serviceLocation)&&<label style={{maxWidth:'100%',minWidth:0}}>Service location <select
          style={{maxWidth:'100%',minWidth:0}} value={serviceLocation} disabled={disabled} onChange={e=>{setReplacementJump(null);setServiceLocation(e.target.value);}}>
          <option value="">All saved locations</option>
          {serviceLocation&&!serviceLocations.includes(serviceLocation)&&<option value={serviceLocation} disabled>Previously selected location</option>}
          {serviceLocations.map(location=><option key={location} value={location}>{location}</option>)}
        </select></label>}
        {canWrite && <button type="button" style={buttonStyles.secondary} onClick={() => {setTemplateId('');setSavedDefaults(null);setShowCreate(v => !v);}} aria-expanded={showCreate}>{showCreate ? 'Hide service form' : 'Plan a service'}</button>}
        <button type="button" style={buttonStyles.secondary} aria-expanded={showTemplates} onClick={() => setShowTemplates(v => !v)}>
          {showTemplates ? 'Hide saved templates' : 'Saved templates'}
        </button>
      </div>
      {canWrite&&canManage&&<ChurchCampusSchedule key={'campus-schedule:'+tenantId} tenantId={tenantId} records={records} disabled={disabled||!!error}
        create={create} update={update} run={handle} onClosure={reload} onCreated={id=>{setServiceLocation('');setServiceId(id);setMode('all');reload();}}/>}
      {canWrite&&canManage&&<ChurchFutureRoleRelease key={'release:'+tenantId} tenantId={tenantId} records={records} disabled={disabled||!!error} reload={reload}/>}
      {canWrite&&canManage&&<ChurchCoverageReconciliation key={'coverage-reconciliation:'+tenantId} tenantId={tenantId} records={records} disabled={disabled||!!error} reload={reload} onOpen={id=>{setServiceLocation('');setServiceId(id);setMode('all');}}/>}
      {showTemplates && <section aria-label="Saved service templates" style={{ ...pane, overflowWrap:'anywhere' }}>
        <h3>Saved service templates</h3>
        <p>Reuse a service name, local start and location. Each plan gets its own date, handoff, volunteers and cues.</p>
        {templates.length === 0 ? <p>No active templates.</p> : <ul>{templates.map(entry => {
          const weeklyDates=churchTemplateDates(today,{tenantId,title:String(entry.data.serviceName),
            time:String(entry.data.time),location:String(entry.data.location),weeklyDay:String(entry.data.weeklyDay??'')},services);
          return <li key={entry.id}>
          <strong>{entry.title}</strong> · {String(entry.data.time)} local · {String(entry.data.location)}
          <div style={{ ...line, marginBlock: space.sm }}>
            {canWrite && <button type="button" style={buttonStyles.primary} disabled={disabled || !!error} onClick={()=>openSavedTemplate(entry)}>Use {entry.title}</button>}
            {canWrite && canManage && <>
              <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error}
                onClick={()=>setTemplateEditor(entry)}>Edit {entry.title}</button>
              {retiringTemplate?.id === entry.id ? <>
                <p>Retiring this template will not change existing service plans.</p>
                <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error}
                  onClick={()=>void handle(()=>update(retiringTemplate,{status:'retired'}),()=>setRetiringTemplate(null))}>Confirm retirement</button>
                <button type="button" style={buttonStyles.secondary} onClick={()=>setRetiringTemplate(null)}>Keep template</button>
              </> : <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error}
                onClick={()=>setRetiringTemplate(entry)}>Retire {entry.title}</button>}
            </>}
          </div>
          {weeklyDates.length>0 && <details style={{ marginBlock:space.sm }}>
            <summary>Next dates for {entry.title}</summary>
            <p>Review one date at a time. No plans are added until you save. Check the date for the service location.</p>
            <ul>{weeklyDates.map(({date,occupied})=><li key={date}>
              {date} · {String(entry.data.time)} local {occupied
                ? <span>· Matching service already listed</span>
                : canWrite && <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error}
                  onClick={()=>openSavedTemplate(entry,date)}>Review {date}</button>}
            </li>)}</ul>
          </details>}
        </li>;})}</ul>}
        {canWrite && canManage && <>
          <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error}
            onClick={()=>setTemplateEditor('new')}>Create service template</button>
          {templateEditor && <form aria-label="Template defaults" key={editingTemplate?.id ?? 'new'} style={{ ...form, marginBlock:space.md }} onSubmit={event=>{
            event.preventDefault();
            const fields=new FormData(event.currentTarget);
            const title=String(fields.get('templateName'));
            const weeklyDay=String(fields.get('weeklyDay')??'');
            const data={serviceName:String(fields.get('serviceName')),time:String(fields.get('time')),location:String(fields.get('location')),
              ...(weeklyDay || editingTemplate?.data.weeklyDay ? {weeklyDay} : {})};
            void handle(()=>editingTemplate ? update(editingTemplate,{title,data}) :
              create({kind:'service_template',status:'active',title,data}),()=>setTemplateEditor(null));
          }}>
            <label>Template name <input name="templateName" required minLength={2} maxLength={160} defaultValue={editingTemplate?.title??''}/></label>
            <label>Default service name <input name="serviceName" required minLength={2} maxLength={160} defaultValue={String(editingTemplate?.data.serviceName??'')}/></label>
            <label>Default local start <input name="time" type="time" required defaultValue={String(editingTemplate?.data.time??'')}/></label>
            <label>Default location <input name="location" required maxLength={120} defaultValue={String(editingTemplate?.data.location??'')}/></label>
            <label>Suggest weekly dates <select name="weeklyDay" defaultValue={String(editingTemplate?.data.weeklyDay??'')}>
              <option value="">No weekly suggestion</option>
              {weekdays.map((weekday,index)=><option key={weekday} value={String(index)}>{weekday}</option>)}
            </select></label>
            <button type="submit" style={buttonStyles.primary} disabled={disabled || !!error}>Save template</button>
            <button type="button" style={buttonStyles.secondary} onClick={()=>setTemplateEditor(null)}>Cancel template edit</button>
          </form>}
        </>}
      </section>}
      {canWrite && showCreate && <form id="church-service-plan-form" tabIndex={-1} key={planningDefaults ? planningDefaults.id+':'+planningDefaults.date : 'blank'} style={{ ...pane, ...form }} onSubmit={e => submit(e, 'service', 'planned', f => ({ date: String(f.get('date')), time: String(f.get('time')), durationMinutes: String(f.get('durationMinutes')), location: String(f.get('location')), handoff: String(f.get('handoff')) }), id => { setServiceLocation(''); setServiceId(id); setShowCreate(false); })}>
        <h3>{planningDefaults?'Plan another service':'Plan a service'}</h3>
        {planningDefaults&&<p style={muted}>Pick a new date. The previous handoff, volunteers and run sheet are not copied.</p>}
        <label>Service name <input name="title" required minLength={2} maxLength={160} defaultValue={planningDefaults?.name??''} /></label>
        <div style={line}>
          <label>Local date <input name="date" type="date" required defaultValue={planningDefaults?.date??''} /></label>
          <label>Local start <input name="time" type="time" required defaultValue={planningDefaults?.time??''} /></label>
        </div>
        <label>Staffing duration in minutes (optional) <input name="durationMinutes" type="number" min={1} max={720} /></label>
        <label>Location <input name="location" required maxLength={120} defaultValue={planningDefaults?.location??''} /></label>
        <label>Team handoff <textarea name="handoff" maxLength={600} /></label>
        <button type="submit" style={buttonStyles.primary} disabled={disabled}>Save service plan</button>
      </form>}
      {canWrite&&<ChurchMyReadinessTasks key={tenantId+':my-readiness-work'} tenantId={tenantId} disabled={disabled||!!error} reload={reload} onOpen={target=>{
          if(disabled||error||target.tenantId!==tenantId||getActiveTenantId()!==tenantId)return;
          const exactService=records.find(row=>row.tenantId===tenantId&&row.id===target.serviceId&&row.kind==='service'&&row.status==='planned'&&row.version===target.serviceVersion);
          const exactBlocker=records.find(row=>row.tenantId===tenantId&&row.id===target.blockerId&&row.kind==='service_blocker'&&row.status==='open'&&row.data.serviceId===target.serviceId&&row.version===target.blockerVersion);
          if(!exactService||!exactBlocker)return;
          setServiceLocation('');setMode('upcoming');setServiceId(target.serviceId);setReplacementJump(null);setBlockerJump(target);
      }}/>}
      {canManage&&<ChurchReadinessQueue key={tenantId+':readiness-blockers'} tenantId={tenantId} records={records} today={today}
        disabled={disabled||!!error} reload={reload} onOpen={target=>{
          if(disabled||error||target.tenantId!==tenantId||getActiveTenantId()!==tenantId)return;
          const exactService=records.find(row=>row.tenantId===tenantId&&row.id===target.serviceId&&row.kind==='service'&&
            row.status==='planned'&&row.version===target.serviceVersion);
          const exactBlocker=records.find(row=>row.tenantId===tenantId&&row.id===target.blockerId&&row.kind==='service_blocker'&&
            row.status==='open'&&row.data.serviceId===target.serviceId&&row.version===target.blockerVersion);
          if(!exactService||!exactBlocker)return;
          setServiceLocation('');setMode('upcoming');setServiceId(target.serviceId);setReplacementJump(null);setBlockerJump(target);
        }}/>}
      {canWrite&&canManage&&<ReplacementRequestQueue key={tenantId+':substitutions'} tenantId={tenantId} records={records}
        disabled={disabled||!!error} onOpen={target=>{
          if(disabled||error||getActiveTenantId()!==tenantId)return;
          setServiceLocation('');setMode('upcoming');setServiceId(target.serviceId);setReplacementJump(null);setBlockerJump(null);
          setRoleWorklist({tenantId,serviceId:target.serviceId,mode:'all'});
        }}/>}
      {canWrite&&canManage&&<ChurchServiceFollowupQueue key={'service-followup-queue:'+tenantId} tenantId={tenantId} disabled={disabled||!!error}/>}
      <div style={tiles}>
        <section style={pane} aria-label="Service schedule">
          <h3>Service schedule</h3>
          {visibleServices.length === 0 ? <p>{loading ? 'Loading schedule…' : 'No service plans in this view.'}</p> : visibleServices.map(entry => <article key={entry.id} style={{ marginBlock: space.sm }}>
            <button type="button" style={buttonStyles.secondary} aria-pressed={entry.id === selected?.id} onClick={() => {setReplacementJump(null);setBlockerJump(null);setServiceId(entry.id);}}>
              {String(entry.data.date)} · {String(entry.data.time)} · {entry.title}
            </button>
            <p style={muted}>{String(entry.data.location)} · {entry.status}</p>
            {reopenedRoles(entry).map(role=><button key={role.id} type="button" style={buttonStyles.secondary}
              disabled={disabled||!!error} onClick={()=>{
                setServiceId(entry.id);
                setReplacementJump({tenantId,roleId:role.id,roleVersion:role.version,serviceVersion:entry.version,requestId:crypto.randomUUID()});
              }}>Find replacement for {role.title}</button>)}
            {entry.status==='planned'&&<p style={muted}>{disabled||error?'Coverage needs a current refresh':(()=>{
              const state=assessments.get(entry.id);
              if(!state?.total)return 'No roles added yet';
              const tasks=[];
              if(state.pending)tasks.push(state.pending+(state.pending===1?' role needs confirmation':' roles need confirmation'));
              if(state.review.length)tasks.push(state.review.length+(state.review.length===1?' assignment needs review':' assignments need review'));
              return tasks.join(' · ')||'All roles confirmed in loaded records';
            })()}</p>}
          </article>)}
        </section>
        {selected && <section id={'church-selected-service-'+selected.id} tabIndex={-1} style={{...pane,scrollMarginTop:16,minWidth:0}} aria-label="Coverage and handoff" key={selected.id}>
          <div className={bench.serviceBanner}><span className={bench.eyebrow}>SERVICE RUN SHEET</span><h3>{selected.title}: Coverage & handoff</h3>
            <time dateTime={String(selected.data.date)}>{String(selected.data.date)} · {String(selected.data.time)} local · {String(selected.data.location)}</time>
            <p>{selected.data.durationMinutes?String(selected.data.durationMinutes)+' minute staffing window':'Start only; no duration recorded'}</p>
            <div className={bench.meter} aria-hidden="true"><span style={{ width: (slots.length ? 100 * confirmed / slots.length : 0) + '%' }}/></div>
            <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error} onClick={() => downloadFieldReport('service-handoff', selected.id, churchReadiness(selected, records, new Date().toISOString(),assessment?.reasons))}>Download dated readiness summary</button>
            {canManage&&selected.status==='planned'&&<ChurchServicePrintPacket key={tenantId+':print:'+selected.id+':'+selected.version} service={selected} records={records} disabled={disabled||!!error}/>}
          </div>
          <p><strong>{selected.status === 'cancelled' ? 'Service cancelled' : selected.status === 'completed' ? 'Service held' : ready ? 'Coverage confirmed' : 'Coverage still needed'}</strong> · {open} open · {assigned} awaiting confirmation · {confirmed} confirmed</p>
          {canWrite && selected.status!=='cancelled' && <button type="button" style={buttonStyles.secondary} onClick={()=>{
            setSavedDefaults(null);setTemplateId(selected.id);setShowCreate(true);
            requestAnimationFrame(()=>document.getElementById('church-service-plan-form')?.focus());
          }}>Use as starting point</button>}
          <ChurchServiceDay key={tenantId+':day:'+selected.id} tenantId={tenantId} service={selected} records={records} canWrite={canWrite}
            canManage={canManage} coverageReviewCount={conflictedSlots.length} disabled={disabled||!!error} closeService={async(action,row)=>{
              const exact=records.find(r=>r.tenantId===tenantId&&r.id===row.id&&r.status==='planned'&&r.version===row.version);
              if(!canWrite||disabled||error||getActiveTenantId()!==tenantId||!exact||exact.id!==selected.id)throw Error('Refresh the exact service before closing.');
              await update(exact,{status:action},saved=>saved.tenantId===tenantId&&saved.id===exact.id&&saved.kind==='service'&&
                saved.status===action&&saved.version===exact.version+1);
              setMode('all');setServiceId(exact.id);setServiceLocation('');setRoleWorklist({tenantId,serviceId:exact.id,mode:'all'});
            }}/>
          <div id={serviceDayTarget(selected.id,'readiness')} tabIndex={-1} style={{scrollMarginTop:16}}>
          <ChurchReadiness service={selected} records={records} canWrite={canWrite} canManage={canManage}
            disabled={disabled||!!error} create={create} update={update} run={handle} reload={reload}
            target={canManage&&blockerJump?.tenantId===tenantId&&blockerJump.serviceId===selected.id?blockerJump:null}/></div>
          <div id={serviceDayTarget(selected.id,'arrival')} tabIndex={-1} style={{scrollMarginTop:16}}>
          {canWrite&&canManage&&<ChurchAdultAttendance key={selected.id} service={selected} records={records}
            disabled={disabled||!!error} create={create} run={handle}/>}
          {canWrite&&canManage&&<ChurchAdultAttendanceBatch key={tenantId+':adult-arrivals:'+selected.id} service={selected} records={records} disabled={disabled||!!error} onSaved={reload}/>}
          {canWrite&&canManage&&<ChurchAdultServiceDoor key={tenantId+'-'+selected.id} tenantId={tenantId} serviceId={selected.id}
            disabled={disabled||!!error}/>}</div>
          <div id={serviceDayTarget(selected.id,'after-action')} tabIndex={-1} style={{scrollMarginTop:16}}>
          {canWrite&&canManage&&selected.status==='completed'&&<ChurchStaffingCloseout key={tenantId+':'+selected.id+':'+selected.version}
            tenantId={tenantId} service={selected} disabled={disabled||!!error}/>}
          {canWrite&&canManage&&<ChurchServiceFollowupCoordinator key={selected.id} tenantId={tenantId} service={selected}
            records={records} disabled={disabled||!!error} create={create} run={handle} onChanged={reload}/>}</div>
          <div id={serviceDayTarget(selected.id,'cues')} tabIndex={-1} style={{scrollMarginTop:16}}>
          {canWrite&&canManage&&selected.status==='planned'&&<ChurchProducerResourceManager key={tenantId+':'+selected.id+':'+selected.version} tenantId={tenantId} serviceId={selected.id} serviceVersion={selected.version} disabled={disabled||!!error} reload={reload}/>}
          {canWrite&&canManage&&<ChurchProducerCoordinator key={selected.id} tenantId={tenantId}
            service={{id:selected.id,title:selected.title,status:selected.status,date:String(selected.data.date),time:String(selected.data.time)}}
            disabled={disabled||!!error} reload={reload}/>}
          {selected.data.handoff && <p style={{ whiteSpace: 'pre-wrap' }}><strong>Handoff:</strong> {String(selected.data.handoff)}</p>}
          {canWrite && selected.status === 'planned' && <>
            <button type="button" style={buttonStyles.secondary} aria-expanded={editingService === selected.id} onClick={() => setEditingService(editingService === selected.id ? '' : selected.id)}>
              {editingService === selected.id ? 'Close service editor' : 'Edit schedule and handoff'}
            </button>
            {editingService === selected.id && <form style={{ ...form, marginBlock: space.md }} onSubmit={event => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              void handle(() => update(selected, { title: String(fields.get('title')), data: { date: String(fields.get('date')), time: String(fields.get('time')), durationMinutes: String(fields.get('durationMinutes')), location: String(fields.get('location')), handoff: String(fields.get('handoff')) } }), () => setEditingService(''));
            }}>
              <label>Service name <input name="title" required minLength={2} maxLength={160} defaultValue={selected.title} /></label>
              <div style={line}>
                <label>Local date <input name="date" type="date" required defaultValue={String(selected.data.date)} /></label>
                <label>Local start <input name="time" type="time" required defaultValue={String(selected.data.time)} /></label>
              </div>
              <label>Staffing duration in minutes (optional) <input name="durationMinutes" type="number" min={1} max={720} defaultValue={String(selected.data.durationMinutes??'')} /></label>
              <label>Location <input name="location" required maxLength={120} defaultValue={String(selected.data.location)} /></label>
              <label>Team handoff <textarea name="handoff" maxLength={600} defaultValue={String(selected.data.handoff)} /></label>
              <button type="submit" style={buttonStyles.primary} disabled={disabled}>Update service plan</button>
            </form>}
          </>}
          {activeRun && <section aria-label="Day-of run of show" style={{ ...pane, marginBlock: space.md, overflowWrap: 'anywhere' }}>
            <h4>Day-of run of show</h4>
            {cueNotice?.tenantId===tenantId&&cueNotice.serviceId===selected.id&&!refreshRequired&&!error&&<p role="status">{cueNotice.text}</p>}
            <p style={muted}>Cue times are planned local times. Recording completion advances this view.</p>
            <div role="status" aria-live="polite" style={line}>
              {refreshRequired || error ? <p>Refresh the service plan before acting on these cues.</p> : currentCue ? <div>
                <strong>Now: {currentCue.title}</strong>
                <p>{String(currentCue.data.time)} local · Lead: {String(currentCue.data.owner)}</p>
                <p>{String(currentCue.data.instruction)}</p>{currentCue.data.durationMinutes&&<p>{String(currentCue.data.durationMinutes)} planned minutes</p>}
              </div> : <p>{selected.status !== 'planned' ? 'This service plan is closed. Review its cue history below.' : cues.length ? activeRun?.skipped ? 'No unfinished cues. Skipped cues were not completed.' : 'All scheduled cues are complete.' : 'No cues added to this service yet.'}</p>}
            </div>
            {!refreshRequired && !error && nextCue && <p><strong>Up next:</strong> {String(nextCue.data.time)} · {nextCue.title} · Lead: {String(nextCue.data.owner)}</p>}
            {canWrite && currentCue && <button type="button" style={buttonStyles.primary} disabled={disabled || !!error}
              onClick={()=>changeCue(selected,currentCue,'done')}>Complete current cue</button>}
          </section>}
          <details className={bench.history}>
            <summary>Service-day cue sheet ({activeRun?.completed ?? 0}/{cues.length} done{activeRun?.skipped?'; '+activeRun.skipped+' skipped':''})</summary>
            <p>Run the service in order. Assign each cue a lead and write what needs to happen.</p>
            {cues.length ? <ol>{cues.map(c => <li key={c.id}><strong>{String(c.data.time)} · {c.title}</strong> · {c.status === 'done' ? 'Done' : c.status==='skipped'?'Skipped (not completed)':'Waiting'}
              <small>Lead: {String(c.data.owner)} · {String(c.data.instruction)}</small>
              {canWrite && selected.status === 'planned' && c.status!=='skipped' && <button type="button" style={buttonStyles.secondary} disabled={disabled||!!error} onClick={()=>changeCue(selected,c,c.status==='done'?'waiting':'done')}>{c.status === 'done' ? 'Reopen cue' : 'Complete cue'}</button>}
            </li>)}</ol> : <p>No cues scheduled.</p>}
            {canManage&&canWrite&&<ChurchCueBatch key={tenantId+':'+selected.id+':'+selected.version} service={selected} records={records} disabled={disabled||!!error||refreshRequired} onSaved={()=>void reload()}/>}
            {canManage&&canWrite&&<ChurchCueRetime key={tenantId+':retime:'+selected.id+':'+selected.version} service={selected} records={records} disabled={disabled||!!error||refreshRequired} onSaved={()=>void reload()}/>}
            {canWrite && selected.status === 'planned' && <form style={form} onSubmit={e=>createCue(e,selected)}>
              <label>Cue <input name="title" required minLength={2} maxLength={160} placeholder="Welcome team opens west doors" /></label>
              <label>Local time <input name="time" type="time" required /></label>
              <label>Responsible lead <input name="owner" required maxLength={120} /></label>
              <label>Instructions <textarea name="instruction" required maxLength={450} /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled||!!error}>Add cue to run sheet</button>
            </form>}
          </details></div>
          <div id={serviceDayTarget(selected.id,'coverage')} tabIndex={-1} style={{scrollMarginTop:16}}>
          {canWrite&&canManage&&selected.status==='planned'&&typeof selected.data.recurringCampusId==='string'&&
            <ChurchCoverageReview key={tenantId+':'+selected.id+':'+selected.version} tenantId={tenantId} service={selected}
              disabled={disabled||!!error} openShortlist={(roleId,roleVersion)=>{
                if(disabled||!!error||getActiveTenantId()!==tenantId||!slots.some(slot=>slot.tenantId===tenantId&&slot.id===roleId&&
                  slot.version===roleVersion&&slot.status==='open'&&!slot.data.volunteerId))return false;
                setReplacementJump({tenantId,roleId,roleVersion,serviceVersion:selected.version,requestId:crypto.randomUUID(),reviewedVacancy:true});
                return true;
              }}/>}
          {slots.length === 0 && <p>Add the roles this service needs to start tracking coverage.</p>}
          {canWrite&&canManage&&selected.status==='planned'&&selected.data.recurringSeriesId&&<ChurchRoleTemplate key={tenantId+':'+selected.id} tenantId={tenantId} target={selected} records={records} disabled={disabled||!!error} reload={reload}/>}
          {selected.status==='planned' && slots.length>0 && <p style={muted}>Availability checks use recorded date blocks and staffing windows. Known campuses use their time zones; services without a campus clock use recorded local times. An unset duration covers only the start.</p>}
          {conflictedSlots.length>0 && <p role="status">{conflictedSlots.length} existing {conflictedSlots.length===1?'assignment needs':'assignments need'} roster, availability or qualification review.</p>}
          {slots.length>0&&<div role="group" aria-label="Coverage role worklist" style={line}>
            {([['all','All roles ('+slots.length+')'],['attention','Needs attention ('+roleAttention+')'],['confirmed','Recorded confirmations ('+confirmed+')']] as const).map(([mode,label])=>
              <button key={mode} type="button" aria-pressed={roleMode===mode} style={{...buttonStyles.secondary,minHeight:44}}
                disabled={disabled||!!error} onClick={()=>setRoleWorklist({tenantId,serviceId:selected.id,mode})}>{label}</button>)}
          </div>}
          {roleMode==='attention'&&!roleAttention&&<p>No loaded roles need attention in this view.</p>}
          {canWrite&&canManage&&selected.status==='planned'&&typeof selected.data.recurringCampusId==='string'&&nextOpenRole&&
            <div style={{...line,marginBlock:space.sm}}><button type="button" style={buttonStyles.primary} disabled={disabled||!!error}
              onClick={()=>startRoleReview(nextOpenRole)}>Staff next open role: {nextOpenRole.title}</button>
              <small>Opens the existing exact candidate check for the next unfilled role. No assignment is made automatically.</small></div>}
          {canWrite&&canManage&&selected.status==='planned'&&<ChurchServiceRoleBriefs key={tenantId+':'+selected.id+':'+selected.version+':role-briefs'} tenantId={tenantId} service={selected} slots={slots} disabled={disabled||!!error}/>}
          {canWrite&&canManage&&selected.status==='planned'&&<ChurchServicePrepWorkday key={tenantId+':'+selected.id+':'+selected.version+':prep-workday'} tenantId={tenantId} service={selected} disabled={disabled||!!error}/>}
          {slots.map(slot => {
            const conflict=conflictFor(slot.data.volunteerId);
            const roleReasons=assessment?.reasons.get(slot.id)??[];
            const showRole=replacementJump?.roleId===slot.id||coverageWorklistMatches(slot.status,roleReasons.length>0,roleMode);
            const requests=records.filter(row=>row.kind==='coverage_substitution'&&row.data.coverageId===slot.id);
            const noShowScope=JSON.stringify([tenantId,selected.id,selected.version,slot.id,slot.version]);
            // Only show an observed-arrival guard from this exact loaded role,
            // service and roster revision. The server decides even if a desk is stale.
            const arrivalLocked=slot.status==='confirmed'&&records.some(row=>row.tenantId===tenantId&&row.kind==='volunteer_attendance'&&
              row.status==='checked_in'&&row.data.coverageId===slot.id&&String(row.data.coverageVersion)===String(slot.version)&&
              row.data.serviceId===selected.id&&String(row.data.serviceVersion)===String(selected.version)&&
              row.data.serviceDate===selected.data.date&&row.data.volunteerId===slot.data.volunteerId);

            return <article key={slot.id} hidden={!showRole} style={{ borderTop: '1px solid currentColor', paddingBlock: space.sm,...(!showRole?{display:'none'}:{}) }}>
            <h4>{slot.title}</h4>
            <p>{slot.status === 'confirmed' ? 'Confirmed' : slot.status === 'assigned' ? 'Awaiting confirmation' : 'Unfilled'}{slot.data.assignment ? ' · ' + String(slot.data.assignment) : ''}</p>
            {arrivalLocked&&selected.status==='planned'&&<p role="status">Verified arrival is already recorded for this role. Use the private unavailable-to-serve review if the adult can no longer serve.</p>}
            {slot.data.qualificationCode&&<p>Requires {String(slot.data.qualificationCode)} through the entire service window.</p>}
            {canWrite&&canManage&&selected.status==='planned'&&slot.status==='open'&&<details>
              <summary>Change qualification while this role is open</summary>
              <form onSubmit={event=>{
                event.preventDefault();const fields=new FormData(event.currentTarget);
                void handle(()=>update(slot,{data:{qualificationCode:String(fields.get('requiredCode')??'').trim().toUpperCase()}}),reload);
              }}>
                <label>Qualification code, or blank to clear <input name="requiredCode" defaultValue={String(slot.data.qualificationCode??'')} maxLength={32}/></label>
                <button type="submit" style={buttonStyles.secondary} disabled={disabled||!!error}>Save open role requirement</button>
              </form>
            </details>}
            {roleReasons.filter(reason=>reason!== (conflict?conflictLabel[conflict]:null)).map(reason=><p key={reason} role="status">{reason} Prior receipts are unchanged.</p>)}
            {canWrite&&canManage&&selected.status==='planned'&&slot.status==='confirmed'&&
              <ChurchRoleBrief key={slot.id+':'+slot.version+':'+selected.version} service={selected} slot={slot} tenantId={tenantId} disabled={disabled||!!error}/>}
            {canWrite&&canManage&&selected.status==='planned'&&slot.status==='open'&&typeof selected.data.recurringCampusId==='string'&&
              <ChurchCoverageShortlist key={slot.id+':'+slot.version+':'+selected.version} service={selected} slot={slot}
                tenantId={tenantId} roster={activeVolunteers} disabled={disabled||!!error}
                focusRequest={replacementJump?.tenantId===tenantId&&replacementJump.roleId===slot.id&&
                  replacementJump.roleVersion===slot.version&&replacementJump.serviceVersion===selected.version&&
                  (replacementJump.reviewedVacancy?slot.tenantId===tenantId&&!slot.data.volunteerId:
                    selectedDeclines.some(role=>role.id===slot.id))?replacementJump.requestId:undefined}
                prefillCandidate={replacementJump?.tenantId===tenantId&&replacementJump.roleId===slot.id&&
                  replacementJump.roleVersion===slot.version&&replacementJump.serviceVersion===selected.version?replacementJump.candidate:undefined}
                onAssigned={receiptId=>{setShortlistReceipt({slot:slot.id,receiptId});setReplacementJump(null);reload();}}/>}
            {canWrite&&canManage&&shortlistReceipt?.slot===slot.id&&<p role="status">Assignment saved, awaiting volunteer confirmation. Receipt {shortlistReceipt.receiptId}.</p>}
            {canWrite&&canManage&&selected.status==='planned'&&typeof selected.data.recurringCampusId==='string'&&
              (slot.status==='confirmed'||slot.status==='assigned')&&!!slot.data.volunteerId&&
              <ManagerSubstitutionOffer key={slot.id+':'+slot.version} tenantId={tenantId} slot={slot} service={selected}
                roster={activeVolunteers} disabled={disabled||!!error} arrivalLocked={arrivalLocked} reload={reload}/>}
            {canWrite&&canManage&&<ChurchNoShowReview service={selected} coverage={slot} records={records} disabled={disabled||!!error}
              open={openNoShowScopes.has(noShowScope)} onOpenChange={open=>setOpenNoShowScopes(previous=>{
                if(previous.has(noShowScope)===open)return previous;
                const next=new Set(previous);if(open)next.add(noShowScope);else next.delete(noShowScope);return next;
              })} create={create} update={update} run={handle} reload={reload}/>}
            {slot.data.handoff && <p style={muted}>{String(slot.data.handoff)}</p>}
            {conflict && <p><strong>{conflictLabel[conflict]}.</strong> Review this assignment before the service.</p>}
            {canWrite && selected.status === 'planned' && !arrivalLocked && <div style={line}>
              {slot.status === 'open' ? <>
                <label>Assign {slot.title} <select aria-label={`Assign ${slot.title}`} value={assignments[slot.id] ?? ''} onChange={e => setAssignments(previous => ({ ...previous, [slot.id]: e.target.value }))}>
                  <option value="">Choose active volunteer</option>
                  {activeVolunteers.map(person=>renderVolunteer(person,slot.data.qualificationCode))}
                </select></label>
                <button type="button" style={buttonStyles.secondary} disabled={disabled || !!error || !chosenVolunteer(assignments[slot.id],slot.data.qualificationCode)} onClick={() => {
                  const person = chosenVolunteer(assignments[slot.id],slot.data.qualificationCode);
                  if (person) void handle(() => update(slot, { status: 'assigned', data: { ...slot.data, assignment: person.title, volunteerId: person.id } }), reload);
                }}>Assign role</button>
                {canManage&&typeof selected.data.recurringCampusId==='string'&&<button type="button" style={buttonStyles.primary}
                  disabled={disabled||!!error||!chosenVolunteer(assignments[slot.id],slot.data.qualificationCode)} onClick={()=>{
                    const person=chosenVolunteer(assignments[slot.id],slot.data.qualificationCode);
                    if(person)startRoleReview(slot,person);
                  }}>Review selected adult before assigning</button>}
              </> : <>
                {slot.status === 'assigned' && <button type="button" style={buttonStyles.primary} disabled={disabled || !!error || !!conflict || !!rosterReview(slot,records,tenantId) || needsProof(String(slot.data.volunteerId),slot.data.qualificationCode)} onClick={() => void handle(() => update(slot, { status: 'confirmed' }), reload)}>Record confirmation</button>}
                <form style={form} onSubmit={e => {
                  e.preventDefault();
                  const id = String(new FormData(e.currentTarget).get('replacement') || '');
                  const person = chosenVolunteer(id,slot.data.qualificationCode);
                  if (!person || (slot.data.volunteerId ? slot.data.volunteerId===person.id : slot.data.assignment===person.title)) return;
                  const submitter=(e.nativeEvent as SubmitEvent).submitter;
                  if (submitter instanceof HTMLButtonElement && submitter.value==='direct') {
                    void handle(() => update(slot, { status:'assigned', data:{ ...slot.data, assignment:person.title, volunteerId:person.id } }), reload);
                  } else {
                    const form=e.currentTarget;
                    void handle(() => create({kind:'coverage_substitution',status:'pending',title:'Substitution request',
                      data:{coverageId:slot.id,replacementVolunteerId:person.id,coverageVersion:String(slot.version)}}),()=>form.reset());
                  }
                }}>
                  <label>Substitute for {String(slot.data.assignment)} <select name="replacement" required defaultValue="">
                    <option value="">Choose replacement</option>{activeVolunteers.filter(v => slot.data.volunteerId ? v.id !== slot.data.volunteerId : v.title !== slot.data.assignment).map(person=>renderVolunteer(person,slot.data.qualificationCode))}
                  </select></label>
                  <button type="submit" style={buttonStyles.primary} disabled={disabled || !!error}>Request manager review</button>
                  <button type="submit" name="substitution-mode" value="direct" style={buttonStyles.secondary} disabled={disabled || !!error}>Save substitute for confirmation</button>
                  <p style={muted}>Request review to keep the current assignment unchanged until a manager approves. The direct save is still available to coordinators.</p>
                </form>
                <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void handle(() => update(slot, { status: 'open', data: { ...slot.data, assignment: '', volunteerId: '' } }), reload)}>Remove assignment</button>
              </>}
            </div>}
            {requests.length>0 && <details className={bench.history} open={requests.some(row=>row.status==='pending')}>
              <summary>Substitution review ({requests.filter(row=>row.status==='pending').length} pending)</summary>
              <p>Approval replaces the assignment but does not confirm that the substitute has accepted. No notification is sent.</p>
              <ul>{requests.map(row=>{
                const candidate=volunteers.find(person=>person.id===row.data.replacementVolunteerId);
                const stale=String(slot.version)!==row.data.coverageVersion || selected.status!=='planned' ||
                  !['assigned','confirmed'].includes(slot.status);
                return <li key={row.id} style={{marginBlock:space.sm}}>
                  <strong>{candidate?.title??'Former roster volunteer'}</strong> · {row.status==='approved'?'Approved':row.status==='rejected'?'Rejected':
                    stale?'No longer current':'Awaiting manager review'}
                  {row.status==='pending' && canWrite && canManage && <div style={line}>
                    <button type="button" style={buttonStyles.primary} disabled={disabled||!!error||stale||arrivalLocked||candidate?.status!=='active'||!!conflictFor(candidate?.id)}
                      onClick={()=>void handle(()=>update(row,{status:'approved'}),reload)}>Approve substitute</button>
                    <button type="button" style={buttonStyles.secondary} disabled={disabled||!!error}
                      onClick={()=>void handle(()=>update(row,{status:'rejected'}))}>Reject request</button>
                  </div>}
                </li>;
              })}</ul>
            </details>}
            <details className={bench.history}><summary>Assignment history</summary>
              {records.some(r => r.kind === 'coverage_receipt' && r.data.coverageId === slot.id) ? <ol>{records.filter(r => r.kind === 'coverage_receipt' && r.data.coverageId === slot.id).sort((a,b) => Number(b.data.version) - Number(a.data.version)).map(r => <li key={r.id}>
                <strong>v{String(r.data.version)} · {String(r.data.toStatus)}</strong> {receiptPerson(r,'previous')} → {receiptPerson(r,'replacement')}<small>{new Date(r.updatedAt).toLocaleString()}</small>
              </li>)}</ol> : <p>No versioned assignment changes recorded yet.</p>}
            </details>
          </article>;})}
          {canWrite && selected.status === 'planned' && <>
            <form style={form} onSubmit={e => submit(e, 'coverage', 'open', f => ({ serviceId: selected.id, assignment: '', handoff: String(f.get('handoff')), ...(f.get('qualificationCode')?{qualificationCode:String(f.get('qualificationCode')).trim().toUpperCase()}:{}) }))}>
              <h4>Add a coverage slot</h4>
              <label>Role <input name="title" required minLength={2} maxLength={160} placeholder="Greeter, sound tech…" /></label>
              <label>Role handoff <input name="handoff" maxLength={400} /></label>
              {canManage&&<label>Required adult qualification code (optional) <input name="qualificationCode" maxLength={32} placeholder="AUDIO-DESK"/></label>}
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Add role slot</button>
            </form>
          </>}</div>
        </section>}
      </div>
    </>}
  </section>;
}
