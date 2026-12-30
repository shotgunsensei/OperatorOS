'use client';
import {PetHouseholdHoldRelease} from './PetHouseholdHoldRelease';

import {PetHouseholdServiceHold} from './PetHouseholdServiceHold';

import {PetMyMileageDay} from './PetMyMileageDay';

import {PetUnlinkedVisitAssignment} from './PetUnlinkedVisitAssignment';

import {PetWorkerQualificationRenewal} from './PetWorkerQualificationRenewal';
import {PetServiceEligibilityHold} from './PetServiceEligibilityHold';

import {PetOwnerReportRelease,PetReportFollowupQueue} from './PetOwnerReports';
import {PetContactManager,PetVisitContactReveal} from './PetVisitContacts';
import {PetWorkerCoverage} from './PetWorkerCoverage';
import {PetCareCorrection} from './PetCareCorrection';
import {PetStaffSummaryRevision} from './PetSummaryRevision';
import {PetRescheduleRoomCheck} from './PetRescheduleRoomCheck';
import {PetActiveCareSupport} from './PetActiveCareSupport';
import {PetReturnFollowthrough} from './PetReturnFollowthrough';
import {PetVisitReturnChecklist,PetRecordedReturn,supportsPetReturn,petReturnSubmission,petReturnConcern} from './PetVisitReturnChecklist';
import {PetActiveCareTimeline} from './PetActiveCareTimeline';
import {PetArrivalException} from './PetArrivalException';
import {PetBookedHandoff} from './PetBookedHandoff';
import {PetDailyHandoff} from './PetDailyHandoff';
import {PetTrainingFollowup} from './PetTrainingFollowup';
import {PetTrainingOutcome} from './PetTrainingOutcome';
import {PetPracticeProposal} from './PetPracticeProposal';
import {PetCareFollowupVisit} from './PetCareFollowupVisit';
import {PetCompletedCareHandoff,completedCareHandoffEvidence} from './PetCompletedCareHandoff';
import {PetCareQueue} from './PetCareQueue';
import {PetProactiveRenewal} from './PetProactiveRenewal';
import {PetReadinessVisitRelease} from './PetReadinessVisitRelease';
import {PetMultipetBooking} from './PetMultipetBooking';
import {PetWorkerReassignment} from './PetWorkerReassignment';
import {PetRoomRelocation} from './PetRoomRelocation';
import {PetTerminalRebook} from './PetTerminalRebook';
import {PetSlotSwap} from './PetSlotSwap';
import {PetIrregularVisits} from './PetIrregularVisits';
import {PetHouseholdCancellation} from './PetHouseholdCancellation';
import {PetWorkerHours} from './PetWorkerHours';
import {PetFindVisitSlot} from './PetFindVisitSlot';
import {PetDelegatedDesk} from './PetDelegatedDesk';
import {PetRenewalPolicy} from './PetRenewalPolicy';
import {PetOpeningUnitImport} from './PetOpeningUnitImport';
import {PetOwnerReadinessAdmin} from './PetOwnerReadiness';
import {PetWorkerCohortExport} from './PetWorkerCohortExport';
import {PetPrivateMediaStaff} from './PetPrivateMedia';
import {PetDayMove} from './PetDayMove';
import {PetImportCorrection} from './PetImportCorrection';
import {getActiveTenantId,industryOperationsApi} from '@/lib/auth';
import {useAuth} from '@/components/AuthProvider';
import {verifiesPetOwnerReport} from './pet-owner-report-proof';
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { CalendarDays, PawPrint, UsersRound, ClipboardList, Clock3, MapPin, UserRound, RefreshCw, Plus, Settings2 } from 'lucide-react';
import { lookupPetWorker } from './pet-worker-lookup';
import { buildPetAgendaStaff } from './pet-agenda-staff';
import {bookingDayOffset,quickServiceTitle,plannedVisitEnd,bookingPetChoices,defaultBookingPet,searchBookingPets,exactBookingPet} from './pet-booking-quick-picks';
import {visitAgendaStatusMatches,type VisitAgendaMode} from './pet-care-flag-worklist';
import {confirmsPetCompletion} from './pet-completion-exact';
import {exactBookedVisit,confirmsPetVisitTransition} from './pet-visit-transition-exact';
import { buttonStyles, cardStyle, semantic } from '@/lib/design-tokens';
import {PetEligibilityDesk,petRequestEligibilityTarget,type PetEligibilityTarget} from './PetEligibilityDesk';
import {PetStaffNewVisit} from './PetStaffNewVisit';
import {PetStaffRequestIntake,type PetStaffRequestIntakeHandle} from './PetStaffRequestIntake';
import {PetOwnerTimingDesk} from './PetOwnerTiming';
import {PetNewVisitDesk,saveReviewedNewVisit,type NewVisitDraft} from './PetNewVisitRequest';
import {PetWorkerDispatch} from './PetWorkerDispatch';
import { PetDispatchFromVisit, PetVisitDispatch, exactDispatchReassignedVisit, type PetDispatchHandle } from './PetVisitDispatch';
import { PetTrainingGoals } from './PetTrainingGoals';
import { PetPrivateVisitSeries } from './PetPrivateVisitSeries';
import { PetClassSeries } from './PetClassSeries';
import { PetHouseholdIntake,type PetIntakeHandle } from './PetHouseholdIntake';
import { usePetCareDraft } from './usePetCareDraft';
import { PetCareChecklist,careChecklistSubmission,careChecklistText,type CareObservations } from './PetCareChecklist';
import { PetMigrationPreview } from './PetMigrationPreview';
import PetNativeImport from './PetNativeImport';
import PetCreditReviewDesk from './PetCreditReviewDesk';
import { PetReminderReview,type PetReminderReviewHandle } from './PetReminderReview';
import { PetRoomUsageReport } from './PetRoomUsageReport';
import { PetVisitTimeReview } from './PetVisitTimeReview';
import {PetVisitTimeDispute} from './PetVisitTimeDispute';
import {PetVisitMileage} from './PetWorkerPeriod';
import { PetVisitInvoiceDesk } from './PetVisitInvoiceDesk';
import { PetWorkerTimeOff } from './PetWorkerTimeOff';
import {PetWorkdayOverview,petWorkdayVisits,canRecordWorkdayArrival,type WorkdayAction} from './PetWorkdayOverview';
import {PetWorkerAbsence} from './PetWorkerAbsence';
import {PetQuickReschedule} from './PetQuickReschedule';
import { PetHomeworkHandoff } from './PetHomeworkHandoff';
import { PetHomeworkLibrary,currentPetHomework } from './PetHomeworkLibrary';
import { PetClassGraduationDesk } from './PetClassGraduationDesk';
import { PetClassMakeupDesk } from './PetClassMakeupDesk';
import { PetGroupClasses,type PetGroupClassesHandle } from './PetGroupClasses';
import { PetPackageWallet, VisitPackagePicker, eligibleVisitPackages, creditState,petVisitServices } from './PetPackageWallet';
import {PetRenewalBatch} from './PetRenewalBatch';
import { useIndustryRecords } from './useIndustryRecords';

type Row = ReturnType<typeof useIndustryRecords>['records'][number];
const slug = 'pet-service-manager';
const noLinkedStaffFilter = 'no-linked-account';
const css = {
  shell: { display: 'grid', gap: 16,minWidth:0 },
  panel: { ...cardStyle, padding: 'clamp(12px, 3vw, 20px)', display: 'grid', gap: 12, alignContent: 'start',minWidth:0 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 330px), 1fr))', gap: 16, alignItems: 'start' },
  fields: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 145px), 1fr))', gap: 9 },
  row: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  label: { display: 'grid', gap: 4, fontSize: 13, fontWeight: 650 },
  input: { width: '100%', minHeight: 44, boxSizing: 'border-box', padding: '7px 9px', color: semantic.text, background: semantic.bg, border: '1px solid ' + semantic.border, borderRadius: 7 },
  quiet: { color: semantic.textMuted, margin: 0, overflowWrap: 'anywhere' },
  day: { display: 'grid', gap: 8, paddingTop: 8 },
  appointment: { ...cardStyle, display: 'grid', gap: 8, padding: 12, borderInlineStart: '3px solid #67b89e' },
  metadata:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,140px),1fr))',gap:8,minWidth:0},
  info:{display:'grid',gap:4,padding:8,borderRadius:8,border:'1px solid '+semantic.border,background:semantic.bgPanel,minWidth:0,overflowWrap:'anywhere'},
  badge: { fontSize: 12, border: '1px solid ' + semantic.border, borderRadius: 16, padding: '4px 8px' },
} satisfies Record<string, CSSProperties>;

const outcomes: ReadonlyArray<readonly [string,string]> = [['as_planned','Completed as planned'],['adapted','Completed with adjustments'],['ended_early','Ended early']];
const outcomeLabel = (value: string) => outcomes.find(([key]) => key === value)?.[1];
const visitState: Record<string, string> = { booked: 'Booked', arrived: 'Checked in', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show' };
const visitTone=(status:string)=>status==='arrived'?semantic.accentWarning:status==='completed'?semantic.accentSuccess:['cancelled','no_show'].includes(status)?semantic.textMuted:semantic.accent;
const deskButton={...buttonStyles.secondary,minHeight:44,display:'inline-flex',alignItems:'center',gap:7,whiteSpace:'normal' as const};
function focusServiceSection(id:string,tenantId:string,openDetails=false){
 if(getActiveTenantId()!==tenantId)return;
 const target=document.getElementById(id);if(!target)return;
 if(openDetails){const detail=target.querySelector('details');if(detail){detail.open=true;detail.querySelector('summary')?.focus();return;}}
 target.focus({preventScroll:true});target.scrollIntoView({block:'start',behavior:'auto'});
}
function VisitInfo({icon:Icon,label,children}:{icon:typeof PawPrint;label:string;children:ReactNode}){
 return <div style={css.info}><span style={{...css.quiet,fontSize:11,display:'flex',alignItems:'center',gap:5}}><Icon size={14} aria-hidden="true"/>{label}</span><div style={{fontSize:13,fontWeight:650}}>{children}</div></div>;
}

const s = (row: Row, key: string) => String(row.data[key] ?? '');
const get = (data: FormData, key: string) => String(data.get(key) ?? '').trim();
function fields(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label style={css.label}>{label}{children}</label>;
}
function localDate() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

// Agenda dates are calendar labels, not instants. Advance in UTC to avoid DST drift.
function sevenAgendaDates(day: string) {
  const date = new Date(day + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== day) return [];
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const iso = date.toISOString();
    if (iso[0] === '+') break;
    dates.push(iso.slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return dates;
}

function downloadText(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadHomework(petName: string, visitDate: string, instructions: string) {
  downloadText('pet-practice-' + visitDate + '.txt', ['At-home practice for ', petName, '\nVisit date: ', visitDate, '\n\n', instructions, '\n'].join(''));
}

function VisitReportFields({goals,materials,assigned,recovered,visit,ready}:{goals:Row[];materials:Row[];assigned:boolean;visit:Row;ready:boolean;recovered?:{values:CareObservations|null;receipt:number}|null}) {
  const [enabled, setEnabled] = useState(false);
  const [goalId,setGoalId]=useState('');
  const [attempts,setAttempts]=useState(''),[successes,setSuccesses]=useState('');
  type TrialSource={id:string;goalId:string;goalVersion:number;label:string;attempts:number;successes:number};
  const {user,captureIdentity}=useAuth(),[source,setSource]=useState<TrialSource|null>(null),[imported,setImported]=useState<TrialSource|null>(null),[trialMessage,setTrialMessage]=useState(''),[trialBusy,setTrialBusy]=useState(false);
  const trialCtl=useRef<AbortController|null>(null),importedRef=useRef<TrialSource|null>(null),scope=JSON.stringify([visit.tenantId,visit.id,visit.version,user?.id,ready]),latest=useRef(scope);latest.current=scope;importedRef.current=imported;
  useEffect(()=>{const clear=()=>{trialCtl.current?.abort();trialCtl.current=null;setSource(null);setImported(null);setTrialBusy(false);setTrialMessage('');if(importedRef.current){setGoalId('');setAttempts('');setSuccesses('');importedRef.current=null;}};clear();const hidden=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('storage',clear);window.addEventListener('offline',clear);document.addEventListener('visibilitychange',hidden);return()=>{trialCtl.current?.abort();window.removeEventListener('storage',clear);window.removeEventListener('offline',clear);document.removeEventListener('visibilitychange',hidden);};},[scope]);
  const exactGoal=(source:TrialSource)=>goals.some(g=>g.tenantId===visit.tenantId&&g.id===source.goalId&&g.version===source.goalVersion&&g.status==='working'&&g.data.goalLabel===source.label&&g.data.petId===visit.data.petId);
  const canReview=assigned&&visit.data.serviceType==='training'&&visit.status==='arrived'&&visit.data.actualArrivalWorkerId===user?.id;
  async function reviewTrials(){
    if(!canReview||!ready||!user||trialCtl.current||getActiveTenantId()!==visit.tenantId||!navigator.onLine||document.visibilityState!=='visible')return;
    const c=new AbortController(),identity=captureIdentity(user),live=()=>!c.signal.aborted&&identity()&&latest.current===scope&&getActiveTenantId()===visit.tenantId&&document.visibilityState==='visible';trialCtl.current=c;setTrialBusy(true);setSource(null);setTrialMessage('');
    try{const r=await fetch('/api/modules/pet-service-manager/industry-operations/active-care-timeline?'+new URLSearchParams({visitId:visit.id,visitVersion:String(visit.version)}),{credentials:'same-origin',cache:'no-store',redirect:'error',signal:c.signal,headers:{'X-Tenant-Id':visit.tenantId}});
      if(!r.ok||!r.headers.get('cache-control')?.includes('no-store')||!live())throw Error();
      const v=await r.json();const t=v.training,g=t?.goal,last=v.events?.at(-1),uuid=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
      if(v.tenantId!==visit.tenantId||v.visitId!==visit.id||v.visitVersion!==visit.version||v.visitStatus!=='arrived'||v.activityState!=='finished'||!g||!uuid(g.goalId)||!Number.isInteger(g.goalVersion)||!uuid(last?.id)||!Array.isArray(v.events)||v.events.length>32||!Number.isInteger(t.attempts)||t.attempts<1||t.attempts>32||!Number.isInteger(t.successes)||t.successes<0||t.successes>t.attempts)throw Error();
      const trialEvents=v.events.filter((e:{milestone:string})=>['training_trial_met','training_trial_not_met'].includes(e.milestone));
      if(trialEvents.length!==t.attempts||trialEvents.filter((e:{milestone:string})=>e.milestone==='training_trial_met').length!==t.successes||trialEvents.some((e:{goal?:{goalId:string;goalVersion:number;label:string}})=>e.goal?.goalId!==g.goalId||e.goal?.goalVersion!==g.goalVersion||e.goal?.label!==g.label))throw Error();
      const next:TrialSource={id:last.id,goalId:g.goalId,goalVersion:g.goalVersion,label:g.label,attempts:t.attempts,successes:t.successes};if(!exactGoal(next))throw Error();if(live())setSource(next);
    }catch{if(live())setTrialMessage('No exact finished current-goal trial counter could be verified. Continue recording observations or enter a separately reviewed measurement manually.');}finally{if(trialCtl.current===c){trialCtl.current=null;setTrialBusy(false);}}
  }
  const clearImport=()=>{if(importedRef.current)setTrialMessage('Source removed. These are now manually reviewed unsaved counts.');importedRef.current=null;setImported(null);setSource(null);};
  const a=Number(attempts),b=Number(successes),validTally=(attempts===''&&successes===''||attempts!==''&&successes!=='')&&Number.isInteger(a)&&Number.isInteger(b)&&a>=0&&a<=100&&b>=0&&b<=a;
  function recordAttempt(success:boolean){
    if(!validTally||a>=100)return;
    clearImport();setAttempts(String(a+1));setSuccesses(String(b+(success?1:0)));
  }
  return <fieldset style={{ ...css.day, border: 0, padding: 0, margin: 0 }}>
    <legend>Visit report</legend>
    {canReview&&<section aria-label="Import exact recorded training trials" style={css.day}>
      <p style={css.quiet}>Review the finished in-service counter. Transfer the exact recorded trials into this draft only after checking them. Final measurement and sharing remain separate choices.</p>
      <button type="button" disabled={!ready||trialBusy} style={buttonStyles.secondary} onClick={()=>void reviewTrials()}>Review finished training trial counter</button>
      {source&&exactGoal(source)&&<><p>{source.label}: {source.successes} of {source.attempts} actual observed trials met the criterion.</p><button type="button" disabled={!ready||trialBusy||getActiveTenantId()!==visit.tenantId} style={buttonStyles.primary} onClick={()=>{if(!exactGoal(source)||!navigator.onLine||!user||!captureIdentity(user)()||getActiveTenantId()!==visit.tenantId||document.visibilityState!=='visible')return;setGoalId(source.goalId);setAttempts(String(source.attempts));setSuccesses(String(source.successes));importedRef.current=source;setImported(source);setSource(null);setTrialMessage('Exact counter copied to this unsaved report. Review it before completing the visit.');}}>Confirm and use these observed trials</button></>}
      {imported&&<><input type="hidden" name="trainingTrialSourceId" value={imported.id}/><input type="hidden" name="trainingTrialGoalVersion" value={imported.goalVersion}/><p>{exactGoal(imported)?'Exact counter source attached to the draft. Editing the counts manually removes this source.':'The imported goal changed; review the current goal before completing.'}</p></>}
      {trialMessage&&<p role="status">{trialMessage}</p>}
    </section>}

    {goals.length>0&&<Field label="Record progress on a training goal"><select name="trainingGoalId" value={goalId} style={css.input} onChange={event=>{clearImport();setGoalId(event.target.value);setAttempts('');setSuccesses('');}}>
      <option value="">No measurement this visit</option>{goals.map(goal=><option key={goal.id} value={goal.id}>{s(goal,'goalLabel')}</option>)}
    </select></Field>}
    {goalId&&<section aria-label="Actual training attempt tally" style={css.day}>
      <p style={css.quiet}>Tap once for each actual observed attempt. Nothing is saved until you complete this visit; counters can also be corrected manually.</p>
      <div role="group" aria-label="Record actual observed attempt" style={css.fields}>
        <button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!validTally||a>=100} onClick={()=>recordAttempt(true)}>+ Successful attempt</button>
        <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!validTally||a>=100} onClick={()=>recordAttempt(false)}>+ Unsuccessful attempt</button>
      </div>
      <div style={css.fields}>
        <Field label="Observed attempts"><input name="observedAttempts" type="number" min={1} max={100} step={1} required style={css.input} value={attempts} onChange={event=>{clearImport();setAttempts(event.target.value);}}/></Field>
        <Field label="Successful attempts"><input name="observedSuccesses" type="number" min={0} max={attempts!==''&&Number.isInteger(a)&&a>=0&&a<=100?a:100} step={1} required style={css.input} value={successes} onChange={event=>{clearImport();setSuccesses(event.target.value);}}/></Field>
      </div>
      {validTally&&attempts!==''&&successes!==''&&<p role="status" style={css.quiet}>{b} of {a} attempts successful (unsaved)</p>}
      {!validTally&&<p role="alert">Fill both counts and ensure successful attempts do not exceed observed attempts.</p>}
      <button type="button" style={buttonStyles.secondary} onClick={()=>{clearImport();setAttempts('');setSuccesses('');}}>Clear unsaved attempt tally</button>
    </section>}
    <label style={css.row}><input type="checkbox" name="includeReport" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> Add an owner-facing visit report</label>
    {assigned&&<PetCareChecklist key={recovered?.receipt??'new'} canShare={enabled} inputStyle={css.input} recovered={recovered?.values??undefined}/>}
    {enabled && <>
      <Field label="Visit outcome"><select name="careOutcome" required defaultValue="" style={css.input}><option value="" disabled>Choose an outcome</option>{outcomes.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      {goalId&&<label key={goalId} style={css.row}><input type="checkbox" name="shareProgress"/> Include this goal name and measurement on the owner report</label>}
      {materials.length>0&&<Field label="Include approved practice"><select name="homeworkEditionId" style={css.input}>
        <option value="">No approved practice on this report</option>{materials.map(item=><option key={item.id} value={item.id}>
          {item.data.label} · edition {item.data.revision}</option>)}</select></Field>}
      <Field label="Summary to share with owner"><textarea name="ownerSummary" required maxLength={1000} style={css.input} placeholder="What you worked on and how the pet responded" /></Field>
    </>}
  </fieldset>;
}

function PetEligibilityReview({ pet, store, ready, canWrite }: {
  pet: Row; store: ReturnType<typeof useIndustryRecords>; ready: boolean; canWrite: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [decision, setDecision] = useState('cleared');
  const reviews = store.records.filter(row => row.kind === 'eligibility_review' && row.data.petId === pet.id)
    .sort((a,b) => s(b,'effectiveFrom').localeCompare(s(a,'effectiveFrom')));
  if (!store.canManage) return null;
  async function save(event: FormEvent<HTMLFormElement>) {
    const f = fields(event);
    try {
      await store.create({kind:'eligibility_review',title:'Eligibility review',status:'recorded',data:{
        petId:pet.id,decision,effectiveFrom:get(f,'effectiveFrom'),validThrough:decision==='cleared'?get(f,'validThrough'):null,
        reviewNote:get(f,'reviewNote'),
      }});
      setAdding(false);
    } catch { /* Keep the review draft for correction. */ }
  }
  return <details>
    <summary>Private eligibility reviews</summary>
    <div style={css.day}>
      <p style={css.quiet}>The first review requires clearance for the booked date. A hold wins over a clearance on the same date and stays in effect until a later-dated review replaces it. Save only the decision and a short reference, not documents or medical details.</p>
      {canWrite && <div><button type="button" style={buttonStyles.secondary} disabled={!ready} aria-expanded={adding} onClick={()=>setAdding(!adding)}>Add eligibility review</button></div>}
      {canWrite && adding && <form style={css.day} aria-label="Record eligibility review" onSubmit={event=>void save(event)}>
        <div style={css.fields}>
          <Field label="Eligibility decision"><select name="decision" style={css.input} value={decision} onChange={event=>setDecision(event.target.value)}><option value="cleared">Clear for visits</option><option value="hold">Place on hold</option></select></Field>
          <Field label="Effective date"><input type="date" name="effectiveFrom" style={css.input} required /></Field>
          {decision==='cleared' && <Field label="Clear through (inclusive)"><input type="date" name="validThrough" style={css.input} required /></Field>}
        </div>
        <Field label="Private review note"><textarea name="reviewNote" maxLength={500} style={css.input} required /></Field>
        <div><button style={buttonStyles.primary} disabled={!ready}>Save eligibility review</button></div>
      </form>}
      {reviews.length===0 && <p style={css.quiet}>No reviews recorded yet.</p>}
      {reviews.map(review=><article key={review.id} style={css.appointment}>
        <strong>{s(review,'decision')==='cleared'?'Cleared':'On hold'} from {s(review,'effectiveFrom')}{review.data.validThrough?' through '+s(review,'validThrough'):''}</strong>
        <p style={css.quiet}>{s(review,'reviewNote')}</p>
      </article>)}
    </div>
  </details>;
}

function PetWorkerRoster({tenantId, store, ready, canWrite}: {
  tenantId:string; store:ReturnType<typeof useIndustryRecords>; ready:boolean; canWrite:boolean;
}) {
  const [saving,setSaving]=useState(false);
  const [notice,setNotice]=useState('');
  if(!store.canManage)return null;
  const qualifications=store.records.filter(row=>row.kind==='worker_qualification');
  async function add(event:FormEvent<HTMLFormElement>){
    const form=event.currentTarget, f=fields(event);
    setNotice('');setSaving(true);
    try {
      const worker=await lookupPetWorker(tenantId,get(f,'email'));
      if(!worker.name?.trim())throw new Error('Set the worker’s account name before qualifying them.');
      await store.create({kind:'worker_qualification',title:worker.name.trim(),status:'qualified',data:{
        workerId:worker.id,effectiveFrom:get(f,'effectiveFrom'),validThrough:get(f,'validThrough'),
      }});
      form.reset();
    } catch(error){setNotice(error instanceof Error?error.message:'Could not confirm worker qualification.');}
    finally{setSaving(false);}
  }
  return <details style={css.panel}>
    <summary>Qualified worker roster</summary>
    <p style={css.quiet}>Choose active workspace accounts by work email. Qualifications are dated, with no expansion of account access.</p>
    {canWrite && <form aria-label="Qualify worker" style={css.day} onSubmit={event=>void add(event)}>
      <div style={css.fields}>
        <Field label="Worker work email"><input type="email" name="email" required style={css.input}/></Field>
        <Field label="Qualifies from"><input type="date" name="effectiveFrom" required style={css.input}/></Field>
        <Field label="Qualifies through"><input type="date" name="validThrough" required style={css.input}/></Field>
      </div>
      <div><button disabled={!ready||saving} style={buttonStyles.primary}>Qualify worker</button></div>
    </form>}
    {notice&&<p role="alert">{notice}</p>}
    {!qualifications.length&&<p style={css.quiet}>No worker qualifications recorded.</p>}
    {qualifications.map(row=><article key={row.id} style={css.appointment}>
      <strong>{row.title} · {row.status==='qualified'?'Qualified':'Revoked'}</strong>
      <span>{s(row,'effectiveFrom')} through {s(row,'validThrough')}</span>
      {canWrite&&row.status==='qualified'&&<PetWorkerQualificationRenewal record={row} store={store} ready={ready&&!saving&&!store.refreshRequired&&!store.error}/>}
      {canWrite&&row.status==='qualified'&&<div><button type="button" disabled={!ready} style={buttonStyles.secondary}
        onClick={()=>{if(window.confirm('Revoke this worker’s qualification? Their assigned visits will need review.'))void store.update(row,{status:'revoked'}).catch(()=>{});}}>Revoke qualification</button></div>}
    </article>)}
  </details>;
}

function PetRoomSetup({ store, ready, canWrite }: {
  store: ReturnType<typeof useIndustryRecords>; ready: boolean; canWrite: boolean;
}) {
  const [adding,setAdding]=useState(false),[closing,setClosing]=useState<string|null>(null),[partialClosure,setPartialClosure]=useState(false);
  if(!store.canManage)return null;
  const rooms=store.records.filter(row=>row.kind==='pet_room'),closures=store.records.filter(row=>row.kind==='pet_room_closure');
  async function closeDates(event:FormEvent<HTMLFormElement>,room:Row){
    const f=fields(event);
    const fromDate=get(f,'fromDate'),fromTime=get(f,'fromTime'),throughTime=get(f,'throughTime');
    if(partialClosure&&(!fromTime||!throughTime||fromTime>=throughTime))return;
    if(!ready||!canWrite||!window.confirm(partialClosure?'Block visits and turnaround that overlap this future room window? Existing overlapping visits must be moved or finished.':'Block new or moved visits on these full room dates? Existing visits must first be moved or finished.'))return;
    try{await store.create({kind:'pet_room_closure',title:'Room booking closure',data:{roomId:room.id,roomVersion:room.version,fromDate,throughDate:partialClosure?fromDate:get(f,'throughDate'),reason:get(f,'reason'),...(partialClosure?{fromTime,throughTime}:{})}});setClosing(null);setPartialClosure(false);}catch{/* Keep draft, existing workspace handles uncertain write. */}
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    const f=fields(event), roomLabel=get(f,'roomLabel');
    try {
      await store.create({kind:'pet_room',title:roomLabel,status:'available',data:{
        roomLabel,capacity:Number(get(f,'capacity')),turnaroundMinutes:Number(get(f,'turnaroundMinutes')),
      }});
      setAdding(false);
    } catch { /* Keep the draft. */ }
  }
  return <details style={css.panel}>
    <summary>Room capacity &amp; turnaround</summary>
    <p style={css.quiet}>Choose a room on the booking form to reserve space. The turnaround applies after each visit. External locations don’t reserve a room.</p>
    {canWrite&&<div><button type="button" style={buttonStyles.secondary} disabled={!ready} aria-expanded={adding} onClick={()=>setAdding(!adding)}>Add room</button></div>}
    {canWrite&&adding&&<form aria-label="Set up a room" onSubmit={event=>void save(event)} style={css.day}>
      <div style={css.fields}>
        <Field label="Room name"><input name="roomLabel" minLength={2} maxLength={100} required style={css.input}/></Field>
        <Field label="Simultaneous visits"><input type="number" min={1} max={20} step={1} defaultValue={1} name="capacity" required style={css.input}/></Field>
        <Field label="Turnaround minutes"><input type="number" min={0} max={60} step={1} defaultValue={10} name="turnaroundMinutes" required style={css.input}/></Field>
      </div>
      <div><button style={buttonStyles.primary} disabled={!ready}>Save room</button></div>
    </form>}
    {!rooms.length&&<p style={css.quiet}>No rooms configured.</p>}
    {rooms.map(room=><article key={room.id} style={css.appointment}>
      <strong>{s(room,'roomLabel')} · {room.status==='available'?'Available':'Retired'}</strong>
      <span>{s(room,'capacity')} simultaneous visit(s) · {s(room,'turnaroundMinutes')} minute turnaround</span>
      {canWrite&&room.status==='available'&&<div><button type="button" disabled={!ready} style={buttonStyles.secondary}
        onClick={()=>{if(window.confirm('Retire this room for future bookings?'))void store.update(room,{status:'retired'}).catch(()=>{});}}>Retire room</button><button type="button" style={buttonStyles.secondary} disabled={!ready} onClick={()=>{setPartialClosure(false);setClosing(closing===room.id?null:room.id);}}>Close future room dates</button></div>}
      {canWrite&&closing===room.id&&room.status==='available'&&<form aria-label="Close selected room dates" style={css.day} onSubmit={event=>void closeDates(event,room)}><p style={css.quiet}>Block whole service dates, starting after today UTC, up to 31 days, or a local clock window on one future date. Move existing overlapping visits, including turnaround, first. Releasing the closure reopens ordinary booking; no appointment is changed.</p><div style={css.fields}><Field label="First closed date"><input name="fromDate" type="date" required style={css.input}/></Field><label><input type="checkbox" checked={partialClosure} onChange={e=>setPartialClosure(e.target.checked)}/> Part of one local service day</label>{partialClosure?<><Field label="Closure from local time"><input name="fromTime" type="time" required style={css.input}/></Field><Field label="Room available again local time"><input name="throughTime" type="time" required style={css.input}/></Field></>:<Field label="Last closed date"><input name="throughDate" type="date" required style={css.input}/></Field>}<Field label="Operational reason"><select name="reason" style={css.input}><option value="maintenance">Maintenance</option><option value="cleaning">Cleaning</option><option value="operational_unavailability">Operational unavailability</option></select></Field></div><button disabled={!ready} style={buttonStyles.primary}>{partialClosure?'Confirm room window closure':'Confirm date closure'}</button></form>}
      {closures.filter(c=>c.data.roomId===room.id).map(c=><div key={c.id} style={css.day}><strong>{s(c,'fromDate')}{typeof c.data.fromTime==='string'&&typeof c.data.throughTime==='string'?' '+s(c,'fromTime')+' to '+s(c,'throughTime')+' local':' through '+s(c,'throughDate')} · {c.status==='closed_for_booking'?'Closed for booking':'Released'}</strong><span>{s(c,'reason').replaceAll('_',' ')}</span>{canWrite&&c.status==='closed_for_booking'&&<button type="button" disabled={!ready} style={buttonStyles.secondary} onClick={()=>{if(window.confirm('Release this exact room closure?'))void store.update(c,{status:'released'}).catch(()=>{});}}>Release closure</button>}</div>)}
    </article>)}
  </details>;
}

export default function PetServiceOperations({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const store = useIndustryRecords(slug, tenantId, canWrite);
  const {user,captureIdentity}=useAuth();
  const [exporting,setExporting]=useState(false),[exportError,setExportError]=useState('');
  const exportRequest=useRef<AbortController|null>(null);
  const careDraft=usePetCareDraft(tenantId,canWrite);
  const [bookingPetId, setBookingPetId] = useState('');
  const [bookingTenant,setBookingTenant]=useState('');
  const [bookingHousehold,setBookingHousehold]=useState('');
  const [bookingPetSearch,setBookingPetSearch]=useState('');
  const [bookingService,setBookingService]=useState('');
  const [bookingPackage,setBookingPackage]=useState('');
  const [bookingDate,setBookingDate]=useState(localDate);
  const [bookingStart,setBookingStart]=useState('');
  const [bookingDuration,setBookingDuration]=useState('45');
  const [bookingWorker,setBookingWorker]=useState('');
  const [bookingRoom,setBookingRoom]=useState('');
  const [profileBookingSource,setProfileBookingSource]=useState<{tenantId:string;petId:string;petVersion:number;householdId:string;householdVersion:number}|null>(null);
  const [repeatSource,setRepeatSource]=useState<{tenantId:string;id:string;version:number;petId:string;householdId:string;serviceType:string;duration:number;title:string;date:string}|null>(null);
  const [bookingRequest,setBookingRequest]=useState<NewVisitDraft|null>(null),[requestCheckBusy,setRequestCheckBusy]=useState(false),[requestCheckError,setRequestCheckError]=useState('');
  const requestCheck=useRef<AbortController|null>(null);
  const [day, setDay] = useState(localDate);
  const dispatchDesk=useRef<PetDispatchHandle>(null);
  const intakeDesk=useRef<PetIntakeHandle>(null);
  const staffRequestDesk=useRef<PetStaffRequestIntakeHandle>(null);
  const reminderDesk=useRef<PetReminderReviewHandle>(null);
  const classDesk=useRef<PetGroupClassesHandle>(null);
  const agendaDateInput=useRef<HTMLInputElement>(null);
  const [exceptionRevision,setExceptionRevision]=useState(0);
  const [workdayTarget,setWorkdayTarget]=useState<{tenantId:string;id:string;version:number;action:WorkdayAction}|null>(null);
  const [agendaRange, setAgendaRange] = useState<'day' | 'week' | 'all'>('day');
  const showAllDays = agendaRange === 'all';
  const [showRecorded, setShowRecorded] = useState(false);
  const [agendaMode,setAgendaMode]=useState<VisitAgendaMode>('ordinary');
  const finishingOnly=agendaMode==='checkins';
  const flagsOnly=agendaMode==='flags';
  const [agendaStaff, setAgendaStaff] = useState('');
  const [agendaPet, setAgendaPet] = useState('');
  const [agendaSearch, setAgendaSearch] = useState('');
  const [householdId, setHouseholdId] = useState('');
  const [petId, setPetId] = useState('');
  const [adding, setAdding] = useState<'household' | 'pet' | 'visit' | null>(null);
  type FirstVisitStep='household'|'choose-household'|'pet';
  const [firstVisit,setFirstVisit]=useState<{tenantId:string;step:FirstVisitStep;householdId?:string}|null>(null);
  const [firstVisitError,setFirstVisitError]=useState('');
  const [firstVisitFocus,setFirstVisitFocus]=useState<FirstVisitStep|'visit'|null>(null);
  const householdNameInput=useRef<HTMLInputElement>(null),petNameInput=useRef<HTMLInputElement>(null);
  const guidedHouseholdSelect=useRef<HTMLSelectElement>(null),bookingServiceInput=useRef<HTMLInputElement>(null);
  const setupButton=useRef<HTMLButtonElement>(null);
  const guide=firstVisit?.tenantId===tenantId?firstVisit:null;
  const [editingProfile, setEditingProfile] = useState<'household' | 'pet' | null>(null);
  const [eligibilityTarget,setEligibilityTarget]=useState<(PetEligibilityTarget&{tenantId:string})|null>(null);
  const selectedEligibility=eligibilityTarget?.tenantId===tenantId?eligibilityTarget:undefined;
  const [inspecting,setInspecting]=useState<{id:string;version:number;roomId:string;date:string}|null>(null);
  const [editing, setEditing] = useState<
    {id:string;kind:'complete'}|{id:string;kind:'cancel';tenantId:string;version:number}|{id:string;kind:'move';tenantId:string;version:number}|null
  >(null);
  const ready = !store.loading && !store.working;
  const households = store.records.filter(row => row.kind === 'household').sort((a, b) => a.title.localeCompare(b.title));
  const profiles = store.records.filter(row => row.kind === 'pet_profile').sort((a, b) => a.title.localeCompare(b.title));
  const household = households.find(row => row.id === householdId) ?? households[0];
  const householdPets = profiles.filter(row => row.data.householdId === household?.id);
  const pet = householdPets.find(row => row.id === petId) ?? householdPets[0];
  const exportReady=Boolean(user&&ready&&!store.refreshRequired&&!store.error);
  const exportContext=JSON.stringify([tenantId,household?.id,household?.version,pet?.id,pet?.version,store.canManage,exportReady]);
  const latestExportContext=useRef(exportContext);latestExportContext.current=exportContext;
  useEffect(()=>{
    setExporting(false);setExportError('');
    return ()=>{exportRequest.current?.abort();exportRequest.current=null;};
  },[exportContext,user]);
  async function verifyOwnerExport(row:Row,download:()=>void){
    if(!user||!exportReady||!household||!pet||getActiveTenantId()!==tenantId||exportRequest.current)return;
    const controller=new AbortController();
    exportRequest.current=controller;setExporting(true);setExportError('');
    const identity=captureIdentity(user);
    const current=()=>!controller.signal.aborted&&identity()&&getActiveTenantId()===tenantId&&latestExportContext.current===exportContext;
    try{
      const verified=await verifiesPetOwnerReport({visit:row,pet,household,manager:store.canManage,tenantId},
        after=>industryOperationsApi.list(slug,tenantId,after,controller.signal),current);
      if(!current())return;
      if(!verified)throw new Error('Unverified export');
      download();
    }catch{
      if(current())setExportError('Could not verify this exact completed visit and current access. No file was downloaded. Refresh and review the visit before retrying.');
    }finally{if(exportRequest.current===controller){exportRequest.current=null;setExporting(false);}}
  }

  const roomChoices=store.records.filter(row=>row.kind==='pet_room'&&row.status==='available');
  const selectedRoom=roomChoices.find(row=>row.id===bookingRoom);
  const workerChoices=store.records.filter(row=>row.kind==='worker_qualification'&&row.status==='qualified');
  const selectedWorker=workerChoices.find(row=>row.id===bookingWorker);
  const bookings = store.records.filter(row => row.kind === 'service_booking');
  const packageFreezes=store.records.filter(row=>row.kind==='package_freeze');
  const packageAdjustments=store.records.filter(row=>row.kind==='package_adjustment');
  const packages = store.records.filter(row => row.kind === 'visit_package');
  const eligibleBookingPets=bookingPetChoices(store.records,tenantId);
  const bookingPet=bookingTenant===tenantId?exactBookingPet(eligibleBookingPets,bookingPetId,bookingHousehold):undefined;
  const filteredBookingPets=searchBookingPets(eligibleBookingPets,bookingPetSearch,bookingPet?.id??'');
  const usablePackages=adding==='visit'?eligibleVisitPackages({petId:bookingPet?.id??'',packages,bookings,
    adjustments:packageAdjustments,freezes:packageFreezes,date:bookingDate,service:bookingService,manager:store.canManage}):[];
  const bookingChoiceChanged=Boolean((bookingWorker&&!selectedWorker)||(bookingRoom&&!selectedRoom)||
    (bookingPackage&&!usablePackages.some(row=>row.id===bookingPackage)));
  const petHistory = bookings.filter(row => row.data.petId === pet?.id && ['completed', 'cancelled', 'no_show'].includes(row.status))
    .sort((a, b) => (s(b, 'date') + s(b, 'startTime')).localeCompare(s(a, 'date') + s(a, 'startTime')));
  const { keyFor: staffKey, options: staffOptions, labels: agendaStaffLabels } = buildPetAgendaStaff(
    bookings, store.records.filter(row => row.kind === 'worker_qualification'),
  );
  const selectedStaff = agendaStaff;
  const onlyUnlinkedStaff = selectedStaff === noLinkedStaffFilter;
  const staffFilterUnavailable = Boolean(selectedStaff && !onlyUnlinkedStaff && !agendaStaffLabels.has(selectedStaff));
  const bookingPetIds = new Set(bookings.map(row => s(row,'petId')));
  const householdNames = new Map(households.map(row => [row.id,row.title]));
  const petChoices = profiles.filter(row => bookingPetIds.has(row.id)).map(row => {
    const householdName = householdNames.get(s(row,'householdId'));
    return {id:row.id,label:householdName ? row.title + ' · ' + householdName : row.title};
  }).sort((a,b)=>a.label.localeCompare(b.label)||a.id.localeCompare(b.id));
  const petLabelCounts = new Map<string,number>();
  for (const {label} of petChoices) petLabelCounts.set(label,(petLabelCounts.get(label)??0)+1);
  const petLabelOrdinals = new Map<string,number>();
  const agendaPetOptions = petChoices.map(({id,label})=>{
    const ordinal = (petLabelOrdinals.get(label)??0)+1;
    petLabelOrdinals.set(label,ordinal);
    return {id,label:(petLabelCounts.get(label)??0)>1 ? label + ' (' + ordinal + ')' : label};
  });
  const petFilterUnavailable = Boolean(agendaPet && !petChoices.some(option=>option.id===agendaPet));
  const petById = new Map(profiles.map(profile => [profile.id, profile]));
  const agendaSearchTerms = agendaSearch.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matchesAgendaFilters = (row:Row) => {
    const assignment = staffKey(row);
    const matchesStaff = !selectedStaff || (onlyUnlinkedStaff ? !assignment.startsWith('account:') : assignment === selectedStaff);
    const profile = petById.get(s(row,'petId'));
    const searchable = [row.title, profile?.title, profile && householdNames.get(s(profile,'householdId'))]
      .join(' ').toLocaleLowerCase();
    return agendaSearchTerms.every(term => searchable.includes(term)) && matchesStaff && (!agendaPet || (!petFilterUnavailable && row.data.petId===agendaPet));
  };
  const bookedDays = [...new Set(bookings.filter(row => visitAgendaStatusMatches(row,tenantId,agendaMode,false)&&
    matchesAgendaFilters(row)).map(row=>s(row,'date')).filter(value=>/^\d{4}-\d{2}-\d{2}$/.test(value)))].sort();
  const previousBookedDay=bookedDays.filter(value=>value<day).at(-1);
  const nextBookedDay=bookedDays.find(value=>value>day);
  function jumpAgendaDate(date:string){
    setDay(date);setAgendaRange('day');
    agendaDateInput.current?.focus();
  }
  const weekDates = agendaRange === 'week' ? sevenAgendaDates(day) : [];
  const agenda = bookings.filter(row => (showAllDays ||
    (agendaRange === 'week' ? weekDates.includes(s(row, 'date')) : row.data.date === day)) && matchesAgendaFilters(row) && visitAgendaStatusMatches(row,tenantId,agendaMode,showRecorded))
    .sort((a, b) => (s(a, 'date') + s(a, 'startTime')).localeCompare(s(b, 'date') + s(b, 'startTime')));
  const days = [...new Set(agenda.map(row => s(row, 'date')))];
  const visibleEdit=editing&&editing.kind!=='complete'&&editing.tenantId!==tenantId?null:editing;
  const editingVisible=visibleEdit!==null&&agenda.some(row=>row.id===visibleEdit.id);

  function canOpenCareCompletion(row:Row){
    if(!user||!canWrite||!ready||store.refreshRequired||store.error||editingVisible||adding||guide||editingProfile||getActiveTenantId()!==tenantId||
      row.tenantId!==tenantId||row.status!=='arrived'||row.data.actualArrivalWorkerId!==user.id||typeof row.data.actualArrivedAt!=='string')return false;
    const current=store.records.find(r=>r.id===row.id&&r.tenantId===tenantId&&r.kind==='service_booking'&&r.version===row.version&&r.status==='arrived');
    const q=store.records.find(r=>r.id===current?.data.workerQualificationId&&r.tenantId===tenantId&&r.kind==='worker_qualification'&&r.status==='qualified');
    return !!current&&current.data.actualArrivalWorkerId===user.id&&current.data.actualArrivedAt===row.data.actualArrivedAt&&q?.data.workerId===user.id&&
      typeof q.data.effectiveFrom==='string'&&typeof q.data.validThrough==='string'&&q.data.effectiveFrom<=String(current.data.date)&&q.data.validThrough>=String(current.data.date);
  }
  function openCareCompletion(row:Row){
    if(!canOpenCareCompletion(row))return;
    setEditing({id:row.id,kind:'complete'});setWorkdayTarget({tenantId,id:row.id,version:row.version,action:'complete'});
  }

  function openWorkdayVisit(row:Row,action:WorkdayAction){
    if(!canWrite||!user||!ready||store.refreshRequired||store.error||editingVisible||getActiveTenantId()!==tenantId)return;
    const match=petWorkdayVisits(store.records,tenantId,day,user.id,store.canManage).find(v=>v.id===row.id&&v.version===row.version&&v.status===row.status);
    if(!match)return;
    if(action==='dispatch-review'){
      if(store.canManage&&!adding&&!guide&&!editingProfile&&match.status==='booked')dispatchDesk.current?.reviewCoverageIncident({tenantId,visitId:match.id,visitVersion:match.version,date:String(match.data.date),time:String(match.data.startTime)});
      return;
    }
    setDay(String(match.data.date));setAgendaRange('day');setAgendaMode('ordinary');setShowRecorded(match.status==='completed');setAgendaStaff('');setAgendaSearch('');setAgendaPet('');
    // Opening a completion form never performs a check-in or completion and
    // cannot discard an existing unsaved draft. For managers reviewing another
    // worker's visit, focus the existing appointment without editing it.
    const q=store.records.find(v=>v.kind==='worker_qualification'&&v.id===match.data.workerQualificationId&&v.tenantId===tenantId);
    const own=match.status==='arrived'&&(!match.data.workerQualificationId&&store.canManage||q?.status==='qualified'&&q.data.workerId===user.id);
    if(action==='complete'&&own)setEditing({id:match.id,kind:'complete'});
    if(action==='arrival-scheduling'&&store.canManage&&match.status==='booked')setEditing({id:match.id,kind:'move',tenantId,version:match.version});
    setWorkdayTarget({tenantId,id:match.id,version:match.version,action});
  }
  useEffect(()=>{
    if(!workdayTarget)return;
    if(workdayTarget.tenantId!==tenantId||!ready||store.refreshRequired||getActiveTenantId()!==tenantId){setWorkdayTarget(null);return;}
    const row=agenda.find(v=>v.id===workdayTarget.id&&v.version===workdayTarget.version&&v.tenantId===tenantId);
    if(!row){setWorkdayTarget(null);return;}
    const article=document.getElementById('pet-agenda-booking-'+row.id);
    const target=workdayTarget.action==='dispatch-delay'?article?.querySelector<HTMLDetailsElement>('details[aria-label="Assigned worker delay report"]'):
      workdayTarget.action==='timeline'?article?.querySelector<HTMLDetailsElement>('details[aria-label="In-service care timeline"]'):
      workdayTarget.action==='arrival'?article?.querySelector<HTMLDetailsElement>('details[aria-label="Pre-service access or assignment exception"]'):
      workdayTarget.action==='training'?article?.querySelector<HTMLDetailsElement>('details[aria-label="Training follow-up plan"]'):
      workdayTarget.action==='training-outcome'?article?.querySelector<HTMLDetailsElement>('details[aria-label="Completed training plan outcome"]'):null;
    if(target){target.open=true;target.querySelector('summary')?.focus();}
    else if(workdayTarget.action==='arrival-scheduling'){const field=article?.querySelector<HTMLInputElement>('form[aria-label="Reschedule visit"] input[name=date]');if(field)field.focus();else article?.focus();}
    else if(workdayTarget.action==='care'){const button=article?.querySelector<HTMLButtonElement>('section[aria-label="Internal completed-care handoff"] button');if(button)button.focus();else article?.focus();}
    else if(workdayTarget.action==='complete'){const field=article?.querySelector<HTMLTextAreaElement>('form[aria-label="Complete visit"] textarea');if(field)field.focus();else article?.focus();}
    else article?.focus();
    setWorkdayTarget(null);
  },[workdayTarget,tenantId,ready,store.refreshRequired,agenda]);

  function inspectEligibility(target:PetEligibilityTarget){
    if(!canWrite||!store.canManage||!ready||store.refreshRequired||store.error||getActiveTenantId()!==tenantId)return;
    if(target.request){
      const current=petRequestEligibilityTarget(store.records,tenantId,target.request);
      if(!current||current.id!==target.id||current.version!==target.version||current.date!==target.date)return;
    }
    setEligibilityTarget({tenantId,...target});
    requestAnimationFrame(()=>{if(getActiveTenantId()===tenantId)document.getElementById('pet-eligibility-queue')?.focus();});
  }

  function inspectRoomBooking(id:string,version:number,roomId:string,date:string){
    const match=bookings.find(row=>row.id===id&&row.version===version&&row.tenantId===tenantId&&
      row.data.roomId===roomId&&row.data.date===date&&['booked','arrived','completed'].includes(row.status));
    if(editingVisible||!store.canManage||!match||store.loading||store.working||store.refreshRequired)return;
    setEditing(null);setDay(date);setAgendaRange('day');setShowRecorded(true);setAgendaMode('ordinary');setAgendaStaff('');setAgendaPet('');setAgendaSearch('');
    setInspecting({id,version,roomId,date});
  }
  useEffect(()=>{
    if(!inspecting||!store.canManage||store.loading||store.working||store.refreshRequired)return;
    const row=agenda.find(row=>row.id===inspecting.id&&row.version===inspecting.version&&
      row.data.date===inspecting.date&&row.data.roomId===inspecting.roomId);
    if(!row)return;
    const target=document.getElementById('pet-agenda-booking-'+row.id);
    target?.focus();
    setInspecting(null);
  },[inspecting,day,showRecorded,agendaMode,selectedStaff,agendaPet,store.canManage,store.loading,store.working,store.refreshRequired,store.records]);

  const setupReady=canWrite&&ready&&!store.refreshRequired&&!store.error;
  const bookingShortcutsReady=setupReady&&!editingVisible&&getActiveTenantId()===tenantId;
  const currentBookingRequest=bookingRequest?.tenantId===tenantId?bookingRequest:null;
  const currentProfileBooking=profileBookingSource?.tenantId===tenantId?profileBookingSource:null;
  const profileBookingCurrent=!!currentProfileBooking&&store.canManage&&store.records.some(r=>r.kind==='household'&&r.tenantId===tenantId&&r.id===currentProfileBooking.householdId&&r.version===currentProfileBooking.householdVersion&&r.status==='active')&&store.records.some(r=>r.kind==='pet_profile'&&r.tenantId===tenantId&&r.id===currentProfileBooking.petId&&r.version===currentProfileBooking.petVersion&&r.status==='active'&&r.data.householdId===currentProfileBooking.householdId);
  const profileBookingMismatch=!!profileBookingSource&&(!profileBookingCurrent||bookingPetId!==currentProfileBooking?.petId||bookingHousehold!==currentProfileBooking?.householdId||bookingPackage!=='');
  const currentRepeat=repeatSource?.tenantId===tenantId?repeatSource:null;
  const repeatCurrent=!!currentRepeat&&store.canManage&&store.records.some(r=>r.tenantId===tenantId&&r.kind==='service_booking'&&r.id===currentRepeat.id&&r.version===currentRepeat.version&&r.status==='completed'&&r.data.petId===currentRepeat.petId&&r.data.serviceType===currentRepeat.serviceType&&r.data.duration===currentRepeat.duration&&r.title===currentRepeat.title&&r.data.date===currentRepeat.date)&&eligibleBookingPets.some(p=>p.id===currentRepeat.petId&&p.householdId===currentRepeat.householdId);
  const repeatMismatch=!!repeatSource&&(!repeatCurrent||bookingPetId!==currentRepeat?.petId||bookingHousehold!==currentRepeat?.householdId||bookingService!==currentRepeat?.serviceType||bookingPackage!=='');

  const requestDraftContext=JSON.stringify([tenantId,user?.id,adding,bookingPetId,bookingHousehold,bookingService,bookingDate,bookingStart,currentBookingRequest]);
  const latestRequestDraft=useRef(requestDraftContext);latestRequestDraft.current=requestDraftContext;
  const requestDraftChanged=!!currentBookingRequest&&(bookingPackage!==''||bookingPetId!==currentBookingRequest.petId||bookingHousehold!==currentBookingRequest.householdId||bookingService!==currentBookingRequest.serviceType||bookingDate!==currentBookingRequest.preferredDate||bookingStart!==currentBookingRequest.preferredTime);
  useEffect(()=>{setRequestCheckBusy(false);setRequestCheckError('');if(bookingRequest||repeatSource||profileBookingSource){setBookingRequest(null);setRepeatSource(null);setProfileBookingSource(null);setAdding(null);}return ()=>{requestCheck.current?.abort();requestCheck.current=null;};},[tenantId,user?.id]);
  const plannedEnd=plannedVisitEnd(bookingStart,Number(bookingDuration));
  function chooseBookingCategory(category:string,quickLabel?:string){
    if(!bookingShortcutsReady)return;
    if(category!==bookingService){setBookingService(category);setBookingPackage('');}
    if(quickLabel&&bookingServiceInput.current)bookingServiceInput.current.value=quickServiceTitle(bookingServiceInput.current.value,quickLabel);
  }
  function chooseBookingDate(date:string){
    if(!bookingShortcutsReady)return;
    if(date!==bookingDate){setBookingDate(date);setBookingPackage('');}
  }
  const activeHouseholds=households.filter(row=>row.tenantId===tenantId&&row.status==='active');
  const pinnedHouseholdMissing=guide?.step==='pet'&&!activeHouseholds.some(row=>row.id===guide.householdId);
  useEffect(()=>{
    if(!ready||!firstVisitFocus||getActiveTenantId()!==tenantId)return;
    const target=firstVisitFocus==='household'?householdNameInput.current:firstVisitFocus==='choose-household'?guidedHouseholdSelect.current:
      firstVisitFocus==='pet'?petNameInput.current:bookingServiceInput.current;
    if(target){target.focus();setFirstVisitFocus(null);}
  },[firstVisitFocus,ready,tenantId]);
  function prepareBooking(id:string,householdId=eligibleBookingPets.find(choice=>choice.id===id)?.householdId??''){
    setBookingRequest(null);setRepeatSource(null);setProfileBookingSource(null);setRequestCheckError('');setBookingTenant(tenantId);setBookingHousehold(householdId);setBookingPetSearch('');setBookingPetId(id);setBookingDate(day);setBookingStart('');setBookingDuration('45');setBookingService('');setBookingPackage('');setBookingWorker('');setBookingRoom('');setAdding('visit');
  }
  function openProfileBooking(pet:Row,household:Row){
    if(!bookingShortcutsReady||!store.canManage||adding!==null||guide||editingProfile||editingVisible||!user||requestCheck.current||getActiveTenantId()!==tenantId)return;
    if(pet.tenantId!==tenantId||household.tenantId!==tenantId||pet.kind!=='pet_profile'||household.kind!=='household'||pet.status!=='active'||household.status!=='active'||pet.data.householdId!==household.id||!eligibleBookingPets.some(p=>p.id===pet.id&&p.householdId===household.id))return;
    if(!store.records.some(r=>r.id===pet.id&&r.tenantId===tenantId&&r.version===pet.version&&r.status==='active'&&r.data.householdId===household.id)||!store.records.some(r=>r.id===household.id&&r.tenantId===tenantId&&r.version===household.version&&r.status==='active'))return;
    prepareBooking(pet.id,household.id);setProfileBookingSource({tenantId,petId:pet.id,petVersion:pet.version,householdId:household.id,householdVersion:household.version});setFirstVisitFocus('visit');
  }
  function repeatableVisit(row:Row){
    if(!store.canManage||row.tenantId!==tenantId||row.kind!=='service_booking'||row.status!=='completed'||typeof row.data.petId!=='string'||
      typeof row.data.serviceType!=='string'||!Object.hasOwn(petVisitServices,row.data.serviceType)||typeof row.data.duration!=='number'||!Number.isInteger(row.data.duration)||row.data.duration<5||row.data.duration>480||typeof row.data.date!=='string'||row.title.trim().length<2||row.title.length>160)return;
    const exact=store.records.find(v=>v.tenantId===tenantId&&v.id===row.id&&v.kind==='service_booking'&&v.status==='completed'&&v.version===row.version&&v.data.petId===row.data.petId&&v.data.serviceType===row.data.serviceType&&v.data.duration===row.data.duration&&v.title===row.title&&v.data.date===row.data.date);
    const pet=eligibleBookingPets.find(p=>p.id===row.data.petId);
    if(!exact||!pet)return;
    return {tenantId,id:row.id,version:row.version,petId:pet.id,householdId:pet.householdId,serviceType:row.data.serviceType,duration:row.data.duration,title:row.title,date:row.data.date};
  }
  function openRepeatVisit(row:Row){
    if(!bookingShortcutsReady||!store.canManage||adding!==null||guide||editingProfile||!user||requestCheck.current)return;
    const source=repeatableVisit(row);if(!source)return;
    prepareBooking(source.petId,source.householdId);setRepeatSource(source);setBookingService(source.serviceType);setBookingDuration(String(source.duration));
    // A new time and resources must be selected. Never copy address, private
    // handoff, assigned worker, room, previous payment, package, or actual report.
    setBookingDate('');setBookingStart('');setFirstVisitFocus('visit');
  }

  function openNewVisitDraft(draft:NewVisitDraft){
    if(!bookingShortcutsReady||!store.canManage||adding!==null||guide||editingProfile||draft.tenantId!==tenantId||!user||requestCheck.current)return false;
    const exactHouse=activeHouseholds.find(row=>row.id===draft.householdId&&row.version===draft.householdVersion);
    const exactPet=profiles.find(row=>row.tenantId===tenantId&&row.id===draft.petId&&row.version===draft.petVersion&&row.status==='active'&&row.data.householdId===draft.householdId);
    if(!exactHouse||!exactPet||!eligibleBookingPets.some(p=>p.id===draft.petId&&p.householdId===draft.householdId))return false;
    prepareBooking(draft.petId,draft.householdId);setBookingRequest(draft);setBookingDate(draft.preferredDate);setBookingStart(draft.preferredTime);setBookingService(draft.serviceType);setFirstVisitFocus('visit');return true;
  }
  function beginFirstPet(id:string){
    if(!setupReady||getActiveTenantId()!==tenantId||!activeHouseholds.some(row=>row.id===id))return;
    setHouseholdId(id);setPetId('');setEditingProfile(null);
    setFirstVisit({tenantId,step:'pet',householdId:id});setAdding('pet');setFirstVisitFocus('pet');
  }
  function startFirstVisit(){
    if(!setupReady||guide||profiles.length||getActiveTenantId()!==tenantId)return;
    setFirstVisitError('');setEditingProfile(null);
    if(activeHouseholds.length===1){beginFirstPet(activeHouseholds[0].id);return;}
    if(activeHouseholds.length>1){
      setFirstVisit({tenantId,step:'choose-household'});setAdding(null);setFirstVisitFocus('choose-household');return;
    }
    setFirstVisit({tenantId,step:'household'});setAdding('household');setFirstVisitFocus('household');
  }
  function clearGuide(){
    setFirstVisit(null);setFirstVisitError('');setFirstVisitFocus(null);
  }
  function cancelGuide(){
    clearGuide();setAdding(null);
    requestAnimationFrame(()=>setupButton.current?.focus());
  }

  async function addHousehold(event: FormEvent<HTMLFormElement>) {
    const f = fields(event);
    try {
      const saved = await store.create({ kind: 'household', title: get(f, 'name'), status: 'active', data: { handoff: get(f, 'handoff') } });
      if(guide?.step==='household'){
        if(getActiveTenantId()!==tenantId||saved.kind!=='household'||saved.status!=='active'||saved.title!==get(f,'name')){
          clearGuide();setAdding(null);setFirstVisitError('Could not confirm the first household. Refresh before adding a pet.');return;
        }
        setFirstVisit({tenantId,step:'pet',householdId:saved.id});setAdding('pet');setFirstVisitFocus('pet');
      }else setAdding(null);
      setHouseholdId(saved.id);setPetId('');
    } catch { /* Do not erase an unconfirmed save. */ }
  }
  async function addPet(event: FormEvent<HTMLFormElement>) {
    const f = fields(event);
    if(!household||(guide?.step==='pet'&&(pinnedHouseholdMissing||household.id!==guide.householdId)))return;
    try {
      const saved = await store.create({ kind: 'pet_profile', title: get(f, 'name'), status: 'active', data: { householdId: household.id, species: get(f, 'species'), handling: get(f, 'handling') } });
      if(guide?.step==='pet'){
        if(getActiveTenantId()!==tenantId||saved.kind!=='pet_profile'||saved.status!=='active'||
          saved.title!==get(f,'name')||saved.data.householdId!==guide.householdId){
          clearGuide();setAdding(null);setFirstVisitError('Could not confirm this pet in the intended household. Refresh before booking.');return;
        }
        clearGuide();prepareBooking(saved.id,String(saved.data.householdId));setFirstVisitFocus('visit');
      }else setAdding(null);
      setPetId(saved.id);
    } catch { /* Keep the draft. */ }
  }
  async function saveHousehold(event: FormEvent<HTMLFormElement>) {
    const f = fields(event);
    if (!household) return;
    try {
      await store.update(household, { title: get(f, 'name'), data: { handoff: get(f, 'handoff') } });
      setEditingProfile(null);
    } catch { /* Keep the draft. */ }
  }
  async function savePet(event: FormEvent<HTMLFormElement>) {
    const f = fields(event);
    if (!pet) return;
    try {
      await store.update(pet, { title: get(f, 'name'), data: { ...pet.data, species: get(f, 'species'), handling: get(f, 'handling') } });
      setEditingProfile(null);
    } catch { /* Keep the draft. */ }
  }
  async function book(event: FormEvent<HTMLFormElement>) {
    const form=event.currentTarget;
    const f = fields(event);
    if(editingVisible||!canWrite||!ready||store.refreshRequired||store.error||getActiveTenantId()!==tenantId||requestCheck.current)return;
    if(currentBookingRequest&&(requestDraftChanged||!user||!store.canManage)||repeatMismatch||profileBookingMismatch)return;
    const chosen = get(f, 'pet');
    if(bookingTenant!==tenantId||!bookingPet||chosen!==bookingPet.id||bookingChoiceChanged||get(f,'packageId')!==bookingPackage)return;
    const title=get(f,'service');
    const data={
      petId:chosen,...(get(f,'serviceType')?{serviceType:get(f,'serviceType')}:{}),packageId:get(f,'packageId')||null,
      date:get(f,'date'),startTime:get(f,'start'),duration:Number(get(f,'duration')),
      staff:selectedWorker?.title??get(f,'staff'),...(selectedWorker?{workerQualificationId:selectedWorker.id}:{}),
      location:selectedRoom?s(selectedRoom,'roomLabel'):get(f,'location'),...(selectedRoom?{roomId:selectedRoom.id}:{}),
      instruction:get(f,'instruction'),followUp:'',
    };
    if(currentBookingRequest){
      const original=requestDraftContext,identity=captureIdentity(user!);const ctl=new AbortController();requestCheck.current=ctl;setRequestCheckBusy(true);setRequestCheckError('');
      const savedEntries=JSON.stringify(Array.from(f.entries()));
      try{
        if(ctl.signal.aborted||!identity()||latestRequestDraft.current!==original||getActiveTenantId()!==tenantId||
          JSON.stringify(Array.from(new FormData(form).entries()))!==savedEntries)return;
        const receipt=await saveReviewedNewVisit(currentBookingRequest,title,data,ctl.signal);
        if(ctl.signal.aborted||!identity()||latestRequestDraft.current!==original||getActiveTenantId()!==tenantId)return;
        if(receipt.state!=='booked_as_requested'){
          setRequestCheckError('A linked appointment already exists, but its state changed. Close this draft and reload the request.');return;
        }
        setDay(data.date);setAgendaRange('day');setAgendaMode('ordinary');setAgendaStaff('');setAgendaPet('');setAgendaSearch('');
        setBookingWorker('');setBookingRoom('');setBookingRequest(null);setRepeatSource(null);setProfileBookingSource(null);setAdding(null);store.reload();
      }catch(error){
        if(!ctl.signal.aborted&&identity()&&getActiveTenantId()===tenantId)setRequestCheckError(error instanceof Error?error.message:'Could not confirm the linked booking. Reload before trying another action.');
      }finally{if(requestCheck.current===ctl){requestCheck.current=null;setRequestCheckBusy(false);}}
      return;
    }
    try {
      await store.create({kind:'service_booking',title,status:'booked',data},saved=>Boolean(saved.id)&&
        !store.records.some(record=>record.id===saved.id)&&saved.tenantId===tenantId&&saved.kind==='service_booking'&&
        saved.title===title&&saved.status==='booked'&&saved.version===1&&Object.entries(data).every(([key,value])=>saved.data[key]===value)&&
        (saved.data.roomId??null)===(data.roomId??null)&&(saved.data.workerQualificationId??null)===(data.workerQualificationId??null)&&
        (saved.data.serviceType??null)===(data.serviceType??null));
      setDay(data.date);setAgendaRange('day');setAgendaMode('ordinary');setAgendaStaff('');setAgendaPet('');setAgendaSearch('');
      setBookingWorker('');setBookingRoom('');setBookingRequest(null);setRepeatSource(null);setProfileBookingSource(null);setAdding(null);
    } catch { /* Keep the draft. */ }
  }
  async function checkInFromWorkday(row:Row){
    const current=store.records.find(record=>record.id===row.id);
    if(!user||!canWrite||!ready||store.refreshRequired||store.error||editingVisible||adding||guide||editingProfile||
      getActiveTenantId()!==tenantId||!exactBookedVisit(row,current,tenantId)||
      !canRecordWorkdayArrival(current,store.records,tenantId,user.id))return;
    try {
      await store.update(current,{status:'arrived'},saved=>confirmsPetVisitTransition(current,'arrived',{},saved)&&
        saved.data.actualArrivalWorkerId===user.id&&typeof saved.data.actualArrivedAt==='string'&&
        Number.isFinite(Date.parse(saved.data.actualArrivedAt)));
    }catch{/* Shared store requires refresh after an uncertain receipt; never retry automatically. */}
  }

  async function changeVisit(row: Row, status: 'arrived'|'no_show') {
    const current=store.records.find(record=>record.id===row.id);
    if(!canWrite||!ready||store.refreshRequired||store.error||editingVisible||getActiveTenantId()!==tenantId||
      !current||!exactBookedVisit(row,current,tenantId)||(status==='no_show'&&current.data.workerQualificationId&&!store.canManage))return;
    try {
      await store.update(current,{status},saved=>confirmsPetVisitTransition(current,status,{},saved));
      if(status==='no_show')setShowRecorded(true);
      setEditing(previous=>previous?.id===row.id?null:previous);
    } catch { /* Refresh and review the exact agenda after an ambiguous receipt. */ }
  }
  async function confirmCancellation(row:Row){
    const current=store.records.find(record=>record.id===row.id);
    if(!canWrite||!ready||store.refreshRequired||store.error||getActiveTenantId()!==tenantId||
      visibleEdit?.kind!=='cancel'||visibleEdit.id!==row.id||visibleEdit.version!==row.version||
      current?.tenantId!==tenantId||current.kind!=='service_booking'||current.version!==row.version||
      current.status!=='booked'||(current.data.workerQualificationId&&!store.canManage))return;
    try{
      await store.update(current,{status:'cancelled'},saved=>saved.id===current.id&&
        saved.tenantId===tenantId&&saved.kind==='service_booking'&&saved.status==='cancelled'&&
        saved.version===current.version+1&&saved.data.petId===current.data.petId&&saved.data.date===current.data.date&&
        saved.data.startTime===current.data.startTime&&saved.data.visitSeriesId===current.data.visitSeriesId);
      setShowRecorded(true);setEditing(previous=>previous?.kind==='cancel'&&previous.id===row.id?null:previous);
      requestAnimationFrame(()=>{if(getActiveTenantId()===tenantId)document.getElementById('pet-agenda-booking-'+row.id)?.focus();});
    }catch{/* The shared store reports the error and requires a refresh after an ambiguous receipt. */}
  }
  async function moveVisit(event: FormEvent<HTMLFormElement>, row: Row) {
    const f = fields(event);
    const current=store.records.find(record=>record.id===row.id);
    if(!canWrite||!ready||store.refreshRequired||store.error||getActiveTenantId()!==tenantId||
      visibleEdit?.kind!=='move'||visibleEdit.id!==row.id||visibleEdit.version!==row.version||
      !current||!exactBookedVisit(row,current,tenantId)||(current.data.workerQualificationId&&!store.canManage))return;
    const workerId=get(f,'workerReplacement'),roomId=get(f,'roomReplacement');
    const replacement=workerChoices.find(worker=>worker.id===workerId&&worker.tenantId===tenantId);
    const room=roomChoices.find(room=>room.id===roomId&&room.tenantId===tenantId);
    if((workerId&&(!replacement||!store.canManage))||(roomId&&!room))return;
    const changes={...(replacement?{staff:replacement.title,workerQualificationId:replacement.id}:{}),
      ...(room?{location:s(room,'roomLabel'),roomId:room.id}:{}),
      date:get(f,'date'),startTime:get(f,'start'),duration:Number(get(f,'duration'))};
    try {
      await store.update(current,{data:{...current.data,...changes}},saved=>confirmsPetVisitTransition(current,'booked',changes,saved));
      setDay(changes.date);setAgendaRange('day');setAgendaMode('ordinary');setAgendaStaff('');setAgendaPet('');setAgendaSearch('');
      setEditing(previous=>previous?.kind==='move'&&previous.id===row.id?null:previous);
      requestAnimationFrame(()=>{if(getActiveTenantId()===tenantId)document.getElementById('pet-agenda-booking-'+row.id)?.focus();});
    } catch { /* Preserve draft and require an exact fresh agenda. */ }
  }
  async function complete(event: FormEvent<HTMLFormElement>, row: Row) {
    const f = fields(event);
    const current=store.records.find(record=>record.id===row.id);
    if(!canWrite||!ready||store.refreshRequired||store.error||getActiveTenantId()!==tenantId||
      current?.tenantId!==tenantId||current.kind!=='service_booking'||current.version!==row.version||current.status!=='arrived')return;
    if(get(f,'trainingTrialSourceId')&&(!get(f,'trainingGoalId')||!store.records.some(g=>g.tenantId===tenantId&&g.kind==='training_goal'&&g.status==='working'&&g.id===get(f,'trainingGoalId')&&g.version===Number(get(f,'trainingTrialGoalVersion'))&&g.data.petId===current.data.petId)))return;
    if(!await careDraft.checkBeforeSubmit(current))return;
    if(getActiveTenantId()!==tenantId)return;
    const entered={...careChecklistSubmission(f),...petReturnSubmission(f),followUp:get(f,'followUp'),ownerHomework:get(f,'ownerHomework'),
      ...(f.has('includeReport')?{careOutcome:get(f,'careOutcome'),ownerSummary:get(f,'ownerSummary'),
        ...(get(f,'homeworkEditionId')?{homeworkEditionId:get(f,'homeworkEditionId')}:{})}:{}),
      ...(get(f,'trainingGoalId')?{trainingGoalId:get(f,'trainingGoalId'),observedAttempts:Number(get(f,'observedAttempts')),
        observedSuccesses:Number(get(f,'observedSuccesses')),...(get(f,'trainingTrialSourceId')?{trainingTrialSourceId:get(f,'trainingTrialSourceId'),trainingTrialGoalVersion:Number(get(f,'trainingTrialGoalVersion'))}:{}),shareProgress:f.has('includeReport')&&f.has('shareProgress')}:{})};
    try {
      await store.update(current,{status:'completed',data:{...current.data,...entered}},
        saved=>confirmsPetCompletion(current,entered,saved));
      careDraft.clearAfterCompletion(current);
      setShowRecorded(true);setEditing(null);
    } catch { /* Preserve the draft and require a fresh agenda after an uncertain receipt. */ }
  }

  return <section aria-label="Pet Service Operations" style={css.shell}>
    <style>{`.pet-desk-banner{display:grid;grid-template-columns:72px minmax(0,1fr);gap:12px;align-items:center;padding:14px;border:1px solid ${semantic.border};border-radius:12px;background:${semantic.bgPanel}}.pet-desk-banner img{width:72px;height:72px;object-fit:cover;border-radius:12px}.pet-desk-banner h2{margin:2px 0;font-size:20px;line-height:1.25}.pet-desk-banner p{margin:0;color:${semantic.textMuted};font-size:13px;line-height:1.45}.pet-desk-nav{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:8px}.pet-desk-nav button,.pet-desk-actions button{min-height:44px;max-width:100%;white-space:normal}.pet-desk-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.pet-desk-actions button{display:inline-flex;align-items:center;gap:7px}.pet-focus-target{min-width:0;scroll-margin-top:16px}.pet-focus-target:focus{outline:2px solid ${semantic.accent};outline-offset:3px}.pet-agenda-heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.pet-agenda-heading svg{color:${semantic.accent};flex-shrink:0}.pet-day-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid ${semantic.border}}.pet-visit-heading{display:flex;align-items:start;justify-content:space-between;gap:8px;flex-wrap:wrap;overflow-wrap:anywhere}.pet-visit-heading strong{font-size:16px;line-height:1.35}.pet-visit-time{display:flex;align-items:center;gap:6px;color:${semantic.textMuted};font-size:12px}.pet-visit-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.pet-visit-actions button{min-height:44px;max-width:100%;white-space:normal}.pet-status-pill{display:inline-flex;align-items:center;gap:5px;border:1px solid currentColor;border-radius:7px;padding:4px 8px;font-size:12px;font-weight:700}.pet-status-pill:before{content:'';background:currentColor;width:7px;height:7px;border-radius:50%;flex-shrink:0}.pet-profile-status{font-size:12px;color:${semantic.textMuted};font-weight:650}@media(max-width:600px){.pet-desk-banner{grid-template-columns:56px minmax(0,1fr);padding:10px}.pet-desk-banner img{width:56px;height:56px}.pet-desk-banner h2{font-size:17px}.pet-desk-nav button{flex:1 1 auto}.pet-desk-nav button svg,.pet-desk-actions button svg{flex-shrink:0}.pet-visit-actions button{flex:1 1 auto}}`}</style>
    <header className="pet-desk-banner" aria-label="Daily service desk"><img src="/app-brand/pet-service-manager-thumbnail.webp" alt="" width={72} height={72}/><div><small style={css.quiet}>Pet Service · Daily operations</small><h2>{store.canManage?'Plan the day. Keep care moving.':'Your service day, clearly organized.'}</h2><p>{store.canManage?'Book appointments, review staff and rooms, and follow up on recorded service work.':'See your assigned visits, prepare for arrival, and record completed care.'}</p></div>
      <nav className="pet-desk-nav" aria-label="Service desk sections"><button type="button" style={deskButton} onClick={()=>focusServiceSection('pet-desk-agenda',tenantId)}><CalendarDays size={16}/> Visit agenda</button><button type="button" style={deskButton} onClick={()=>focusServiceSection('pet-desk-households',tenantId)}><PawPrint size={16}/> Households &amp; pets</button>{store.canManage&&<button type="button" style={deskButton} onClick={()=>focusServiceSection('pet-desk-intake',tenantId,true)}><ClipboardList size={16}/> Intake &amp; waivers</button>}<button type="button" style={deskButton} onClick={()=>focusServiceSection('pet-desk-tools',tenantId)}><Settings2 size={16}/> Service tools</button></nav>
    </header>
    {canWrite&&<PetPrivateMediaStaff key={'private-media:'+tenantId} tenantId={tenantId} manager={store.canManage} records={store.records} ready={ready&&!store.refreshRequired&&!store.error}/>}
    <PetDelegatedDesk key={'delegated:'+tenantId} tenantId={tenantId} manager={store.canManage} canWrite={canWrite} ready={ready&&!store.refreshRequired&&!store.error} records={store.records} reload={store.reload}/>
    <div className="pet-desk-actions">
      {canWrite && (profiles.length>0?<button style={buttonStyles.primary} type="button" disabled={!ready||editingVisible} aria-expanded={adding === 'visit'}
        onClick={()=>{clearGuide();if(adding==='visit')setAdding(null);else prepareBooking(defaultBookingPet(eligibleBookingPets,''));}}><Plus size={16} aria-hidden="true"/> Book service</button>:
        <button ref={setupButton} style={{...buttonStyles.primary,minHeight:44}} type="button" disabled={!setupReady||!!guide}
          onClick={startFirstVisit}><Plus size={16} aria-hidden="true"/> Set up first visit</button>)}
      <button style={deskButton} disabled={!ready} type="button" onClick={()=>{if(guide)cancelGuide();store.reload();}}><RefreshCw size={16} aria-hidden="true"/> Refresh</button>
      {canWrite&&guide&&<button style={deskButton} type="button" disabled={store.working} onClick={cancelGuide}>Cancel first-visit setup</button>}
      {canWrite && profiles.length === 0 && !store.loading && <p style={css.quiet}>Start with a household and its pet. No appointment is booked until you save it.</p>}
    </div>
    {canWrite&&guide?.step==='choose-household'&&<section style={css.panel} aria-label="Choose a household for first-visit setup">
      <Field label="Household for first pet"><select ref={guidedHouseholdSelect} value="" style={css.input} disabled={!setupReady}
        onChange={event=>beginFirstPet(event.currentTarget.value)}>
        <option value="" disabled>Choose the exact household</option>
        {activeHouseholds.map(row=><option key={row.id} value={row.id}>{row.title}
          {activeHouseholds.filter(other=>other.title===row.title).length>1?' · '+row.id.slice(-6):''}</option>)}
      </select></Field>
    </section>}
    {firstVisitError&&<p role="alert">{firstVisitError}</p>}
    {pinnedHouseholdMissing&&<p role="alert">The selected household is no longer available. Cancel first-visit setup and refresh before adding a pet.</p>}
    {(store.error || store.mutationError) && <p role="alert">{store.error || store.mutationError}</p>}{store.loading && <p role="status">Loading the service agenda…</p>}

    {canWrite && adding === 'visit' && <form style={css.panel} onSubmit={book} aria-label="Book service">
      {currentProfileBooking&&<section aria-label="Exact current pet booking draft" style={css.day}>
        <strong>New appointment for {bookingPet?.label??'Current pet needs review'}</strong>
        <p style={css.quiet}>The active pet and household are fixed to the selected profile. Enter new service terms; no previous private notes, contact details, package, or payment are copied.</p>
        {profileBookingMismatch&&<p role="alert">The pet or household changed. Cancel and reopen from its current profile before saving.</p>}
      </section>}
      {currentRepeat&&<section aria-label="Repeat completed service draft" style={css.day}>
        <strong>Repeat previous service: {currentRepeat.title}</strong><p style={css.quiet}>Previous completed visit {currentRepeat.date}. Only the current pet, service category, service label and planned duration are prefilled. Choose a new date/time, staff, location and instructions. No old package, payment, report or private handoff is copied.</p>
        {repeatMismatch&&<p role="status">The original appointment or pet selection changed. Review it again or continue as an ordinary new booking.</p>}
        <button type="button" style={buttonStyles.secondary} onClick={()=>setRepeatSource(null)}>Continue as ordinary new booking</button>
      </section>}

      <h2 style={{ margin: 0 }}>New visit</h2>
      {currentBookingRequest&&<section aria-label="Reviewed household request draft" style={css.panel}>
        <p>Linked draft review: {currentBookingRequest.reviewId} · Request: {currentBookingRequest.requestId}</p>
        <p>Only a preference was reviewed. Check eligibility, staff and room availability, and save through the ordinary booking workflow. This draft receipt is not a booked appointment or payment.</p>
        {requestDraftChanged&&<p role="alert">The requested pet, service or preferred date/time changed. Cancel this linked draft; create a separate ordinary booking if the household approves an alternative.</p>}
        {requestCheckError&&<p role="alert">{requestCheckError}</p>}
      </section>}
      <div role="group" aria-label="Quick visit category" style={css.row}>
        {Object.entries(petVisitServices).map(([category,label])=><button key={category} type="button"
          aria-pressed={bookingService===category} disabled={!bookingShortcutsReady}
          style={{...(bookingService===category?buttonStyles.primary:buttonStyles.secondary),minHeight:44}}
          onClick={()=>chooseBookingCategory(category,label)}>{label}</button>)}
      </div>
      <div role="group" aria-label="Calendar shortcuts" style={css.row}>
        {[[0,'Agenda day'],[1,'Next day'],[7,'Next week']].map(([offset,label])=>{
          const date=bookingDayOffset(day,Number(offset));
          return <button key={offset} type="button" aria-pressed={!!date&&bookingDate===date}
            disabled={!bookingShortcutsReady||!date} style={{...buttonStyles.secondary,minHeight:44}}
            onClick={()=>{if(date)chooseBookingDate(date);}}>{label}</button>;
        })}
      </div>
      <div style={css.fields}>
        {currentProfileBooking?<input type="hidden" name="pet" value={bookingPet?.id??''}/>:<>
        <Field label="Find pet or household"><input type="search" value={bookingTenant===tenantId?bookingPetSearch:''} maxLength={120} disabled={!bookingShortcutsReady||bookingTenant!==tenantId} style={{...css.input,minHeight:44}} placeholder="Pet name, household or species" onChange={event=>setBookingPetSearch(event.target.value)}/></Field>
        <Field label="Pet and household"><select aria-label="Pet and household" name="pet" value={bookingPet?.id ?? ''} disabled={!bookingShortcutsReady||bookingTenant!==tenantId} onChange={e=>{const choice=eligibleBookingPets.find(choice=>choice.id===e.target.value);if(!choice)return;setBookingPetId(choice.id);setBookingHousehold(choice.householdId);setBookingPackage('');}} required style={{...css.input,minHeight:44}}><option value="" disabled>Pick a pet</option>{filteredBookingPets.map(choice=>
          <option value={choice.id} key={choice.id}>{choice.label}</option>)}</select></Field>
        </>}
        {bookingTenant!==tenantId?<p role="status" style={css.quiet}>The workspace changed. Cancel and open a new booking.</p>:bookingPetId&&!bookingPet?<p role="status" style={css.quiet}>The selected pet or household changed or is no longer active. Choose the intended active pet before saving.</p>:!filteredBookingPets.length?<p style={css.quiet}>No active pets match this search.</p>:null}
        <Field label="Visit service category"><select name="serviceType" value={bookingService} style={css.input} disabled={!bookingShortcutsReady} onChange={event=>chooseBookingCategory(event.target.value)}>
          <option value="">Other or unclassified</option>{Object.entries(petVisitServices).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></Field>
        {currentProfileBooking?<><input type="hidden" name="packageId" value=""/><p>This profile booking has no attached package or credit.</p></>:currentRepeat?<><input type="hidden" name="packageId" value=""/><p>No previous package or credit is carried forward.</p></>:currentBookingRequest?<><input type="hidden" name="packageId" value=""/><p>No package, credit or payment is attached to this requested appointment.</p></>:<VisitPackagePicker usable={usablePackages} bookings={bookings} adjustments={packageAdjustments} manager={store.canManage}
          value={bookingPackage} onChange={setBookingPackage}/>}
        <Field label="Service"><input ref={bookingServiceInput} name="service" required minLength={2} maxLength={160} style={css.input} defaultValue={currentRepeat?.title??(currentBookingRequest?petVisitServices[currentBookingRequest.serviceType]:'')} placeholder="Private training lesson" /></Field>
        <Field label="Visit date"><input name="date" type="date" value={bookingDate} disabled={!bookingShortcutsReady} onChange={event=>chooseBookingDate(event.target.value)} required style={css.input} /></Field>
        <Field label="Local start time"><input name="start" type="time" value={bookingStart} onChange={event=>setBookingStart(event.target.value)} required style={css.input} /></Field>
        <Field label="Duration in minutes"><input name="duration" type="number" min={5} max={480} step={1} value={bookingDuration} onChange={event=>setBookingDuration(event.target.value)} required style={css.input} /></Field>
        {store.canManage&&(workerChoices.length>0||bookingWorker)&&<Field label="Qualified account"><select value={bookingWorker} onChange={event=>setBookingWorker(event.target.value)} style={css.input}>
          <option value="">Use a legacy named worker</option>
          {bookingWorker&&!selectedWorker&&<option value={bookingWorker} disabled>Previously selected worker unavailable</option>}
          {workerChoices.map(worker=><option key={worker.id} value={worker.id}>{worker.title} · through {s(worker,'validThrough')}</option>)}
        </select></Field>}
        {!selectedWorker&&<Field label="Assigned staff member"><input name="staff" required maxLength={100} style={css.input} /></Field>}
        {(roomChoices.length>0||bookingRoom)&&<Field label="Reserve room"><select value={bookingRoom} style={css.input} onChange={event=>setBookingRoom(event.target.value)}>
          <option value="">Use an external location</option>
          {bookingRoom&&!selectedRoom&&<option value={bookingRoom} disabled>Previously selected room unavailable</option>}
          {roomChoices.map(room=><option key={room.id} value={room.id}>{s(room,'roomLabel')}</option>)}
        </select></Field>}
        {!selectedRoom&&<Field label="Service location"><input name="location" required maxLength={140} style={css.input} /></Field>}
      </div>
      <div role="group" aria-label="Quick visit duration" style={css.row}>
        {[15,30,45,60,90].map(minutes=><button key={minutes} type="button" aria-pressed={Number(bookingDuration)===minutes}
          disabled={!bookingShortcutsReady} style={{...buttonStyles.secondary,minHeight:44}}
          onClick={()=>setBookingDuration(String(minutes))}>{minutes} min</button>)}
      </div>
      {plannedEnd&&<p style={css.quiet}>Planned end: {plannedEnd.time}{plannedEnd.nextDay?' (next day)':''}. Confirm availability separately.</p>}
      <Field label="Service handoff (optional)"><textarea name="instruction" maxLength={600} style={css.input} /></Field>
      <p style={css.quiet}>The agenda checks saved visits for conflicts with the same pet or named staff member. Confirm staff availability separately. If you select a package, booking reserves one credit and completion uses it. No notification is sent.</p>
      {store.refreshRequired&&<p role="status">Refresh and check the agenda for this visit before attempting another save. Your draft is still here.</p>}
      {bookingChoiceChanged&&!store.loading&&
        <p role="status">A selected worker, room or package is no longer available. Review the selection before saving.</p>}
      <div style={css.row}><button style={buttonStyles.primary} disabled={requestCheckBusy||requestDraftChanged||repeatMismatch||profileBookingMismatch||!ready||editingVisible||store.refreshRequired||!!store.error||
        !bookingPet||bookingChoiceChanged}>{currentBookingRequest?'Save linked appointment':'Save appointment'}</button><button style={buttonStyles.secondary} type="button" onClick={() => setAdding(null)}>Cancel</button></div>
    </form>}

    <div style={css.grid}>
      <section id="pet-desk-agenda" tabIndex={-1} className="pet-focus-target" style={css.panel} aria-label="Visit agenda">
        <header className="pet-agenda-heading"><CalendarDays size={21} aria-hidden="true"/><h2 style={{margin:0,flex:1}}>Visit agenda</h2><span style={css.badge}>{day}</span></header>
        <p style={css.quiet}>Review the selected date and existing visit records. Change filters below without discarding an open visit form.</p>
        {canWrite&&store.canManage&&<PetReportFollowupQueue tenantId={tenantId} ready={ready&&!store.refreshRequired&&!store.error&&!editingVisible&&!adding&&!guide&&!editingProfile}/>}
        {canWrite&&<PetWorkdayOverview key={tenantId+':'+(user?.id??'')} tenantId={tenantId} date={day} records={store.records} manager={store.canManage} ready={ready&&!store.refreshRequired&&!store.error} blocked={editingVisible||!!adding||!!guide||!!editingProfile} exceptionRevision={exceptionRevision} onOpen={openWorkdayVisit} onCheckIn={checkInFromWorkday}/>}
        <div style={css.fields}>
          <Field label="Find a visit"><input type="search" style={{...css.input,minHeight:44}} value={agendaSearch}
            maxLength={120} placeholder="Service, pet or household" disabled={editingVisible}
            onChange={event => setAgendaSearch(event.target.value)} /></Field>
          <Field label="Agenda date"><input ref={agendaDateInput} style={css.input} type="date" value={day} disabled={editingVisible} onChange={event => { if (event.target.value) setDay(event.target.value); setAgendaRange('day'); }} /></Field>
          {(bookings.length > 0 || selectedStaff) && <Field label="Assigned staff filter"><select style={css.input} value={selectedStaff} disabled={editingVisible} onChange={event => setAgendaStaff(event.target.value)}>
            <option value="">All staff</option>
            <option value={noLinkedStaffFilter}>No linked staff account</option>
            {staffFilterUnavailable && <option value={selectedStaff} disabled>Previously selected staff (no visits)</option>}
            {staffOptions.map(({key,label}) => <option key={key} value={key}>{label}</option>)}
          </select></Field>}
          {(agendaPetOptions.length > 0 || petFilterUnavailable) && <Field label="Pet filter"><select style={{...css.input,minHeight:44}} value={agendaPet} disabled={editingVisible} onChange={event => setAgendaPet(event.target.value)}>
            <option value="">All pets</option>
            {petFilterUnavailable && <option value={agendaPet} disabled>Previously selected pet (no visits)</option>}
            {agendaPetOptions.map(({id,label}) => <option key={id} value={id}>{label}</option>)}
          </select></Field>}
        </div>
        <div style={css.row}>
          <button type="button" style={buttonStyles.secondary} aria-pressed={showAllDays} disabled={editingVisible} onClick={() => setAgendaRange(showAllDays ? 'day' : 'all')}>{showAllDays ? 'All dates shown' : 'Show all dates'}</button>
          <button type="button" style={buttonStyles.secondary} aria-pressed={agendaRange === 'week'} disabled={editingVisible} onClick={() => setAgendaRange(agendaRange === 'week' ? 'day' : 'week')}>Show 7 days</button>
          <button type="button" style={buttonStyles.secondary} disabled={editingVisible} onClick={()=>jumpAgendaDate(localDate())}>Today</button>
          {agendaRange==='day'&&previousBookedDay&&<button type="button" style={buttonStyles.secondary} disabled={editingVisible} onClick={()=>jumpAgendaDate(previousBookedDay)}>Previous {flagsOnly?'care-flag':finishingOnly?'check-in':'booked'} day: {previousBookedDay}</button>}
          {agendaRange==='day'&&nextBookedDay&&<button type="button" style={buttonStyles.secondary} disabled={editingVisible} onClick={()=>jumpAgendaDate(nextBookedDay)}>Next {flagsOnly?'care-flag':finishingOnly?'check-in':'booked'} day: {nextBookedDay}</button>}
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} aria-pressed={finishingOnly} disabled={editingVisible}
            onClick={()=>setAgendaMode(value=>value==='checkins'?'ordinary':'checkins')}>Show check-ins to finish</button>
          <button type="button" style={{...buttonStyles.secondary,minHeight:44}} aria-pressed={flagsOnly} disabled={editingVisible}
            onClick={()=>setAgendaMode(value=>value==='flags'?'ordinary':'flags')}>Show recorded care flags</button>
          <button type="button" style={buttonStyles.secondary} aria-pressed={showRecorded&&agendaMode==='ordinary'} disabled={agendaMode!=='ordinary'||editingVisible} onClick={() => setShowRecorded(value => !value)}>{showRecorded ? 'Records included' : 'Include completed and cancelled'}</button>
        </div>
        {flagsOnly&&<p role="status" style={css.quiet}>{agenda.length} displayed {agenda.length===1?'visit':'visits'} with recorded care flags. These original observations do not establish an open or resolved handoff. Check the exact visit handoff separately.</p>}
        {editingVisible&&<p style={css.quiet}>Save or cancel the open visit form before changing the agenda or opening another visit.</p>}
        {(weekDates.length > 0 || onlyUnlinkedStaff) && <p role="status" style={css.quiet}>
          {weekDates.length > 0 && <>Showing {weekDates[0]} through {weekDates.at(-1)}{onlyUnlinkedStaff ? '. ' : ''}</>}
          {onlyUnlinkedStaff && 'Name-only, unverified and unassigned visits are shown. This does not confirm staffing.'}
        </p>}
        {!store.loading && days.length === 0 && <p style={css.quiet}>No appointments match these agenda filters.</p>}
        {canWrite&&!store.canManage&&!editingVisible&&<PetMyMileageDay key={'my-mileage:'+tenantId+':'+day} tenantId={tenantId} defaultDay={day} ready={ready&&!store.refreshRequired&&!store.error}/>}
        {canWrite&&!store.canManage&&!editingVisible&&agendaRange==='day'&&agendaMode==='ordinary'&&(()=>{const dayHandoffs=agenda.filter(row=>row.data.date===day&&row.status==='booked'&&typeof row.data.workerQualificationId==='string'&&typeof row.data.instruction==='string'&&row.data.instruction.trim());return <PetDailyHandoff key={JSON.stringify([tenantId,day,dayHandoffs.map(v=>[v.id,v.version])])} tenantId={tenantId} date={day} visits={dayHandoffs} ready={ready&&!store.refreshRequired}/>;})()}
        {days.map(date => <div style={css.day} key={date}><header className="pet-day-heading"><h3 style={{margin:0}}>{date}</h3><span style={css.quiet}>{agenda.filter(row=>row.data.date===date).length} displayed visits</span></header>
          {agenda.filter(row => row.data.date === date).map(row => {
            const profile = profiles.find(profile => profile.id === row.data.petId);
            const parent = households.find(h => h.id === profile?.data.householdId);
            const managedRoom=store.records.find(r=>r.tenantId===tenantId&&r.kind==='pet_room'&&r.id===row.data.roomId);
            const staffEvidence=staffKey(row);
            const staffStatus=staffEvidence.startsWith('account:')?'Linked staff record':staffEvidence.startsWith('name:')?'Name only':staffEvidence?'Assignment unverified':'Unassigned';
            const cancelling=visibleEdit?.kind==='cancel'&&visibleEdit.id===row.id;
            const cancellationStale=cancelling&&(visibleEdit.version!==row.version||row.status!=='booked');
            const openCancellationId='pet-cancellation-review-'+row.id;
            return <article key={row.id} id={'pet-agenda-booking-'+row.id} tabIndex={-1} style={{...css.appointment,borderInlineStart:'4px solid '+visitTone(row.status),minWidth:0}} aria-label={row.title}>
              <div className="pet-visit-heading"><div><strong>{s(row,'startTime')} · {row.title}</strong><div className="pet-visit-time"><Clock3 size={14} aria-hidden="true"/> {s(row,'duration')} min planned</div></div><span className="pet-status-pill" style={{color:visitTone(row.status)}}>{visitState[row.status]??row.status.replaceAll('_',' ')}</span></div>
              <section style={css.metadata} aria-label="Recorded appointment details"><VisitInfo icon={PawPrint} label="Pet & household">{profile?.title??'Pet unavailable'}{parent?' · '+parent.title:''}</VisitInfo><VisitInfo icon={UserRound} label="Recorded staff">{agendaStaffLabels.get(staffEvidence)??'Unassigned staff'}<div style={css.quiet}>{staffStatus}</div></VisitInfo><VisitInfo icon={MapPin} label="Recorded room / location">{s(row,'location')||'Location not recorded'}{row.data.roomId&&<div style={css.quiet}>{managedRoom?'Managed room · '+s(managedRoom,'roomLabel'):'Managed room link not verified'}</div>}</VisitInfo></section>
              {row.data.packageId&&packages.filter(p=>p.id===row.data.packageId).map(p=><span key={p.id} style={css.badge}>{p.title} · Credit {creditState(p,row)}</span>)}
              {row.data.visitSeriesId&&<p style={css.quiet}>Weekly series occurrence · originally {row.data.seriesOriginalDate}</p>}
              {row.data.workerQualificationId && <p style={css.quiet}>Only the qualified assigned account can check in and complete this visit.</p>}
              {canWrite && row.status === 'booked' && <div className="pet-visit-actions">
                <button type="button" disabled={!ready||editingVisible||store.refreshRequired||!!store.error} style={buttonStyles.primary} onClick={() => void changeVisit(row, 'arrived')}>Check in</button>
                {store.canManage&&<button type="button" disabled={!ready||store.refreshRequired} style={buttonStyles.secondary}
                  onClick={()=>inspectEligibility({id:row.id,version:row.version,date:s(row,'date')})}>Review this visit’s eligibility</button>}
                {store.canManage&&profile?.status==='active'&&parent?.status==='active'&&profile.tenantId===tenantId&&parent.tenantId===tenantId&&row.tenantId===tenantId&&<button type="button" disabled={!ready||editingVisible||!!adding||!!guide||!!editingProfile||store.refreshRequired||!!store.error} style={buttonStyles.secondary} onClick={()=>{
                  if(!ready||editingVisible||adding||guide||editingProfile||!store.canManage||getActiveTenantId()!==tenantId)return;
                  staffRequestDesk.current?.openVisitRequest({tenantId,visitId:row.id,visitVersion:row.version,petId:profile.id,petVersion:profile.version,householdId:parent.id,householdVersion:parent.version});
                }}>Record verified request for this visit</button>}
                {store.canManage&&profile?.status==='active'&&parent?.status==='active'&&profile.tenantId===tenantId&&parent.tenantId===tenantId&&row.tenantId===tenantId&&store.records.some(record=>record.tenantId===tenantId&&record.kind==='reminder_template'&&record.status==='approved')&&<button type="button" disabled={!ready||editingVisible||!!adding||!!guide||!!editingProfile||store.refreshRequired||!!store.error} style={buttonStyles.secondary} onClick={()=>{
                  if(!ready||editingVisible||adding||guide||editingProfile||!store.canManage||getActiveTenantId()!==tenantId)return;
                  reminderDesk.current?.openVisitReview({tenantId,visitId:row.id,visitVersion:row.version,petId:profile.id,petVersion:profile.version,householdId:parent.id,householdVersion:parent.version});
                }}>Review no-send reminder for this visit</button>}
                {(!row.data.workerQualificationId||store.canManage)&&<>
                <button type="button" disabled={!ready||editingVisible||store.refreshRequired||!!store.error} style={buttonStyles.secondary} onClick={() => setEditing({ id: row.id, kind: 'move',tenantId,version:row.version })}>Reschedule</button>
                <button type="button" disabled={!ready||editingVisible||store.refreshRequired||!!store.error} style={buttonStyles.secondary} onClick={() => { if (window.confirm('Record this visit as a no-show?' + (row.data.packageId ? (packages.find(p=>p.id===row.data.packageId)?.data.noShowPolicy==='consume'?' This uses one package credit.':' This releases the reserved credit.') : ''))) void changeVisit(row, 'no_show'); }}>No-show</button>
                <button type="button" disabled={!ready||editingVisible||store.refreshRequired} style={buttonStyles.secondary}
                  aria-expanded={cancelling} aria-controls={cancelling?openCancellationId:undefined} onClick={()=>{
                    setEditing({id:row.id,kind:'cancel',tenantId,version:row.version});
                    requestAnimationFrame(()=>{if(getActiveTenantId()===tenantId)document.getElementById(openCancellationId)?.focus();});
                  }}>Cancel visit</button>
                </>}
              </div>}
              {canWrite && row.status === 'arrived' && <div className="pet-visit-actions">
                <button type="button" disabled={!ready||editingVisible} style={buttonStyles.primary} onClick={() => setEditing({ id: row.id, kind: 'complete' })}>Record completion</button>
                {careDraft.trusted(row)&&!(editing?.id===row.id&&editing.kind==='complete')&&
                  <button type="button" disabled={!ready||editingVisible||store.refreshRequired||careDraft.checking} style={buttonStyles.secondary}
                    onClick={()=>{setEditing({id:row.id,kind:'complete'});void careDraft.restart(row);}}>Check for a saved checklist</button>}
              </div>}
              {canWrite&&store.canManage&&row.status==='booked'&&typeof row.data.workerQualificationId==='string'&&
                <PetDispatchFromVisit key={tenantId+':manager-dispatch:'+row.id+':'+row.version} row={row} store={store} ready={ready}/>}
              {canWrite&&row.status==='booked'&&workerChoices.some(q=>q.tenantId===tenantId&&q.id===row.data.workerQualificationId&&q.data.workerId===user?.id)&&
                <PetWorkerDispatch key={tenantId+':worker-dispatch:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} visitVersion={row.version} ready={ready&&!store.refreshRequired}/>}
              {row.data.instruction && <p style={css.quiet}>Service handoff: {s(row, 'instruction')}</p>}
              {canWrite&&row.status==='booked'&&typeof row.data.workerQualificationId==='string'&&
                typeof row.data.instruction==='string'&&row.data.instruction.trim()&&
                <PetBookedHandoff key={tenantId+':booked-handoff:'+row.id+':'+row.version} tenantId={tenantId} id={row.id}
                  version={row.version} ready={ready&&!store.refreshRequired}/>}
              {canWrite&&row.status==='booked'&&typeof row.data.workerQualificationId==='string'&&<PetArrivalException key={tenantId+':arrival-exception:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} visitVersion={row.version} ready={ready&&!store.refreshRequired} onChange={()=>setExceptionRevision(v=>v+1)} mayCancel={store.canManage&&(row.data.packageId??null)===null&&row.data.visitSeriesId===undefined&&row.data.applyRequestReviewId===undefined} reload={store.reload}/>}
              {canWrite&&row.status==='booked'&&row.data.serviceType==='training'&&typeof row.data.workerQualificationId==='string'&&
                <PetTrainingFollowup key={tenantId+':training:'+row.id+':'+row.version} tenantId={tenantId} visit={row} records={store.records} manager={store.canManage} ready={ready&&!store.refreshRequired}/>}
              {canWrite&&row.status==='completed'&&row.data.serviceType==='training'&&typeof row.data.workerQualificationId==='string'&&
                <PetTrainingOutcome key={tenantId+':training-outcome:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} visitVersion={row.version} date={s(row,'date')} ready={ready&&!store.refreshRequired}/>}
              {canWrite&&row.status==='completed'&&row.data.serviceType==='training'&&typeof row.data.workerQualificationId==='string'&&<PetPracticeProposal key={tenantId+':practice-proposal:'+row.id+':'+row.version} tenantId={tenantId} visit={row} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
              {profile?.data.handling && <p style={css.quiet}>Handling: {s(profile, 'handling')}</p>}
              {row.data.followUp && <p style={css.quiet}>Staff follow-up: {s(row, 'followUp')}</p>}
              {canWrite&&row.status==='completed'&&row.data.returnRecordedAt&&<PetRecordedReturn data={row.data}/>}
              {canWrite&&row.status==='completed'&&petReturnConcern(row.data)&&<PetReturnFollowthrough key={tenantId+':return-followthrough:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} version={row.version} mask={['returnPet','returnEntry','returnEquipment'].reduce((m,k,i)=>m|(row.data[k]==='not_verified'?1<<i:0),0)} ready={ready&&!store.refreshRequired&&!store.error}/>}
              {canWrite&&row.status==='completed'&&row.data.workerQualificationId&&typeof row.data.actualArrivedAt==='string'&&typeof row.data.actualCompletedAt==='string'&&<PetVisitTimeDispute key={tenantId+':time-dispute:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} version={row.version} opened={row.data.actualArrivedAt} closed={row.data.actualCompletedAt} ready={ready&&!store.refreshRequired&&!store.error}/>}
              {canWrite&&row.status==='completed'&&row.data.workerQualificationId&&row.data.actualArrivedAt&&row.data.actualCompletedAt&&<PetVisitMileage key={tenantId+':mileage:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} visitVersion={row.version} ready={ready&&!store.refreshRequired}/>}
              {canWrite&&row.status==='completed'&&row.data.workerQualificationId&&typeof row.data.ownerSummary==='string'&&row.data.ownerSummary.trim()&&
                <PetStaffSummaryRevision key={tenantId+':summary:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} visitVersion={row.version} ready={ready&&!store.refreshRequired}/>}
              {canWrite&&row.status==='completed'&&row.data.careRecordedAt&&row.data.workerQualificationId&&
                <PetCareCorrection key={tenantId+':care-correction:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} version={row.version}
                  ready={ready&&!store.refreshRequired}/>}
              {canWrite&&row.status==='completed'&&row.data.careRecordedAt&&row.data.workerQualificationId&&
                (row.data.careWater==='needs_followup'||row.data.careCondition==='needs_followup')&&
                <PetCompletedCareHandoff key={tenantId+':completed-care-handoff:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} version={row.version}
                  evidence={completedCareHandoffEvidence(row.data.date,row.data.careWater,row.data.careCondition)} ready={ready&&!store.refreshRequired}/>}
              {canWrite&&store.canManage&&row.version===2&&['cancelled','no_show'].includes(row.status)&&(row.data.packageId??null)===null&&row.data.visitSeriesId===undefined&&row.data.applyRequestReviewId===undefined&&typeof row.data.serviceType==='string'&&Object.hasOwn(petVisitServices,row.data.serviceType)&&<PetTerminalRebook key={tenantId+':terminal-rebook:'+row.id+':'+row.version} tenantId={tenantId} source={row} records={store.records} ready={ready&&!store.refreshRequired&&!store.error&&!editingVisible&&!adding&&!guide&&!editingProfile} reload={store.reload}/>}
              {canWrite&&store.canManage&&repeatableVisit(row)&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!bookingShortcutsReady||adding!==null||!!guide||!!editingProfile} onClick={()=>openRepeatVisit(row)}>Book this completed service again</button>}
              {store.canManage&&canWrite&&row.status==='completed'&&row.data.careRecordedAt&&(row.data.careWater==='needs_followup'||row.data.careCondition==='needs_followup')&&
                <PetCareFollowupVisit key={tenantId+':care-followup-visit:'+row.id+':'+row.version} tenantId={tenantId} source={row} records={store.records} ready={ready&&!store.refreshRequired&&!editingVisible&&!adding&&!guide&&!editingProfile} onOpenTarget={target=>{
                  if(!store.canManage||!ready||editingVisible||adding||guide||editingProfile||store.refreshRequired||getActiveTenantId()!==tenantId)return;
                  const exact=store.records.find(v=>v.tenantId===tenantId&&v.kind==='service_booking'&&v.id===target.id&&v.version===target.version&&v.status===target.status&&v.data.petId===row.data.petId);
                  if(!exact||!['booked','arrived','completed'].includes(exact.status))return;
                  setDay(String(exact.data.date));setAgendaRange('day');setAgendaMode('ordinary');setShowRecorded(exact.status==='completed');setAgendaStaff('');setAgendaSearch('');setAgendaPet('');setWorkdayTarget({tenantId,id:exact.id,version:exact.version,action:'visit'});
                }}/> }
              {canWrite&&cancelling&&(!row.data.workerQualificationId||store.canManage)&&
                <section id={openCancellationId} tabIndex={-1} aria-label="Review visit cancellation" style={css.day}>
                  <h4 style={{margin:0}}>Cancel this appointment?</h4>
                  <p>{profile?.title??'Pet unavailable'}{parent?' · '+parent.title:''} · {date} at {s(row,'startTime')}</p>
                  <p>The appointment stays in visit history.{row.data.visitSeriesId?' Other occurrences in the series are unchanged.':''}</p>
                  {row.data.packageId&&<p>Review the package wallet after the cancellation is recorded.</p>}
                  {(cancellationStale||store.refreshRequired||store.error)&&<p role="status">This appointment must be reopened after a fresh check before you can cancel it.</p>}
                  <div style={css.row}>
                    <button type="button" style={buttonStyles.secondary} onClick={()=>setEditing(null)} disabled={store.working}>Keep visit booked</button>
                    <button type="button" style={buttonStyles.primary} disabled={!ready||cancellationStale||store.refreshRequired||!!store.error}
                      onClick={()=>void confirmCancellation(row)}>Confirm cancellation</button>
                  </div>
                </section>}
              {canWrite&&['arrived','completed'].includes(row.status)&&row.data.workerQualificationId&&row.data.actualArrivedAt&&<PetActiveCareSupport key={tenantId+':care-support:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} version={row.version} status={row.status} ready={ready&&!store.refreshRequired&&!store.error}/>}
              {canWrite&&['arrived','completed'].includes(row.status)&&row.data.workerQualificationId&&row.data.actualArrivedAt&&<PetActiveCareTimeline key={tenantId+':care-timeline:'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} version={row.version} status={row.status} trainingVisit={row.data.serviceType==='training'} ready={ready&&!store.refreshRequired&&!store.error} allowCompletion={canOpenCareCompletion(row)} onOpenCompletion={()=>openCareCompletion(row)}/>}
              {canWrite&&row.status==='arrived'&&row.data.workerQualificationId&&row.data.actualArrivedAt&&
                <PetVisitContactReveal key={tenantId+':'+row.id+':'+row.version} tenantId={tenantId} visitId={row.id} version={row.version}
                  ready={ready&&!store.refreshRequired}/>}
              {canWrite && row.status === 'booked' && visibleEdit?.id === row.id && visibleEdit.kind === 'move' && (!row.data.workerQualificationId||store.canManage) && <form key={tenantId+':'+row.id+':'+row.version} style={css.day} aria-label="Reschedule visit" onSubmit={event => void moveVisit(event, row)}>
                <div style={css.fields}><Field label="New visit date"><input name="date" type="date" defaultValue={s(row, 'date')} required style={css.input} /></Field><Field label="New local time"><input name="start" type="time" defaultValue={s(row, 'startTime')} required style={css.input} /></Field><Field label="Minutes"><input name="duration" type="number" min={5} max={480} step={1} defaultValue={s(row, 'duration')} required style={css.input} /></Field></div>
                <PetQuickReschedule key={tenantId+':quick-reschedule:'+row.id+':'+row.version} tenantId={tenantId} original={{date:s(row,'date'),start:s(row,'startTime'),duration:Number(row.data.duration)}} ready={ready&&visibleEdit.version===row.version&&!store.refreshRequired&&!store.error}/>
                {roomChoices.length>0&&<Field label="Move visit to room"><select name="roomReplacement" style={css.input}>
                  <option value="">Keep current location</option>
                  {roomChoices.filter(room=>room.id!==row.data.roomId).map(room=><option key={room.id} value={room.id}>{s(room,'roomLabel')}</option>)}
                </select></Field>}
                {store.canManage&&roomChoices.length>0&&<PetRescheduleRoomCheck key={JSON.stringify([tenantId,row.id,row.version,roomChoices.map(room=>[room.id,room.version])])}
                  tenantId={tenantId} id={row.id} version={row.version} currentRoom={typeof row.data.roomId==='string'?row.data.roomId:undefined}
                  alternatives={roomChoices.map(room=>({id:room.id,label:s(room,'roomLabel')}))}
                  ready={ready&&!store.refreshRequired}/>}
                {store.canManage&&workerChoices.length>0&&<Field label="Replace with qualified worker"><select name="workerReplacement" style={css.input}>
                  <option value="">Keep current assignment</option>
                  {workerChoices.filter(worker=>worker.id!==row.data.workerQualificationId).map(worker=><option value={worker.id} key={worker.id}>{worker.title}</option>)}
                </select></Field>}
                {(visibleEdit.version!==row.version||store.refreshRequired||store.error)&&<p role="status">Refresh and review this appointment before saving. If the booking changed, cancel this edit and reopen it.</p>}
                <div style={css.row}><button disabled={!ready||visibleEdit.version!==row.version||store.refreshRequired||!!store.error} style={buttonStyles.primary}>Save new time</button><button style={buttonStyles.secondary} type="button" onClick={() => setEditing(null)}>Cancel</button></div>
              </form>}
              {canWrite && row.status === 'arrived' && editing?.id === row.id && editing.kind === 'complete' && <form style={css.day} aria-label="Complete visit" onSubmit={event => void complete(event, row)}>
                {row.data.workerQualificationId&&row.data.actualArrivedAt&&<button type="button" style={buttonStyles.secondary} onClick={()=>{
                  const timeline=document.getElementById('pet-agenda-booking-'+row.id)?.querySelector<HTMLDetailsElement>('details[aria-label="In-service care timeline"]');
                  if(timeline&&getActiveTenantId()===tenantId){timeline.open=true;timeline.querySelector('summary')?.focus();}
                }}>Review recorded care activity without discarding this draft</button>}
                <Field label="Follow-up for staff"><textarea name="followUp" required maxLength={600} style={css.input} placeholder="Practice to review next visit, or None needed" /></Field>
                <Field label="At-home practice for the pet owner (optional)"><textarea name="ownerHomework" maxLength={1200} style={css.input} placeholder="What to practice, how often, and when to stop" /></Field>
                {row.data.workerQualificationId&&row.data.actualArrivalWorkerId===user?.id&&supportsPetReturn(row.data.serviceType)&&<PetVisitReturnChecklist key={tenantId+':return:'+row.id+':'+row.version+':'+(careDraft.forVisit(row)?.receipt??'new')} inputStyle={css.input} recovered={careDraft.forVisit(row)?.returnValues??undefined}/>}
                <VisitReportFields key={tenantId+':report:'+row.id+':'+row.version} visit={row} ready={ready&&!store.refreshRequired&&!store.error} assigned={Boolean(row.data.workerQualificationId)} recovered={careDraft.forVisit(row)} materials={currentPetHomework(store.records).filter(item=>item.status==='approved')} goals={store.records.filter(goal=>goal.kind==='training_goal'&&goal.status==='working'&&goal.data.petId===row.data.petId)}/>
                {careDraft.trusted(row)&&<section aria-label="Interrupted checklist recovery" style={css.day}>
                  <p style={css.quiet}>Only selected fixed care and service handback choices can be kept. Before losing connectivity, prepare this exact visit online; you can then secure choices while offline until that 20-minute window expires. Notes, contact or entry details and sharing choices are not kept. Recover and complete only after reconnecting.</p>
                  {careDraft.hasPrepared(row)&&<p role="status">Offline checklist preparation active for this exact visit. Reconnect to recover or submit.</p>}
                  <div style={css.row}>
                    <button type="button" disabled={careDraft.checking} style={buttonStyles.secondary} onClick={()=>void careDraft.prepareOffline(row)}>Prepare checklist for offline care</button>
                    <button type="button" style={buttonStyles.secondary} onClick={event=>{
                      const form=event.currentTarget.form;
                      if(form)careDraft.save(row,new FormData(form));
                    }}>Keep checklist in this tab</button>
                    <button type="button" disabled={careDraft.checking} style={buttonStyles.secondary} onClick={event=>{
                      if(event.currentTarget.form)void careDraft.restart(row,new FormData(event.currentTarget.form));
                    }}>Secure choices for restart</button>
                    <button type="button" disabled={careDraft.checking} style={buttonStyles.secondary}
                      onClick={()=>void careDraft.restart(row)}>Recover saved checklist</button>
                    <button type="button" disabled={careDraft.checking} style={buttonStyles.secondary}
                      onClick={()=>void careDraft.discardRestart()}>Discard browser copy</button>
                    {careDraft.matching(row)&&<>
                      <button type="button" disabled={careDraft.checking} style={buttonStyles.secondary}
                        onClick={()=>void careDraft.restore(row)}>Recover checklist</button>
                      <button type="button" style={buttonStyles.secondary} onClick={()=>careDraft.discard(row)}>Discard kept choices</button>
                    </>}
                  </div>
                  {careDraft.message&&<p role="status">{careDraft.message}</p>}
                </section>}
                <p style={css.quiet}>The practice handout is separate. The owner report includes the pet name, date, outcome, shared summary, and any selected goal measurement. Nothing is sent automatically.</p>
                {store.refreshRequired&&<p role="status">Refresh and check the agenda for this visit before attempting another save. Your draft is still here.</p>}
                <div style={css.row}><button disabled={!ready||store.refreshRequired||!!store.error} style={buttonStyles.primary}>Complete visit</button><button style={buttonStyles.secondary} type="button" onClick={() => setEditing(null)}>Cancel</button></div>
              </form>}
            </article>;
          })}
        </div>)}
      </section>

      <section id="pet-desk-households" tabIndex={-1} className="pet-focus-target" style={css.panel} aria-label="Households and pets">
        <header className="pet-agenda-heading"><UsersRound size={21} aria-hidden="true"/><h2 style={{margin:0,flex:1}}>Households &amp; pets</h2>
          {canWrite && <button type="button" style={buttonStyles.secondary} disabled={!ready} aria-expanded={adding === 'household'} onClick={()=>{clearGuide();setAdding(adding==='household'?null:'household');}}>Add household</button>}
        </header>
        {canWrite && adding === 'household' && <form style={css.day} onSubmit={addHousehold} aria-label="Add household">
          <Field label="Household name"><input ref={householdNameInput} name="name" minLength={2} maxLength={160} required style={css.input} /></Field>
          <Field label="Scheduling handoff (optional)"><textarea name="handoff" maxLength={400} style={css.input} /></Field>
          <div><button disabled={!ready} style={buttonStyles.primary}>Save household</button></div>
        </form>}
        {household ? <>
          <Field label="Household"><select style={css.input} value={household.id} onChange={event => { clearGuide(); setHouseholdId(event.target.value); setPetId(''); setEditingProfile(null); if (adding === 'pet') setAdding(null); }}>
            {households.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
          </select></Field>
          <div className="pet-profile-status">Recorded household · {household.status.replaceAll('_',' ')} · {householdPets.length} pets in this household</div>
          {household.data.handoff && <p style={css.quiet}>{s(household, 'handoff')}</p>}
          {canWrite && <div><button type="button" disabled={!ready} style={buttonStyles.secondary} aria-expanded={editingProfile === 'household'} onClick={() => setEditingProfile(editingProfile === 'household' ? null : 'household')}>Edit household</button></div>}
          {canWrite && editingProfile === 'household' && <form key={household.version} onSubmit={saveHousehold} aria-label="Edit household" style={css.day}>
            <Field label="Household name"><input name="name" minLength={2} maxLength={160} required defaultValue={household.title} style={css.input} /></Field>
            <Field label="Scheduling handoff (optional)"><textarea name="handoff" maxLength={400} defaultValue={s(household, 'handoff')} style={css.input} /></Field>
            <div><button disabled={!ready} style={buttonStyles.primary}>Save household changes</button></div>
          </form>}
          {canWrite && <div><button type="button" style={buttonStyles.secondary} disabled={!ready} aria-expanded={adding === 'pet'} onClick={()=>{clearGuide();setAdding(adding==='pet'?null:'pet');}}>Add pet to household</button></div>}
          {canWrite && adding === 'pet' && !pinnedHouseholdMissing && <form key={household.id} style={css.day} onSubmit={addPet} aria-label="Add pet">
            <Field label="Pet name"><input ref={petNameInput} name="name" minLength={2} maxLength={160} required style={css.input} /></Field>
            <Field label="Species"><select name="species" style={css.input}><option>Dog</option><option>Cat</option><option>Other</option></select></Field>
            <Field label="Handling handoff (optional)"><textarea name="handling" maxLength={500} style={css.input} placeholder="Use side gate, allow a quiet entry" /></Field>
            <div><button disabled={!ready} style={buttonStyles.primary}>Save pet</button></div>
          </form>}
          {householdPets.length > 0 && <div style={css.row}>{householdPets.map(row => <button key={row.id} type="button" style={buttonStyles.secondary} aria-pressed={pet?.id === row.id} onClick={() => { setPetId(row.id); setEditingProfile(null); }}>{row.title}</button>)}</div>}
          {pet ? <div style={css.appointment}><div className="pet-visit-heading"><strong><PawPrint size={16} aria-hidden="true"/> {pet.title} · {s(pet, 'species')}</strong><span className="pet-profile-status">Recorded profile · {pet.status.replaceAll('_',' ')}</span></div><p style={css.quiet}>{s(pet, 'handling') || 'No handling handoff recorded.'}</p>
            <p style={css.quiet}>{petHistory.filter(row => row.status === 'completed').length} completed visits</p>
            {canWrite&&store.canManage&&pet.status==='active'&&household.status==='active'&&pet.tenantId===tenantId&&household.tenantId===tenantId&&
              <button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!ready||store.refreshRequired||!!store.error||!!adding||!!editingProfile||!!guide||editingVisible} onClick={()=>{
                if(!ready||!store.canManage||getActiveTenantId()!==tenantId||adding||editingProfile||guide||editingVisible)return;
                intakeDesk.current?.openProfileIntake({tenantId,householdId:household.id,householdVersion:household.version,petId:pet.id,petVersion:pet.version});
              }}>Start current intake for {pet.title}</button>}

            {canWrite&&store.canManage&&pet.status==='active'&&household.status==='active'&&pet.tenantId===tenantId&&household.tenantId===tenantId&&<button type="button" style={{...buttonStyles.primary,minHeight:44}} disabled={!bookingShortcutsReady||!!adding||!!editingProfile||!!guide||editingVisible||!eligibleBookingPets.some(choice=>choice.id===pet.id&&choice.householdId===household.id)} onClick={()=>openProfileBooking(pet,household)}>Book new service for {pet.title}</button>}
            {canWrite&&store.canManage&&pet.status==='active'&&household.status==='active'&&pet.tenantId===tenantId&&household.tenantId===tenantId&&store.records.some(record=>record.tenantId===tenantId&&record.kind==='group_class'&&record.status==='open')&&<button type="button" style={{...buttonStyles.secondary,minHeight:44}} disabled={!bookingShortcutsReady||!!adding||!!editingProfile||!!guide||editingVisible} onClick={()=>classDesk.current?.openProfileRegistration({tenantId,petId:pet.id,petVersion:pet.version,householdId:household.id,householdVersion:household.version})}>Register class for {pet.title}</button>}
            <PetTrainingGoals key={'goal-'+pet.id} store={store} pet={pet} canWrite={canWrite} ready={ready}/>
            <PetEligibilityReview key={pet.id} pet={pet} store={store} ready={ready} canWrite={canWrite}/>
            <PetServiceEligibilityHold key={pet.id+':service-hold:'+pet.version} pet={pet} store={store} ready={ready&&!store.refreshRequired} canWrite={canWrite}/>
            <PetPackageWallet key={pet.id} tenantId={tenantId} pet={pet} packages={packages} bookings={bookings} adjustments={packageAdjustments} freezes={packageFreezes} store={store} canWrite={canWrite}/>
            {exporting&&<p role="status">Checking current access and the exact completed visit before downloading…</p>}
            {exportError&&<p role="alert">{exportError}</p>}
            {petHistory.some(row => row.status === 'completed' && row.data.ownerHomework) && <details>
              <summary>At-home practice handouts</summary>
              <p style={css.quiet}>Review a saved note before downloading it to share. Staff follow-up is not included.</p>
              {petHistory.filter(row => row.status === 'completed' && row.data.ownerHomework).map(row => <article key={row.id} style={css.day} aria-label={'Practice note from ' + s(row, 'date')}>
                <strong>{s(row, 'date')} · {row.title}</strong>
                <p style={{ ...css.quiet, whiteSpace: 'pre-wrap' }}>{s(row, 'ownerHomework')}</p>
                <div><button type="button" style={buttonStyles.secondary} disabled={!exportReady||exporting} onClick={() => void verifyOwnerExport(row,()=>downloadHomework(pet.title, s(row, 'date'), s(row, 'ownerHomework')))}>Download practice note</button></div>
              </article>)}
            </details>}
            {petHistory.some(row => row.status === 'completed' && row.data.ownerSummary && outcomeLabel(s(row, 'careOutcome'))) && <details>
              <summary>Owner visit reports</summary>
              <p style={css.quiet}>Review the summary before sharing. Staff notes and handling instructions are not included.</p>
              {petHistory.filter(row => row.status === 'completed' && row.data.ownerSummary && outcomeLabel(s(row, 'careOutcome'))).map(row => {
                const visitDate = s(row, 'date');
                const outcome = outcomeLabel(s(row, 'careOutcome'));
                const summary = s(row, 'ownerSummary');
                const measurement=row.data.shareProgress===true&&row.data.goalLabelSnapshot?
                  ['Training progress: ',s(row,'goalLabelSnapshot'),' · ',s(row,'observedSuccesses'),' of ',s(row,'observedAttempts'),' successful attempts'].join(''):'';

                const care=row.data.shareCareChecklist===true?careChecklistText(row.data):'';
                const practice=row.data.homeworkLabelSnapshot?[
                  'At-home practice: '+s(row,'homeworkLabelSnapshot')+' (edition '+s(row,'homeworkRevisionSnapshot')+')',
                  s(row,'homeworkInstructionsSnapshot'),
                  ...(s(row,'homeworkVideoSnapshot')?['Public video reference: '+s(row,'homeworkVideoSnapshot')]:[])
                ].join('\n'):'';
                return <article key={row.id} style={css.day} aria-label={'Visit report from ' + visitDate}>
                  <strong>{visitDate} · {outcome}</strong>
                  <p style={{ ...css.quiet, whiteSpace: 'pre-wrap' }}>{summary}</p>
                  {measurement&&<p style={css.quiet}>{measurement}</p>}
                  {care&&<p style={{...css.quiet,whiteSpace:'pre-wrap'}}>{care}</p>}
                  {practice&&<p style={{...css.quiet,whiteSpace:'pre-wrap'}}>{practice}</p>}
                  <div><button type="button" style={buttonStyles.secondary} disabled={!exportReady||exporting} onClick={() => void verifyOwnerExport(row,()=>downloadText('pet-visit-' + visitDate + '.txt',
                    ['Visit report for ', pet.title, '\nVisit date: ', visitDate, '\nOutcome: ', outcome, '\n\n', summary, '\n', measurement?'\n'+measurement+'\n':'',practice?'\n'+practice+'\n':'',care?'\n'+care+'\n':''].join('')))}>Download owner report</button></div>
                </article>;
              })}
            </details>}
            {store.canManage&&canWrite&&household&&<PetOwnerReportRelease key={tenantId+':'+household.id+':'+pet.id} tenantId={tenantId} household={household} pet={pet} visits={petHistory} ready={exportReady}/>}
            {petHistory.some(row=>row.status==='completed'&&row.data.careRecordedAt)&&<details><summary>Internal care checklist history</summary>
              {petHistory.filter(row=>row.status==='completed'&&row.data.careRecordedAt).map(row=><article key={row.id} aria-label={'Care checklist from '+s(row,'date')} style={css.day}>
                <strong>{s(row,'date')} · {row.title} · {s(row,'staff')}</strong>
                <p style={{...css.quiet,whiteSpace:'pre-wrap'}}>{careChecklistText(row.data)}</p>
                <p style={css.quiet}>{row.data.shareCareChecklist===true?'Included in owner report':'Internal checklist only'}</p>
              </article>)}</details>}
            {petHistory.length > 0 && <details><summary>Recent visit history</summary><ul>
              {petHistory.slice(0, 5).map(row => <li key={row.id}>{s(row, 'date')} · {row.title} · {visitState[row.status]}{row.data.followUp ? ' · ' + s(row, 'followUp') : ''}</li>)}
            </ul></details>}
            {canWrite && <div><button type="button" disabled={!ready} style={buttonStyles.secondary} aria-expanded={editingProfile === 'pet'} onClick={() => setEditingProfile(editingProfile === 'pet' ? null : 'pet')}>Edit pet profile</button></div>}
            {canWrite && editingProfile === 'pet' && <form key={pet.version} style={css.day} onSubmit={savePet} aria-label="Edit pet profile">
              <Field label="Pet name"><input name="name" minLength={2} maxLength={160} required defaultValue={pet.title} style={css.input} /></Field>
              <Field label="Species"><select name="species" defaultValue={s(pet, 'species')} style={css.input}><option>Dog</option><option>Cat</option><option>Other</option></select></Field>
              <Field label="Handling handoff (optional)"><textarea name="handling" maxLength={500} defaultValue={s(pet, 'handling')} style={css.input} /></Field>
              <div><button disabled={!ready} style={buttonStyles.primary}>Save pet changes</button></div>
            </form>}
          </div> : <p style={css.quiet}>No pets recorded for this household.</p>}
        </> : <p style={css.quiet}>No households recorded.</p>}
      </section>
    </div>
    <section id="pet-desk-tools" tabIndex={-1} className="pet-focus-target" aria-label="Additional service tools" style={css.shell}>
      <h2 style={{margin:0}}>Additional service tools</h2>
      <PetHomeworkHandoff key={'homework-handoff:' + tenantId} tenantId={tenantId} store={store} ready={ready} canWrite={canWrite}/>
      <PetHomeworkLibrary store={store} canWrite={canWrite} ready={ready}/>
      {store.canManage&&canWrite&&<PetContactManager key={'contact-manager:' + tenantId} tenantId={tenantId} households={households} pets={profiles} ready={ready&&!store.refreshRequired}/>}
      <div id="pet-desk-intake" tabIndex={-1} className="pet-focus-target"><PetHouseholdIntake ref={intakeDesk} key={tenantId+':household-intake'} store={store} households={households} pets={profiles} canWrite={canWrite} ready={ready}/></div>
      {store.canManage&&canWrite&&<PetHouseholdServiceHold tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} onRecorded={()=>store.reload()}/>}
      {store.canManage&&canWrite&&<PetHouseholdHoldRelease tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} onRecorded={()=>store.reload()}/>}
      <PetEligibilityDesk key={'eligibility:'+tenantId+':'+(selectedEligibility?selectedEligibility.id+':'+selectedEligibility.version+':'+(selectedEligibility.request?.id??'agenda')+':'+(selectedEligibility.request?.version??0):'range')}
        store={store} tenantId={tenantId} defaultDay={day} canWrite={canWrite} ready={ready&&!store.refreshRequired}
        target={selectedEligibility} onClearTarget={()=>setEligibilityTarget(null)}/>
      {store.canManage&&canWrite&&<PetProactiveRenewal key={'proactive-renewal:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetReadinessVisitRelease key={'readiness-release:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired} defaultDay={day} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetNewVisitDesk key={'new-visit-request:'+tenantId} tenantId={tenantId} records={store.records} ready={exportReady}
        canPrefill={bookingShortcutsReady&&adding===null&&!guide&&!editingProfile&&!requestCheckBusy} onPrefill={openNewVisitDraft}/>}
      {store.canManage&&canWrite&&<PetOwnerTimingDesk key={'owner-timing:'+tenantId} tenantId={tenantId} records={store.records} ready={Boolean(user&&ready&&!store.refreshRequired&&!store.error)} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetStaffNewVisit key={'staff-new-visit:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
      <PetStaffRequestIntake ref={staffRequestDesk} key={'staff-request-intake:' + tenantId} tenantId={tenantId} store={store} canWrite={canWrite} onCheckEligibility={inspectEligibility}/>
      <PetWorkerCoverage key={'worker-coverage:' + tenantId} tenantId={tenantId} defaultDay={day} store={store} canWrite={canWrite}
        onReviewIncident={target=>dispatchDesk.current?.reviewCoverageIncident(target)??false}/>
      <PetVisitDispatch ref={dispatchDesk} key={`dispatch-${tenantId}`} store={store} ready={ready} canWrite={canWrite} visitNavigationReady={!editingVisible&&!adding&&!guide&&!editingProfile} onOpenVisit={incident=>{
        if(!store.canManage||!canWrite||!ready||editingVisible||adding||guide||editingProfile||store.refreshRequired||store.error||getActiveTenantId()!==tenantId)return;
        const exact=store.records.find(r=>r.id===incident.id&&r.tenantId===tenantId&&r.kind==='visit_dispatch'&&r.version===incident.version);
        const target=exact&&exactDispatchReassignedVisit(exact,store.records);if(!target)return;
        setDay(String(target.data.date));setAgendaRange('day');setAgendaMode('ordinary');setShowRecorded(false);setAgendaStaff('');setAgendaSearch('');setAgendaPet('');
        setWorkdayTarget({tenantId,id:target.id,version:target.version,action:'visit'});
      }}/>
      {store.canManage&&canWrite&&<PetMultipetBooking key={'household-booking:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired} defaultDay={day} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetWorkerReassignment key={'worker-reassignment:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired} defaultDay={day} records={store.records} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetRoomRelocation key={'room-relocation:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired} defaultDay={day} records={store.records} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetUnlinkedVisitAssignment key={'unlinked-assignment:'+tenantId} store={store} workers={workerChoices} ready={ready&&!store.refreshRequired&&!store.error}/>}
      {store.canManage&&canWrite&&<PetFindVisitSlot key={'find-visit:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetIrregularVisits key={'irregular-visits:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetHouseholdCancellation key={'household-cancel:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetSlotSwap key={'slot-swap:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired&&!store.error} defaultDay={day} records={store.records} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetDayMove key={'day-move:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired} defaultDay={day} packages={packages} reload={store.reload}/>}
      <PetPrivateVisitSeries store={store} ready={ready} canWrite={canWrite}/>
      <PetClassSeries store={store} ready={ready} canWrite={canWrite}/>
      <PetClassGraduationDesk key={'graduation:'+tenantId} store={store} ready={ready} canWrite={canWrite}/>
      <PetClassMakeupDesk store={store} ready={ready} canWrite={canWrite}/>
      <PetGroupClasses ref={classDesk} tenantId={tenantId} store={store} pets={profiles} canWrite={canWrite} ready={ready}/>
      <PetRoomSetup store={store} canWrite={canWrite} ready={ready}/>
      <PetMigrationPreview tenantId={tenantId} canManage={store.canManage}/>
      {store.canManage&&canWrite&&<PetRenewalPolicy key={'renewal-policy:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error}/>}
      {store.canManage&&canWrite&&<PetWorkerCohortExport key={'worker-cohort:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired&&!store.error}/>}
      {store.canManage&&canWrite&&<PetOwnerReadinessAdmin key={'owner-readiness:'+tenantId} tenantId={tenantId} records={store.records} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
      {store.canManage&&canWrite&&<PetOpeningUnitImport key={'opening-unit-import:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired&&!store.error} reload={store.reload}/>}
      <PetCreditReviewDesk key={'credit-review:'+tenantId} tenantId={tenantId} canManage={store.canManage&&canWrite} ready={ready&&!store.refreshRequired} records={store.records}/>
      {store.canManage&&canWrite&&<PetImportCorrection key={'import-correction:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired} records={store.records} reload={store.reload}/>}
      <PetNativeImport key={'native-import:'+tenantId} tenantId={tenantId} canManage={store.canManage&&canWrite} ready={ready&&!store.refreshRequired} records={store.records} reload={store.reload}/>
      {store.canManage&&canWrite&&<PetRenewalBatch key={'renewal-batch:'+tenantId} tenantId={tenantId} ready={ready&&!store.refreshRequired} defaultDay={day} reload={store.reload}/>}
      <PetReminderReview ref={reminderDesk} key={tenantId+':reminder-review'} tenantId={tenantId} store={store} canWrite={canWrite} ready={ready}/>
      <PetRoomUsageReport key={'room-usage:'+tenantId} store={store} defaultDay={day} onInspect={editingVisible?undefined:inspectRoomBooking}/>
      <PetVisitTimeReview key={'visit-time-review:'+tenantId} tenantId={tenantId} store={store} defaultDay={day} canWrite={canWrite}/>
      <PetVisitInvoiceDesk store={store} ready={ready} canWrite={canWrite}/>
      {canWrite&&<PetWorkerAbsence key={'worker-absence:'+tenantId} tenantId={tenantId} manager={store.canManage} ready={ready&&!store.refreshRequired} reload={store.reload}
        workers={store.records.filter(r=>r.kind==='worker_qualification'&&typeof r.data.workerId==='string').map(r=>({id:String(r.data.workerId),label:r.title}))}/>}
      {canWrite&&<PetCareQueue key={'care-queue:'+tenantId} tenantId={tenantId} manager={store.canManage} ready={ready&&!store.refreshRequired} defaultDay={day}
        visitLabels={Object.fromEntries(store.records.filter(r=>r.kind==='service_booking').map(r=>[r.id,r.title]))}/>}
      <PetWorkerTimeOff store={store} ready={ready} canWrite={canWrite}/>
      <PetWorkerRoster tenantId={tenantId} store={store} canWrite={canWrite} ready={ready}/>
      <PetWorkerHours store={store} ready={ready&&!store.refreshRequired&&!store.error} canWrite={canWrite}/>
    </section>
  </section>;
}
