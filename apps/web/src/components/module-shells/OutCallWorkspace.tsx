'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CalendarClock, CheckCircle2, Clock3, Download, History, Loader2, PhoneCall, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { getActiveTenantId,moduleShellApi } from '@/lib/auth';
import { cardStyle, fontSize, radius, semantic, space } from '@/lib/design-tokens';
import type { OutCallRouteArea } from './OutCallRoute.contract';
import styles from './OutCallWorkspace.module.css';
import { OutCallExactCancellation } from './OutCallExactCancellation';
import { OutCallWorkQueue } from './OutCallWorkQueue';
import { OutCallDeliveryOutcome } from './OutCallDeliveryOutcome';
import {pendingOutCallOwnerKey,readPendingOutCall,savePendingOutCall,clearPendingOutCall,samePendingOutCall,type PendingOutCall} from './outcall-pending-session';
import {normalizeOutCallPhone,maskedOutCallPhone,exactVerificationReceipt,initialCallbackProfile,validCallbackProfile,outCallScheduleScope,outCallScheduleScopeMatches,outCallScheduleOwnerMatches,exactOutCallScheduleReceipt,callbackQuickMinute,callbackTimeDraft,callbackProfileRevision,versionedCallbackKey} from './outcall-exact-setup';

type Row = Record<string, any>;
type ProfileReview={tenantId:string;userId:string;profile:{id:string;name:string;message:string;voice:string;language:string;version:number;active:boolean};
 outstanding:{id:string;status:string;scheduledAt:string}[];hasMore:boolean;linkedActiveTriggers:number;canEdit:boolean;providerContacted:false};
type Workspace = {
  settings: Row | null;
  profiles: Row[];
  triggers: Row[];
  calls: Row[];
  callsHasMore?: boolean;
  usage: Row[];
  provider: { name: 'test' | 'twilio' | 'disabled'; configured: boolean; ready: boolean; reason: string | null };
  safety: Record<string, boolean>;
};

const input: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '10px 12px',
  color: semantic.text, background: semantic.bg, border: `1px solid ${semantic.border}`,
  borderRadius: radius.sm,
};
const button: React.CSSProperties = {
  display: 'inline-flex', alignItems: 'center', gap: 7, padding: '10px 14px',
  border: 0, borderRadius: radius.sm, background: '#7c3aed',
  color: '#fff', fontWeight: 700, cursor: 'pointer',
};
const outCallLink = '#c4b5fd';
const privateProfilePresets=[
  {name:'Personal break',message:'This is your scheduled personal reminder. Take a few minutes for yourself if you need a break.'},
  {name:'Step outside',message:'This is your personal reminder to step outside for a little fresh air when you are ready.'},
  {name:'Time check',message:'This is your scheduled time check. Review your plans and decide what you need to do next.'}
] as const;

function outCallTabStorage():Storage|null {
  try{return window.sessionStorage;}catch{return null;}
}

function errorMessage(error: unknown) {
  return (error as any)?.error || (error as any)?.message || 'OutCall request failed';
}

export default function OutCallWorkspace({ view, recordId, hrefFor = path => path, canWrite = false }: { view: OutCallRouteArea; recordId?: string; hrefFor?: (path: string) => string; canWrite?: boolean }) {
  const router = useRouter();
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [phone, setPhone] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [verificationPhone,setVerificationPhone]=useState<string|null>(null);
  const [verificationOrigin,setVerificationOrigin]=useState<'requested'|'existing'|null>(null);
  const canonicalPhone=normalizeOutCallPhone(phone);
  const [profile, setProfile] = useState({ name: '', message: '' });
  const [pendingProfile,setPendingProfile]=useState<{tenantId:string;userId:string;name:string;message:string}|null>(null);
  const [editingProfileId, setEditingProfileId] = useState('');
  const [profileReview,setProfileReview]=useState<ProfileReview>();
  const [trigger, setTrigger] = useState({ profileId: '', phrase: '', neutralReply: 'Request received.', delaySeconds: 0 });
  const [editingTriggerId, setEditingTriggerId] = useState('');
  const [runAt, setRunAt] = useState('');
  const [quickRunAt,setQuickRunAt]=useState<string|null>(null);
  const [scheduleProfile,setScheduleProfile]=useState('');
  const initializedScheduleProfile=useRef(false);
  const latestSettings=useRef<Row|null>(null),loadGeneration=useRef(0),loadingWorkspace=useRef(false),actionLock=useRef(false);
  const busySnapshot=useRef('');busySnapshot.current=busy;
  const [workspaceWarning,setWorkspaceWarning]=useState('');
  const [privacyPassword, setPrivacyPassword] = useState('');
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const pendingSchedule = useRef<PendingOutCall|null>(null);
  const pendingOwnerKey=useRef<string|null>(null);
  const [scheduleStorageBlocked,setScheduleStorageBlocked]=useState(false);
  const [scheduleUnresolved, setScheduleUnresolved] = useState(false);
  const [acceptedCallback,setAcceptedCallback]=useState<{id:string;tenantId:string;userId:string;scheduledAt:string;status:string}>();
  const [olderCalls, setOlderCalls] = useState<Row[]>([]);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [uncheckedCancellation, setUncheckedCancellation] = useState<string | null>(null);
  const confirmedCancellations = useRef(new Set<string>());

  const load = useCallback(async (quiet=false) => {
    if(quiet&&(loadingWorkspace.current||actionLock.current||busySnapshot.current))return;
    const generation=++loadGeneration.current;loadingWorkspace.current=true;
    try {
      const requestedTenant=getActiveTenantId();
      const next = await moduleShellApi.outcall.workspace() as Workspace;
      if(loadGeneration.current!==generation)return;
      if(!requestedTenant||getActiveTenantId()!==requestedTenant||(next.settings&&next.settings.tenantId!==requestedTenant))
        throw new Error('Organization changed. Reopen OutCall in the correct workspace.');
      latestSettings.current=next.settings;
      const ownerKey=pendingOutCallOwnerKey(next.settings,requestedTenant);
      if(ownerKey!==pendingOwnerKey.current){
        pendingOwnerKey.current=ownerKey;pendingSchedule.current=null;setAcceptedCallback(undefined);setProfileReview(undefined);setEditingProfileId('');setProfile({name:'',message:''});setPendingProfile(null);
        setOlderCalls([]);setOlderHasMore(null);setUncheckedCancellation(null);confirmedCancellations.current.clear();
        setScheduleUnresolved(false);setScheduleStorageBlocked(false);
        initializedScheduleProfile.current=true;setScheduleProfile(initialCallbackProfile(next.profiles));setRunAt('');setQuickRunAt(null);
      }
      if (recordId) {
        // Opening a record must reread its own owner-scoped detail even when it
        // is included in the recent list. Never leave a stale summary actionable.
        let exactCall: Row | null = null;
        try {
          const record = await moduleShellApi.outcall.callRecord(recordId) as { call?: Row };
          const call = record?.call;
          if (call?.id === recordId && typeof call.destinationMasked === 'string' &&
              typeof call.scheduledAt === 'string' && Number.isFinite(Date.parse(call.scheduledAt)) &&
              ['scheduled','processing','completed','failed','canceled'].includes(call.status)) exactCall=call;
        } catch { /* The owner-scoped result is unavailable; preserve other workspace data. */ }
        if(loadGeneration.current!==generation)return;
        if(getActiveTenantId()!==requestedTenant||pendingOwnerKey.current!==ownerKey)throw Error('Exact call ownership changed. Reopen the workspace.');
        next.calls=next.calls.filter(call=>call.id!==recordId);
        if(exactCall)next.calls.unshift(exactCall);
        setOlderCalls(previous=>previous.filter(call=>call.id!==recordId));
      }
      if(ownerKey){
        const saved=readPendingOutCall(outCallTabStorage(),ownerKey);
        if(saved.kind==='pending'){
          if(!pendingSchedule.current){
            pendingSchedule.current=saved.intent;setScheduleProfile(saved.intent.request.profileId);
            initializedScheduleProfile.current=true;setScheduleUnresolved(true);
          }
          setScheduleStorageBlocked(!samePendingOutCall(pendingSchedule.current,saved.intent));
        }else{
          // Do not discard an in-memory uncertain request because storage
          // disappeared or was changed while the request was in flight.
          setScheduleStorageBlocked(saved.kind==='blocked'||pendingSchedule.current!==null);
        }
      }
      setWorkspace({ ...next, calls: next.calls.map(call => call.status === 'scheduled' && confirmedCancellations.current.has(call.id) ? { ...call, status: 'canceled' } : call) });
      setWorkspaceWarning('');if(!quiet)setError('');
    } catch (e) {
      if(loadGeneration.current!==generation)return;
      latestSettings.current=null;
      if(recordId){
        setWorkspace(previous=>previous?{...previous,calls:previous.calls.filter(call=>call.id!==recordId)}:null);
        setOlderCalls(previous=>previous.filter(call=>call.id!==recordId));
      }
      if(quiet)setWorkspaceWarning('Current callback readiness could not be refreshed. Refresh before requesting new work.');
      else setError(errorMessage(e));
      setWorkspaceWarning('Current callback readiness could not be refreshed. Refresh before requesting new work.');
    } finally {if(loadGeneration.current===generation)loadingWorkspace.current=false;}
  }, [recordId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, 15_000);
    return () => {window.clearInterval(timer);loadGeneration.current++;loadingWorkspace.current=false;};
  }, [load]);

  useEffect(()=>{
    if(!workspace||initializedScheduleProfile.current)return;
    initializedScheduleProfile.current=true;
    setScheduleProfile(initialCallbackProfile(workspace.profiles));
  },[workspace]);

  async function run(name: string, action: () => Promise<unknown>, success: string) {
    if (!canWrite || busy || actionLock.current) return;
    actionLock.current=true;setBusy(name); setError(''); setNotice('');
    try {
      await action();
      setNotice(success);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      actionLock.current=false;setBusy('');
    }
  }

  if (!workspace) {
    return <section style={{ color: semantic.text }} data-testid={`outcall-${view}-route`} aria-busy={!error}>
      {error
        ? <div role="alert" style={{ ...cardStyle, borderColor: semantic.accentDanger, color: semantic.accentDanger }}>{error}<button type="button" style={{ ...button, marginLeft: 12 }} onClick={() => void load()}>Try again</button></div>
        : <div role="status" style={{ color: semantic.textMuted, display: 'flex', alignItems: 'center', gap: 8 }}><Loader2 size={18} aria-hidden="true" /> Loading the verified exit-assistance workspace…</div>}
    </section>;
  }

  const accepted = !!workspace.settings?.disclaimerAcceptedAt;
  const verified = !!workspace.settings?.phoneVerifiedAt;
  const providerReady = workspace.provider.ready;
  const hasProfile = workspace.profiles.length > 0;
  const scheduleProfileValid=validCallbackProfile(workspace.profiles,scheduleProfile);
  const timeDraft=callbackTimeDraft(runAt,quickRunAt);
  const callbackScope=outCallScheduleScope(workspace.settings,getActiveTenantId());
  const originalScopeValid=!!pendingSchedule.current&&outCallScheduleScopeMatches(pendingSchedule.current.basis,workspace.settings,getActiveTenantId());
  const originalOwnerValid=!!pendingSchedule.current&&outCallScheduleOwnerMatches(pendingSchedule.current.basis,workspace.settings,getActiveTenantId());
  const canVerify=canWrite&&accepted&&providerReady&&
    (workspace.provider.name==='twilio'||workspace.provider.name==='test')&&
    workspace.settings?.tenantId===getActiveTenantId()&&!busy&&!!canonicalPhone;
  function resetVerification(){
    if(busy)return;
    setVerificationPhone(null);setVerificationOrigin(null);setVerificationCode('');setError('');setNotice('');
  }
  function resumeVerification(){
    if(!canVerify||workspace?.provider.name!=='twilio'||!canonicalPhone)return;
    // The user brings the code and phone into this view explicitly. Do not
    // persist either, call the provider, imply delivery, or send another SMS.
    setVerificationPhone(canonicalPhone);setVerificationOrigin('existing');
    setVerificationCode('');setError('');setNotice('');
  }
  const completedChecks = [accepted, !!callbackScope, hasProfile, providerReady].filter(Boolean).length;
  const confirmed=acceptedCallback&&acceptedCallback.tenantId===getActiveTenantId()&&acceptedCallback.tenantId===workspace.settings?.tenantId&&acceptedCallback.userId===workspace.settings?.userId?acceptedCallback:undefined;
  const guidedSchedule=view==='overview'&&canWrite&&(completedChecks===4||scheduleUnresolved||!!confirmed);
  const scheduleForm=guidedSchedule||['schedules','reminders'].includes(view);
  const selectedProfile=workspace.profiles.find(row=>row.id===scheduleProfile);
  const reviewedProfileVersion=callbackProfileRevision(selectedProfile);
  const prepareProfile = { href: hrefFor('/contacts'), label: 'Prepare a private profile' };
  const nextAction = !accepted ? { href: '#outcall-readiness', label: 'Review safety acknowledgement' }
    : !providerReady ? (hasProfile ? { href: '#outcall-readiness', label: 'See what is blocking calling' } : prepareProfile)
      : !callbackScope ? { href: hrefFor('/verification'), label: 'Verify my mobile' }
        : !hasProfile ? prepareProfile
          : { href: guidedSchedule?'#outcall-schedule':hrefFor('/schedules'), label: 'Open verified-self call setup' };
  const calls = [...workspace.calls, ...olderCalls.filter(row => !workspace.calls.some(current => current.id === row.id))];
  const selectedCall = calls.find(item => item.id === recordId) ?? null;

  function reflectCallStatus(call: Row) {
    if (call.status === 'canceled') confirmedCancellations.current.add(call.id);
    const update = (row: Row) => row.id === call.id ? { ...row, status: call.status, providerStatus: call.providerStatus, failureCode: call.failureCode } : row;
    setWorkspace(current => current ? { ...current, calls: current.calls.map(update) } : current);
    setOlderCalls(current => current.map(update));
  }

  async function cancelOrCheck(row: Row, checkOnly: boolean) {
    if (!canWrite || busy || (checkOnly ? uncheckedCancellation !== row.id : uncheckedCancellation !== null)) return;
    const tenant=getActiveTenantId(),owner=pendingOwnerKey.current;
    if(!tenant||!owner)return;
    const current=()=>getActiveTenantId()===tenant&&pendingOwnerKey.current===owner;
    setBusy(`cancel-${row.id}`); setError(''); setNotice('');
    try {
      const result = (checkOnly
        ? await moduleShellApi.outcall.callRecord(row.id)
        : await moduleShellApi.outcall.cancel(row.id)) as { call?: Row } | null;
      if(!current())return;
      const call = result?.call;
      if (!call || call.id !== row.id || !['scheduled', 'processing', 'completed', 'failed', 'canceled'].includes(call.status) || (call.status === 'canceled' && !Number.isFinite(Date.parse(call.canceledAt))) || (!checkOnly && call.status !== 'canceled')) {
        throw new Error('The exact call status could not be verified.');
      }
      reflectCallStatus(call);
      setUncheckedCancellation(null);
      setNotice(call.status === 'canceled' ? 'Scheduled call canceled.'
        : call.status === 'scheduled' ? 'This call is still scheduled. You can choose Cancel call again.'
          : `This call was not canceled. Current status: ${callStatus(call)}.`);
    } catch {
      if(!current())return;
      setUncheckedCancellation(row.id);
      setNotice(checkOnly ? 'The exact call status could not be verified.' : 'Cancellation not confirmed. Check the call before taking another action.');
    } finally {
      setBusy('');
    }
  }

  async function loadOlderCalls() {
    if (loadingOlder || !calls.length) return;
    setLoadingOlder(true);
    const tenant=getActiveTenantId(),owner=pendingOwnerKey.current;
    try {
      const page = await moduleShellApi.outcall.callsPage(String(calls.at(-1)!.id)) as { calls: Row[]; hasMore: boolean };
      if(getActiveTenantId()!==tenant||pendingOwnerKey.current!==owner)return;
      setOlderCalls(previous => [...previous, ...page.calls.filter(row => !previous.some(current => current.id === row.id))]);
      setOlderHasMore(page.hasMore);
    } catch (e) { setError(errorMessage(e)); }
    finally { setLoadingOlder(false); }
  }

  async function readProfileReview(id:string){
    const tenant=getActiveTenantId(),owner=pendingOwnerKey.current,identity=latestSettings.current?.userId;
    if(!tenant||!owner||typeof identity!=='string')throw Error('Reopen OutCall in the verified owner workspace.');
    const data=await moduleShellApi.outcall.profileEditReview(id) as ProfileReview;
    if(getActiveTenantId()!==tenant||pendingOwnerKey.current!==owner||latestSettings.current?.userId!==identity||data.tenantId!==tenant||data.userId!==identity||
      data.providerContacted!==false||data.profile?.id!==id||!Number.isSafeInteger(data.profile.version)||data.profile.version<1||
      typeof data.profile.name!=='string'||typeof data.profile.message!=='string'||typeof data.profile.voice!=='string'||typeof data.profile.language!=='string'||
      !Array.isArray(data.outstanding)||data.outstanding.length>20||data.outstanding.some(r=>!r.id||!Number.isFinite(Date.parse(r.scheduledAt)))||
      typeof data.hasMore!=='boolean'||!Number.isSafeInteger(data.linkedActiveTriggers)||data.linkedActiveTriggers<0||typeof data.canEdit!=='boolean'||
      data.canEdit&&(data.outstanding.length>0||data.hasMore||!data.profile.active))
      throw Error('The exact owner-bound profile review could not be verified.');
    return data;
  }
  async function enterProfileEdit(row:Row){
    await run('profile-review',async()=>{
      const data=await readProfileReview(String(row.id));setProfileReview(data);setEditingProfileId(data.profile.id);
      setProfile({name:data.profile.name,message:data.profile.message});
    },'Current profile reviewed. No call or trigger was changed.');
  }
  async function recoverNewProfile(draft:{tenantId:string;userId:string;name:string;message:string}){
    const owner=pendingOwnerKey.current;
    const fresh=await moduleShellApi.outcall.workspace() as Workspace;
    if(!owner||getActiveTenantId()!==draft.tenantId||pendingOwnerKey.current!==owner||latestSettings.current?.userId!==draft.userId||fresh.settings?.tenantId!==draft.tenantId||fresh.settings?.userId!==draft.userId)throw Error('Reopen the correct owner workspace before checking this draft.');
    const matches=fresh.profiles.filter(p=>p.tenantId===draft.tenantId&&p.userId===draft.userId&&p.name===draft.name&&p.message===draft.message&&p.version===1&&p.active===true&&typeof p.id==='string');
    if(matches.length!==1)throw Error('Exact saved profile not yet confirmed. No new profile or call was requested by this check.');
    const current=await readProfileReview(matches[0].id);
    if(current.profile.name!==draft.name||current.profile.message!==draft.message||current.profile.version!==1||!current.profile.active)throw Error('The current profile no longer matches this draft.');
    setPendingProfile(null);setProfile({name:'',message:''});setEditingProfileId('');
  }
  async function saveNewProfile(){
    const tenantId=getActiveTenantId(),userId=latestSettings.current?.userId,owner=pendingOwnerKey.current;
    if(!tenantId||typeof userId!=='string'||!owner||pendingProfile)throw Error('Review the current owner workspace before creating a profile.');
    const draft={tenantId,userId,name:profile.name.trim(),message:profile.message.trim()};
    if(!draft.name||draft.name.length>120||!draft.message||draft.message.length>800)throw Error('Enter a valid private profile name and message.');
    if(workspace?.profiles.some(p=>String(p.name).toLowerCase()===draft.name.toLowerCase()))throw Error('That profile name already exists. Review that existing profile rather than creating another.');
    try{
      const result=await moduleShellApi.outcall.createProfile({name:draft.name,message:draft.message}) as {profile:Row};
      const saved=result.profile;
      if(getActiveTenantId()!==tenantId||pendingOwnerKey.current!==owner||latestSettings.current?.userId!==userId||!saved||saved.tenantId!==tenantId||saved.userId!==userId||typeof saved.id!=='string'||saved.name!==draft.name||saved.message!==draft.message||saved.version!==1||saved.active!==true)throw Error('Exact saved private profile could not be confirmed.');
      setProfile({name:'',message:''});setEditingProfileId('');
    }catch(e){
      if(getActiveTenantId()===tenantId&&pendingOwnerKey.current===owner&&latestSettings.current?.userId===userId){setPendingProfile(draft);throw Error(errorMessage(e)+' Check the exact saved profile before another creation; no call was requested.');}
      throw e;
    }
  }

  async function saveReviewedProfile(){
    const existing=profileReview,draft={name:profile.name.trim(),message:profile.message.trim()};
    if(!editingProfileId||!existing?.canEdit||existing.profile.id!==editingProfileId)throw Error('Review the exact available profile before saving.');
    const input={...draft,voice:existing.profile.voice,language:existing.profile.language,expectedVersion:existing.profile.version};
    const matches=(p:ProfileReview['profile'])=>p.id===editingProfileId&&p.version===input.expectedVersion+1&&p.name===draft.name&&p.message===draft.message&&p.voice===input.voice&&p.language===input.language;
    try{
      const result=await moduleShellApi.outcall.updateProfile(editingProfileId,input) as {tenantId:string;userId:string;profile:ProfileReview['profile']};
      if(getActiveTenantId()!==existing.tenantId||latestSettings.current?.userId!==existing.userId||result.tenantId!==existing.tenantId||result.userId!==existing.userId||!matches(result.profile))
        throw Error('Exact saved profile could not be confirmed.');
    }catch(e){
      // Never automatically repeat an uncertain edit: read the exact current profile.
      const current=await readProfileReview(editingProfileId);
      setProfileReview(current);
      if(!matches(current.profile)){setProfile({name:current.profile.name,message:current.profile.message});throw Error(errorMessage(e)+' The current profile was refreshed; review it before saving again.');}
    }
    setProfileReview(undefined);setEditingProfileId('');setProfile({name:'',message:''});
  }

  async function exportData() {
    if (!canWrite || busy) return;
    setBusy('export'); setError(''); setNotice('');
    try {
      const result = await moduleShellApi.outcall.exportData(privacyPassword) as { export: Record<string, unknown> };
      const url = URL.createObjectURL(new Blob([JSON.stringify(result.export, null, 2)], { type: 'application/json' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `outcall-export-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice('Your OutCall data export is ready.');
      setPrivacyPassword('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <section className={styles.workspace} style={{ minWidth: 0, color: semantic.text }} data-testid={`outcall-${view}-route`} data-outcall-view={view}>
      {(error || notice) && (
        <div role={error ? 'alert' : 'status'} style={{ ...cardStyle, marginBottom: space.lg, borderColor: error ? semantic.accentDanger : uncheckedCancellation ? semantic.accentWarning : semantic.accentSuccess }}>
          {error || notice}
        </div>
      )}
      {!canWrite && (
        <div role="status" data-testid="outcall-read-only" style={{ ...cardStyle, marginBottom: space.lg, borderColor: '#8b5cf6', color: '#ddd6fe' }}>
          <strong>Read-only OutCall access</strong>
          <div style={{ color: semantic.textMuted, marginTop: 4 }}>You can review safety status, verified-self setup, profiles, triggers, and call history. Edit access is required to change settings, verify a phone, request a call, cancel a schedule, export, or remove data.</div>
        </div>
      )}

      {view === 'overview' && <section className={styles.currentStep} style={{'--outcall-hero':"url(/app-brand/outcall-hero.webp)"} as React.CSSProperties} aria-label="Your next callback setup step">
        <div><span className={styles.eyebrow}>OUTCALL / Your private callback / Next step</span>
          <h2>{completedChecks===4?'Review your verified callback setup':'Get your private callback ready'}</h2>
          <p>This opens a setup page or checklist. It does not send a code, place a call, or set a schedule.</p>
        </div>
        <Link href={nextAction.href}>{nextAction.label}</Link>
      </section>}

      <section id="outcall-readiness" className={styles.readiness} tabIndex={-1} style={{ ...cardStyle, marginBottom: space.lg }}>
        <header className={styles.readinessHeader}><div><span className={styles.eyebrow}>Verified-self calling</span><h2 style={{ marginTop: 7, fontSize: 20 }}>Readiness and safety</h2></div><span className={styles.checkCount}>{completedChecks} of 4 checks complete</span></header>
        <progress className={styles.progress} max={4} value={completedChecks} aria-label="Setup checks completed" />
        <div className={styles.checks}>
          <Status label="01 / Safety acknowledgement" ok={accepted} text={accepted ? 'Safety acknowledgement saved' : 'Review the safety acknowledgement'} />
          <Status label="02 / My verified destination" ok={!!callbackScope} text={callbackScope?`Verified ${callbackScope.phoneMasked}`:verified?'Masked destination receipt unavailable; review verification':'Mobile verification required'} />
          <Status label="03 / Private call message" ok={workspace.profiles.length > 0} text={workspace.profiles.length > 0 ? 'Rescue profile configured' : 'Add a rescue profile'} />
          <Status label="04 / Calling service policy" ok={providerReady} text={workspace.provider.name === 'test' ? 'Test mode: no real calls' : providerReady ? 'Calling setup authorized; provider connection not checked' : workspace.provider.configured ? 'Calling awaits activation' : 'Calling setup required'} />
        </div>
        <div className={styles.policyStrip} aria-label="Current allowed calling boundary"><ShieldCheck size={18} aria-hidden="true"/><div><strong>One verified-self destination.</strong><span> {workspace.safety.arbitraryDestinations===false?'Arbitrary destinations disabled. ':'Only the independently verified number can be used. '}{workspace.safety.recording===false?'Recording off. ':''}Not an emergency service.</span></div></div>
        {!accepted && (
          <button data-testid="button-outcall-accept-safety" style={{ ...button, marginTop: 16 }} disabled={!canWrite || !!busy}
            onClick={() => run('safety', moduleShellApi.outcall.acceptSafety, 'Safety acknowledgement saved.')}>
            <ShieldCheck size={16} /> I understand the safety limitations
          </button>
        )}
        {!providerReady && <p style={{ color: '#d29922', marginBottom: 0 }}>{workspace.provider.configured ? 'Calling is configured and awaiting controlled activation. Phone verification, calls, and SMS triggers are unavailable until activation is accepted.' : 'Phone verification and calling are not connected yet. You can prepare a profile; contact support to review service setup.'}</p>}
        {providerReady && workspace.provider.name === 'twilio' && <p style={{ color: semantic.textMuted, marginBottom: 0 }}>The configured resource policy permits requests, but this screen has not tested Twilio authentication or delivery. If a verification or callback fails, review the provider connection with support before retrying.</p>}
      </section>

      {view === 'overview' && <details className={styles.moreSteps}>
        <summary>All callback setup pages</summary>
        <nav className={styles.nextSteps} aria-label="Prepare your callback">
        <Link href={hrefFor('/verification')}><PhoneCall size={20} aria-hidden="true" /><strong>Verify your mobile</strong><span>Only your independently verified number can receive a call.</span><small>{verified ? 'Review verified destination' : 'Open mobile verification'}</small></Link>
        <Link href={hrefFor('/contacts')}><ShieldCheck size={20} aria-hidden="true" /><strong>Prepare a private profile</strong><span>Choose the neutral message you want to hear when a callback arrives.</span><small>{workspace.profiles.length ? 'Review rescue profiles' : 'Create a rescue profile'}</small></Link>
        <Link href={hrefFor('/schedules')}><CalendarClock size={20} aria-hidden="true" /><strong>Review call schedules</strong><span>See planned requests and cancel a scheduled callback before submission.</span><small>Open schedules</small></Link>
        </nav>
      </details>}

      {view==='overview'&&<nav className={styles.workActions} aria-label="Current call work">
        <Link href={hrefFor('/calls')}><PhoneCall size={19} aria-hidden="true"/><span><strong>Manage existing requests</strong><small>Check or cancel an exact scheduled callback.</small></span></Link>
        <Link href={hrefFor('/delivery')}><ShieldCheck size={19} aria-hidden="true"/><span><strong>Review retained delivery evidence</strong><small>Calling service results are not proof you answered.</small></span></Link>
        <Link href={hrefFor('/history')}><History size={19} aria-hidden="true"/><span><strong>Browse prior callback history</strong><small>Find existing saved requests without placing another.</small></span></Link>
      </nav>}
      {['overview','schedules','delivery','history','calls'].includes(view)&&!recordId&&workspace.settings?.tenantId===getActiveTenantId()&&typeof workspace.settings?.userId==='string'&&
        <OutCallWorkQueue tenantId={workspace.settings.tenantId} userId={workspace.settings.userId} openRecord={id=>router.push(hrefFor('/calls/'+encodeURIComponent(id)))}/>}
      {['delivery','history','calls'].includes(view)&&workspace.settings?.tenantId===getActiveTenantId()&&typeof workspace.settings?.userId==='string'&&
        <OutCallDeliveryOutcome key={workspace.settings.tenantId+':'+workspace.settings.userId+':'+(recordId??'')} tenantId={workspace.settings.tenantId} userId={workspace.settings.userId} calls={(recordId?calls.filter(c=>c.id===recordId):calls).map(c=>({id:String(c.id),scheduledAt:String(c.scheduledAt),status:String(c.status)}))} recordId={recordId} onRefresh={load} canWrite={canWrite}/>}
      {view==='delivery'&&<p><Link href={hrefFor('/history')}>Open complete call history and older requests</Link></p>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,300px),1fr))', gap: space.lg }}>
        {view === 'verification' && <section id="outcall-setup" tabIndex={-1} style={cardStyle}>
          <span className={styles.eyebrow}>Setup / Phone ownership</span><h2 style={{ marginTop: 5, fontSize: 20 }}>Verified mobile</h2>
          {verified ? <div className={styles.destinationCard}><CheckCircle2 size={22} aria-hidden="true"/><div><strong>{callbackScope?callbackScope.phoneMasked:'Masked receipt not confirmed'}</strong><small>{callbackScope?'Current workspace verification recorded '+new Date(callbackScope.phoneVerifiedAt).toLocaleString():'Reopen the verified workspace or contact support before requesting a callback.'}</small></div></div> : (
            <>
              <label>Mobile number, including country code<input type="tel" inputMode="tel" autoComplete="tel" data-testid="input-outcall-phone" style={input} value={phone} onChange={e => {setPhone(e.target.value);setVerificationCode('');setNotice('');setError('');}} placeholder="+1 555 123 4567" disabled={!canWrite||!!busy||!!verificationPhone} /></label>
              <p style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>Enter only your own mobile number. {workspace.provider.name==='test'?'This is test mode; no real SMS or telephone delivery is established.':'A one-time code can be requested when calling policy permits it. This is the only destination OutCall can call.'}</p>
              {workspace.provider.name === 'test' ? (
                <button data-testid="button-outcall-verify-phone" style={button} disabled={!canVerify}
                  onClick={() => {if(!canonicalPhone)return;void run('phone',async()=>{
                    const result=await moduleShellApi.outcall.verifyPhone(canonicalPhone,'000000');
                    if(!exactVerificationReceipt(canonicalPhone,result,'verified'))throw new Error('Phone ownership verification could not be confirmed.');
                  },'Phone ownership verified.');}}>
                  Verify phone
                </button>
              ) : !verificationPhone ? (
                <div style={{display:'grid',gap:10,marginTop:10}}>
                  <button type="button" data-testid="button-outcall-start-verification" style={{...button,minHeight:44}} disabled={!canVerify}
                    onClick={() => {if(!canonicalPhone||!canVerify||workspace.provider.name!=='twilio')return;void run('phone-start',async()=>{
                      const result=await moduleShellApi.outcall.startPhoneVerification(canonicalPhone);
                      if(!exactVerificationReceipt(canonicalPhone,result,'started'))throw new Error('The verification request could not be confirmed. No delivery is confirmed.');
                      setVerificationPhone(canonicalPhone);setVerificationOrigin('requested');setVerificationCode('');
                    },'Verification requested. SMS delivery is not confirmed.');}}>
                    Send verification code
                  </button>
                  <button type="button" data-testid="button-outcall-resume-verification"
                    style={{...button,minHeight:44,background:semantic.bg,color:semantic.text,border:`1px solid ${semantic.border}`}}
                    disabled={!canVerify||workspace.provider.name!=='twilio'} onClick={resumeVerification}>I already have a code</button>
                  <small style={{color:semantic.textMuted}}>Returning after a refresh or an unconfirmed send? Enter the same mobile number and use the code you received instead of requesting another.</small>
                </div>
              ) : (
                <div style={{display:'grid',gap:10,marginTop:10}}>
                  <p>{verificationOrigin==='existing'?<>Enter the code you already received for {maskedOutCallPhone(verificationPhone)}. No new SMS was requested.</>:
                    <>Verification requested for {maskedOutCallPhone(verificationPhone)}. Enter the code you receive.</>}</p>
                  <label>Verification code<input data-testid="input-outcall-verification-code" inputMode="numeric" autoComplete="one-time-code" style={input} value={verificationCode} onChange={e=>setVerificationCode(e.target.value)} disabled={!canWrite||!!busy} maxLength={10}/></label>
                  <button data-testid="button-outcall-confirm-verification" style={button}
                    disabled={!canVerify||workspace.provider.name!=='twilio'||canonicalPhone!==verificationPhone||!/^\d{4,10}$/.test(verificationCode)}
                    onClick={()=>{if(!verificationPhone||canonicalPhone!==verificationPhone)return;void run('phone-confirm',async()=>{
                      const result=await moduleShellApi.outcall.confirmPhoneVerification(verificationPhone,verificationCode);
                      if(!exactVerificationReceipt(verificationPhone,result,'verified'))throw new Error('Phone ownership verification could not be confirmed.');
                      setVerificationCode('');setVerificationPhone(null);setVerificationOrigin(null);setPhone('');
                    },'Phone ownership verified.');}}>Confirm</button>
                  <button type="button" style={button} disabled={!canWrite||!!busy} onClick={resetVerification}>Change number or request again</button>
                </div>
              )}
            </>
          )}
        </section>}

        {view === 'contacts' && <section id="outcall-profiles" tabIndex={-1} style={cardStyle}>
          <h2 style={{ marginTop: 0, fontSize: 18 }}>Rescue profile</h2>
          <p style={{ color: semantic.textMuted }}>OutCall has no arbitrary contact address book. Every profile can call only your independently verified mobile number.</p>
          {profileReview&&editingProfileId===profileReview.profile.id&&<section aria-label="Reviewed saved profile" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0,overflowWrap:'anywhere'}}>
            <strong>Editing current profile: {profileReview.profile.name} / version {profileReview.profile.version}</strong>
            <p>{profileReview.linkedActiveTriggers} active private triggers use this profile. Future triggers use the currently saved message; no phrase or message is sent here.</p>
            {profileReview.outstanding.length>0&&<><p>Outstanding requests must be checked or canceled before changing this profile. {profileReview.hasMore?'Showing first 20.':''}</p>
              {profileReview.outstanding.map(row=><Link key={row.id} href={hrefFor('/calls/'+encodeURIComponent(row.id))} style={{color:outCallLink,minHeight:44,display:'inline-flex',alignItems:'center'}}>{row.status} / {new Date(row.scheduledAt).toLocaleString()} / Open request {row.id.slice(-8)}</Link>)}</>}
            <button type="button" style={{...button,background:semantic.bg,color:semantic.text,border:`1px solid ${semantic.border}`}} disabled={!!busy}
             onClick={()=>void enterProfileEdit({id:editingProfileId})}>Refresh current profile review</button>
            <button type="button" style={{...button,background:semantic.bg,color:semantic.text,border:`1px solid ${semantic.border}`}} disabled={!!busy}
             onClick={()=>{setEditingProfileId('');setProfileReview(undefined);setProfile({name:'',message:''});}}>Stop editing profile</button>
          </section>}
          {!editingProfileId&&!pendingProfile&&<section aria-label="Private callback profile starter choices" style={{...cardStyle,display:'grid',gap:space.sm,minWidth:0}}>
            <strong>Prepare a neutral personal reminder</strong><p>Choose wording for your own verified mobile, then review or edit it before saving. No call, schedule, or trigger is created.</p>
            <div style={{display:'flex',gap:space.xs,flexWrap:'wrap'}}>{privateProfilePresets.map(item=><button type="button" key={item.name} style={{...button,minHeight:44,whiteSpace:'normal',background:semantic.bg,color:semantic.text,border:'1px solid '+semantic.border}} disabled={!canWrite||!!busy||!!profile.name.trim()||!!profile.message.trim()} onClick={()=>setProfile({name:item.name,message:item.message})}>Use {item.name.toLowerCase()}</button>)}</div>
            {(profile.name||profile.message)&&<small>Finish or clear this unsaved draft before choosing another.</small>}
            {(profile.name||profile.message)&&<button type="button" style={{...button,background:semantic.bg,color:semantic.text}} disabled={!!busy} onClick={()=>setProfile({name:'',message:''})}>Clear unsaved profile draft</button>}
          </section>}
          {pendingProfile&&<section aria-label="Unconfirmed private profile" style={{...cardStyle,minWidth:0}}><p>The exact saved profile is not confirmed. Recheck the saved record without creating another or requesting a call.</p><button type="button" style={{...button,minHeight:44}} disabled={!!busy||!canWrite} onClick={()=>run('profile-recheck',()=>recoverNewProfile(pendingProfile),'Exact saved private profile confirmed. No call or trigger changed.')}>Check exact saved profile</button><button type="button" style={{...button,background:semantic.bg,color:semantic.text}} disabled={!!busy} onClick={()=>{setPendingProfile(null);setProfile({name:'',message:''});}}>Close unconfirmed draft</button></section>}
          <input aria-label="Rescue profile name" data-testid="input-outcall-profile-name" style={input} value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} placeholder="Trusted callback" disabled={!canWrite||!!busy||!!pendingProfile||!!editingProfileId&&!profileReview?.canEdit} />
          <textarea aria-label="Neutral assistance message" data-testid="input-outcall-profile-message" style={{ ...input, minHeight: 88, marginTop: 10 }} value={profile.message} onChange={e => setProfile({ ...profile, message: e.target.value })} placeholder="A neutral, non-emergency message to play" disabled={!canWrite||!!busy||!!pendingProfile||!!editingProfileId&&!profileReview?.canEdit} />
          <button data-testid="button-outcall-create-profile" style={{ ...button, marginTop: 10 }} disabled={!canWrite || !!busy||!!pendingProfile||!!editingProfileId&&!profileReview?.canEdit||!profile.name.trim()||!profile.message.trim()}
            onClick={() => run('profile', async () => {
              if (editingProfileId){await saveReviewedProfile();return;}
              else await saveNewProfile();
              setEditingProfileId('');
              setProfile({ name: '', message: '' });
            }, editingProfileId ? 'Rescue profile updated.' : 'Rescue profile created.')}>
            <Plus size={16} /> {editingProfileId ? 'Save profile' : 'Create profile'}
          </button>
          <ActionList rows={workspace.profiles} empty="No rescue profiles yet." render={row => `${row.name} · ${row.language}`}
            secondaryActionLabel="Edit profile" onSecondaryAction={row => void enterProfileEdit(row)}
            secondaryActionEnabled={canWrite&&!busy&&!pendingProfile}
            actionLabel="Remove profile" actionEnabled={canWrite&&!busy&&!pendingProfile} onAction={row => run(`profile-${row.id}`, () => moduleShellApi.outcall.deleteProfile(row.id), 'Rescue profile removed.')} />
        </section>}

        {view === 'campaigns' && <section id="outcall-triggers" tabIndex={-1} style={cardStyle}>
          <h2 style={{ marginTop: 0, fontSize: 18 }}>Private SMS triggers</h2>
          <p style={{ color: semantic.textMuted }}>This is not a bulk outbound campaign. An exact private phrase can request one bounded call to your verified number.</p>
          <select aria-label="Rescue profile for trigger" style={input} value={trigger.profileId || workspace.profiles[0]?.id || ''} disabled={!canWrite}
            onChange={event => setTrigger({ ...trigger, profileId: event.target.value })}>
            {workspace.profiles.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
          <input aria-label="Private exact-match phrase" data-testid="input-outcall-trigger" style={{ ...input, marginTop: 10 }} type="password" autoComplete="off" value={trigger.phrase} onChange={e => setTrigger({ ...trigger, phrase: e.target.value })} placeholder="Private exact-match phrase" disabled={!canWrite} />
          <input style={{ ...input, marginTop: 10 }} value={trigger.neutralReply} onChange={e => setTrigger({ ...trigger, neutralReply: e.target.value })} aria-label="Neutral reply" disabled={!canWrite} />
          <button data-testid="button-outcall-create-trigger" style={{ ...button, marginTop: 10 }} disabled={!canWrite || !verified || workspace.profiles.length === 0 || !!busy}
            onClick={() => run('trigger', async () => {
              const input = { ...trigger, profileId: trigger.profileId || workspace.profiles[0].id };
              if (editingTriggerId) await moduleShellApi.outcall.updateTrigger(editingTriggerId, input);
              else await moduleShellApi.outcall.createTrigger(input);
              setEditingTriggerId('');
              setTrigger({ profileId: '', phrase: '', neutralReply: 'Request received.', delaySeconds: 0 });
            }, editingTriggerId ? 'Private trigger updated.' : 'Private trigger created.')}>
            <Plus size={16} /> Save trigger
          </button>
          <ActionList rows={workspace.triggers} empty="No private triggers yet." render={row => `Hidden phrase · ${row.delaySeconds}s delay · ${row.enabled ? 'enabled' : 'disabled'}`}
            secondaryActionLabel="Edit trigger" onSecondaryAction={row => {
              setEditingTriggerId(String(row.id));
              setTrigger({ profileId: String(row.profileId ?? ''), phrase: '', neutralReply: String(row.neutralReply ?? 'Request received.'), delaySeconds: Number(row.delaySeconds ?? 0) });
            }}
            secondaryActionEnabled={canWrite}
            actionLabel="Remove trigger" actionEnabled={canWrite} onAction={row => run(`trigger-${row.id}`, () => moduleShellApi.outcall.deleteTrigger(row.id), 'Private trigger removed.')} />
        </section>}

        {(scheduleForm||['calls','history'].includes(view)) && <section id="outcall-schedule" tabIndex={-1} style={{...cardStyle,minWidth:0,overflowWrap:'anywhere'}}>
          <span className={styles.eyebrow}>{scheduleForm?'Callback / Prepare and review':'Callback / Saved records'}</span><h2 style={{ marginTop: 5, fontSize: 20 }}>{view === 'history' ? 'Call delivery history' : view === 'calls' ? 'Call requests' : view === 'reminders' ? 'Exit-call reminders' : 'Schedule an exit call'}</h2>
          <p style={{ color: semantic.textMuted }}>Calls can only go to your verified number.</p>
          {scheduleForm && <>
          {workspaceWarning&&<div role="status"><p>{workspaceWarning}</p><button type="button" style={button} disabled={!!busy} onClick={()=>void load()}>Refresh callback readiness</button></div>}

          {confirmed&&<section aria-label="Confirmed callback request" style={{...cardStyle,marginBottom:space.md,display:'grid',gap:space.sm,overflowWrap:'anywhere'}}>
            <strong>Existing callback request accepted</strong>
            <p style={{margin:0}}>Scheduled for {new Date(confirmed.scheduledAt).toLocaleString()}. This is a saved request, not confirmation of telephone delivery.</p>
            <Link href={hrefFor('/calls/'+encodeURIComponent(confirmed.id))} style={{color:outCallLink,minHeight:44,display:'inline-flex',alignItems:'center'}}>Open accepted callback and check outcome</Link>
            <button type="button" style={{...button,background:semantic.bg,color:semantic.text,border:`1px solid ${semantic.border}`}} disabled={!!busy||scheduleUnresolved} onClick={()=>{setAcceptedCallback(undefined);setRunAt('');setQuickRunAt(null);setNotice('');}}>Prepare a separate callback</button>
          </section>}
          {!confirmed&&callbackScope&&selectedProfile&&<div className={styles.destinationCard} aria-label="Current callback selection"><PhoneCall size={22} aria-hidden="true"/><div><small>Current selection</small><strong>{callbackScope.phoneMasked} / {String(selectedProfile.name??'Named profile')}</strong><small>Only this verified destination will be called. The linked profile name is current, not a delivery receipt.</small>
          {reviewedProfileVersion!==null&&typeof selectedProfile.message==='string'&&<details><summary>Review the exact message before requesting a call</summary><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{selectedProfile.message}</p><small>Profile revision {reviewedProfileVersion}. A changed message is rejected before new request acceptance.</small></details>}</div></div>}
          {scheduleStorageBlocked&&<p role="status">Callback recovery storage is unavailable or inconsistent. No new callback will be requested until this is resolved.</p>}
          {scheduleUnresolved&&pendingSchedule.current&&<p role="status">Original request: {pendingSchedule.current.basis.phoneMasked} · {pendingSchedule.current.request.runAt?new Date(pendingSchedule.current.request.runAt).toLocaleString():'as soon as accepted'}. Check its record before changing the request.</p>}
          {verified&&<p>Verified callback destination: {callbackScope?.phoneMasked||'Number verified (masked receipt unavailable)'}</p>}
          <label>Rescue profile for callback<select aria-label="Rescue profile for callback" style={{...input,marginBottom:10}} value={scheduleProfile}
            disabled={!canWrite||!!busy||scheduleUnresolved||!!confirmed} onChange={event=>setScheduleProfile(event.target.value)}>
            <option value="">Choose a rescue profile</option>
            {scheduleProfile&&!scheduleProfileValid&&<option value={scheduleProfile} disabled>Previously selected profile unavailable</option>}
            {workspace.profiles.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>
          {scheduleUnresolved&&<button data-testid="button-outcall-check-original" style={{...button,marginBottom:10,background:semantic.bg,color:semantic.text,border:`1px solid ${semantic.border}`}}
            disabled={!originalOwnerValid||!!busy} onClick={async()=>{
              const original=pendingSchedule.current;
              if(!original||busy||!outCallScheduleOwnerMatches(original.basis,latestSettings.current,getActiveTenantId()))return;
              setBusy('check-original');setError('');setNotice('');
              try {
                const receipt=await moduleShellApi.outcall.requestStatus(original.request.idempotencyKey);
                if(pendingSchedule.current!==original||!outCallScheduleOwnerMatches(original.basis,latestSettings.current,getActiveTenantId())||
                   !exactOutCallScheduleReceipt(original.basis,original.request,receipt))
                  throw new Error('The original callback record could not be confirmed. No new request was sent.');
                const key=pendingOutCallOwnerKey(original.basis,original.basis.tenantId);
                if(!key||!clearPendingOutCall(outCallTabStorage(),key,original)){
                  setScheduleStorageBlocked(true);
                  throw new Error('Original callback exists, but the local recovery marker could not be cleared. No additional call was requested.');
                }
                const acceptedRecord=(receipt as {call:{id:string;scheduledAt:string;status:string}}).call;
                setAcceptedCallback({id:acceptedRecord.id,scheduledAt:acceptedRecord.scheduledAt,status:acceptedRecord.status,tenantId:original.basis.tenantId,userId:original.basis.userId});
                pendingSchedule.current=null;setScheduleUnresolved(false);setScheduleStorageBlocked(false);
                setNotice('Original callback request confirmed. No additional call was requested; check delivery history for its current status.');
                await load();
              }catch(failure){
                setError((failure as {status?:number}).status===404?'Original request not found yet. Keep the same request key; no new call was requested.':errorMessage(failure));
              }finally{setBusy('');}
            }}><Clock3 size={16}/>Check original callback</button>}
          {scheduleUnresolved&&!originalScopeValid&&<p role="status">The original verified account or mobile changed. Do not make a replacement callback request until the original is checked.</p>}
          {scheduleProfile&&!scheduleProfileValid&&<p role="status">The selected profile is no longer available. {scheduleUnresolved?'Only the same uncertain request may be retried.':'Choose another profile before requesting a call.'}</p>}
          <fieldset className={styles.timeChoices} disabled={!canWrite||scheduleUnresolved||!!busy||!!confirmed}>
            <legend>When to call</legend>
            <div className={styles.quickTimes} aria-label="Quick callback time choices">
              <button type="button" aria-pressed={!runAt} onClick={()=>{setRunAt('');setQuickRunAt(null);}}>Now</button>
              {[5,10,15,30].map(minutes=><button key={minutes} type="button" onClick={()=>{const draft=callbackQuickMinute(minutes);setRunAt(draft.local);setQuickRunAt(draft.iso);}}>In {minutes} min</button>)}
            </div>
            <label>Or choose a date and time<input type="datetime-local" aria-describedby="outcall-time-preview" style={input} value={runAt} onChange={event=>{setRunAt(event.target.value);setQuickRunAt(null);}} /></label>
            <p id="outcall-time-preview" aria-live="polite">{confirmed?'The accepted callback is shown above. Prepare a separate request to change these choices.':timeDraft.kind==='invalid'?'Choose a future time within 31 days.':timeDraft.kind==='scheduled'?`Selected: ${new Date(timeDraft.iso).toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'})} (your device time). No call requested yet.`:'As soon as accepted, after you press Call me now.'}</p>
          </fieldset>
          <button data-testid="button-outcall-schedule" style={button}
            disabled={!!confirmed||!canWrite||!accepted||!verified||!providerReady||scheduleStorageBlocked||!!workspaceWarning||(!scheduleUnresolved&&(!scheduleProfileValid||!callbackScope||timeDraft.kind==='invalid'))||(scheduleUnresolved&&!originalScopeValid)||!!busy||uncheckedCancellation!==null}
            onClick={() => run('call', async () => {
              if(confirmed)throw new Error('Open the accepted callback or explicitly prepare a separate request.');
              const retry = pendingSchedule.current !== null;
              if(workspaceWarning)throw new Error('Refresh current callback readiness before requesting a call.');
              if(!retry&&(!scheduleProfileValid||!callbackScope))throw new Error('Choose the exact rescue profile and verified mobile before requesting a call.');
              const draft=callbackTimeDraft(runAt,quickRunAt);
              if(!retry&&draft.kind==='invalid')throw new Error('Choose a future time within 31 days. No call was requested.');
              const original=pendingSchedule.current??{basis:callbackScope!,request:{
                profileId: scheduleProfile,
                idempotencyKey: versionedCallbackKey(reviewedProfileVersion,crypto.randomUUID()),
                ...(draft.kind==='scheduled' ? { runAt: draft.iso } : {}),
              }};
              if(!outCallScheduleScopeMatches(original.basis,latestSettings.current,getActiveTenantId()))
                throw new Error('The original verified account or mobile changed. Check the original request before proceeding.');
              const key=pendingOutCallOwnerKey(original.basis,original.basis.tenantId);
              if(!key||!savePendingOutCall(outCallTabStorage(),key,original)){
                setScheduleStorageBlocked(true);
                throw new Error('Could not preserve the exact callback request in this tab. No new call was requested.');
              }
              pendingSchedule.current=original;setScheduleUnresolved(true);setScheduleStorageBlocked(false);
              let acceptedRecord:{id:string;scheduledAt:string;status:string};
              try {
                const receipt=await moduleShellApi.outcall.schedule({...original.request,expectedPhoneMasked:original.basis.phoneMasked,
                  expectedPhoneVerifiedAt:new Date(original.basis.phoneVerifiedAt).toISOString()});
                if(pendingSchedule.current!==original||!outCallScheduleScopeMatches(original.basis,latestSettings.current,getActiveTenantId())||
                  !exactOutCallScheduleReceipt(original.basis,original.request,receipt))
                  throw new Error('The exact callback receipt could not be confirmed. Retry the same call request; do not create another.');
                const c=(receipt as {call:{id:string;scheduledAt:string;status:string}}).call;
                acceptedRecord={id:c.id,scheduledAt:c.scheduledAt,status:c.status};
              } catch (failure) {
                const status = (failure as { status?: number }).status;
                // An initial, definitive rejection permits correcting the
                // form. Once an earlier response was lost, retain that key
                // even if a later retry is denied after access changes.
                if (!retry && ((status != null && [400, 401, 403, 404, 422, 429].includes(status))||(status===409&&(failure as {code?:string}).code==='OUTCALL_PROFILE_REVIEW_CHANGED'))) {
                  if(pendingSchedule.current===original&&clearPendingOutCall(outCallTabStorage(),key,original)){
                    pendingSchedule.current=null;setScheduleUnresolved(false);setScheduleStorageBlocked(false);
                  }else{setScheduleStorageBlocked(true);}
                }
                throw failure;
              }
              if(!clearPendingOutCall(outCallTabStorage(),key,original)){
                setScheduleStorageBlocked(true);
                throw new Error('The original callback was accepted, but the recovery marker could not be cleared. Check the original record before requesting another.');
              }
              setAcceptedCallback({...acceptedRecord,tenantId:original.basis.tenantId,userId:original.basis.userId});
              pendingSchedule.current=null;setScheduleUnresolved(false);setScheduleStorageBlocked(false);
            }, 'Durable call request scheduled.')}>
            {runAt ? <CalendarClock size={16} /> : <PhoneCall size={16} />} {confirmed?'Callback request accepted':scheduleUnresolved ? 'Retry same call request' : runAt ? 'Schedule call' : 'Call me now'}
          </button></>}
          {selectedCall && <article data-testid="outcall-call-record" style={{ ...cardStyle, marginTop: 12 }}><strong>{selectedCall.destinationMasked}</strong><p style={{ color: semantic.textMuted }}>{callStatus(selectedCall)} · scheduled {new Date(selectedCall.scheduledAt).toLocaleString()}</p><small>Delivery status: {callStatus(selectedCall)}. A call appears as completed only after the calling service confirms it. Test-adapter records are labeled separately.</small><div style={{marginTop:8}}><button type="button" style={button} disabled={!!busy} onClick={()=>void load()}>Refresh callback record</button></div></article>}
          {selectedCall&&workspace.settings?.tenantId===getActiveTenantId()&&typeof workspace.settings?.userId==='string'&&
            <OutCallExactCancellation key={workspace.settings.userId+':'+selectedCall.id} tenantId={workspace.settings.tenantId} userId={workspace.settings.userId}
              id={String(selectedCall.id)} canWrite={canWrite} profileName={workspace.profiles.find(p=>p.id===selectedCall.profileId)?.name}
              onConfirmed={call=>{reflectCallStatus(call);void load();}}/>}
          {recordId&&!selectedCall&&<div role="status" style={{...cardStyle,marginTop:12}}><strong>The requested callback could not be opened.</strong><p>Check the same saved record again. This lookup makes no new call or cancellation.</p><button type="button" style={button} disabled={!!busy} onClick={()=>void load()}>Retry this callback record</button></div>}
          {recordId&&<Link href={hrefFor('/calls')} style={{color:outCallLink}}>Back to all callback requests</Link>}
          {view!=='overview'&&!recordId&&<ActionList rows={calls} empty="No call requests yet." render={row => `${row.destinationMasked} · ${callStatus(row)} · ${new Date(row.scheduledAt).toLocaleString()}`}
            secondaryActionLabel="Open call record" onSecondaryAction={row => router.push(hrefFor(`/calls/${row.id}`))}
            actionLabel="Cancel call" actionWhen={row => row.status === 'scheduled' && row.id !== uncheckedCancellation}
            actionEnabled={canWrite && !busy && uncheckedCancellation === null}
            onAction={row => void cancelOrCheck(row, false)}
            extra={row => row.id === uncheckedCancellation && <button type="button" style={{ ...button, marginTop: 6 }} disabled={!canWrite || !!busy} onClick={() => void cancelOrCheck(row, true)}>Check cancellation</button>} />}
          {view!=='overview'&&!recordId&&uncheckedCancellation && !calls.some(row => row.id === uncheckedCancellation) && <button type="button" style={{ ...button, marginTop: 6 }} disabled={!canWrite || !!busy} onClick={() => void cancelOrCheck({ id: uncheckedCancellation }, true)}>Check cancellation</button>}
          {view!=='overview'&&!recordId&&(olderHasMore ?? workspace.callsHasMore) && <button type="button" style={{ ...button, marginTop: 12 }} disabled={loadingOlder} onClick={() => void loadOlderCalls()}>{loadingOlder ? 'Loading older calls…' : 'Load older calls'}</button>}
        </section>}
      </div>

      {view === 'compliance' && <section id="outcall-privacy" tabIndex={-1} style={{ ...cardStyle, marginTop: space.lg }}>
        <h2 style={{ marginTop: 0, fontSize: 18 }}>Your privacy</h2>
        <p style={{ color: semantic.textMuted }}>Download a private copy of your OutCall data or remove it from this workspace. Your password is required for either action.</p>
        <label>Password<input type="password" autoComplete="current-password" style={{ ...input, maxWidth: 420 }} value={privacyPassword} onChange={event => setPrivacyPassword(event.target.value)} disabled={!canWrite} /></label>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
          <button style={{ ...button, background: semantic.bgPanel, border: `1px solid ${semantic.border}` }} disabled={!canWrite || !!busy || !privacyPassword} onClick={() => void exportData()}>
            <Download size={16} /> Download my data
          </button>
          <input aria-label="Deletion confirmation" style={{ ...input, maxWidth: 220 }} value={deleteConfirmation} onChange={event => setDeleteConfirmation(event.target.value)} placeholder="Type DELETE OUTCALL" disabled={!canWrite} />
          <button style={{ ...button, background: semantic.accentDanger }} disabled={!canWrite || !!busy || !privacyPassword || deleteConfirmation !== 'DELETE OUTCALL'}
            onClick={() => run('delete-data', () => moduleShellApi.outcall.deleteData(privacyPassword, deleteConfirmation), 'Your OutCall data was removed.')}>
            <Trash2 size={16} /> Remove my OutCall data
          </button>
        </div>
      </section>}

      {['compliance', 'settings'].includes(view) && <section id="outcall-safety-boundary" style={{ ...cardStyle, marginTop: space.lg }}>
        <h2 style={{ marginTop: 0, fontSize: 18 }}>Built for discreet exits</h2>
        <p style={{ color: semantic.textMuted, marginBottom: 0 }}>
          OutCall uses your verified number, keeps recording off, and never contacts emergency services. OutCall does not replace 911. If you are in immediate danger, call 911 or your local emergency number.
        </p>
      </section>}
    </section>
  );
}

function callStatus(call: Row): string {
  return call.failureCode === 'OUTCALL_PROVIDER_OUTCOME_UNKNOWN'
    ? 'Outcome unconfirmed — do not place a replacement call; contact support'
    : call.provider==='test'&&call.status==='completed'?'Test completed (no real phone call)':String(call.providerStatus || call.status).replaceAll('_', ' ');
}

function Status({ label,ok,text }: { label:string;ok:boolean;text:string }) {
  return <div className={styles.status} data-ready={ok}>
    {ok ? <CheckCircle2 size={19} color={semantic.accentSuccess} aria-hidden="true" /> : <AlertTriangle size={19} color="#e8b74f" aria-hidden="true" />}
    <span><small>{label} · {ok ? 'Ready' : 'Needs attention'}</small><strong>{text}</strong></span>
  </div>;
}

function ActionList({
  rows,
  empty,
  render,
  actionLabel,
  actionWhen,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  actionEnabled = true,
  secondaryActionEnabled = true,
  extra,
}: {
  rows: Row[];
  empty: string;
  render: (row: Row) => string;
  actionLabel: string;
  actionWhen?: (row: Row) => boolean;
  onAction: (row: Row) => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: (row: Row) => void;
  actionEnabled?: boolean;
  secondaryActionEnabled?: boolean;
  extra?: (row: Row) => React.ReactNode;
}) {
  if (!rows.length) return <p style={{ color: semantic.textMuted }}>{empty}</p>;
  return <ul className={styles.recordList}>{rows.map(row => <li key={row.id}>
    <div className={styles.recordDescription}><Clock3 size={16} aria-hidden="true"/><span>{render(row)}</span></div><div className={styles.recordActions}>
    {secondaryActionLabel && onSecondaryAction && <button type="button" aria-label={secondaryActionLabel} disabled={!secondaryActionEnabled} onClick={() => onSecondaryAction(row)}
      style={{ border: 0, background: 'transparent', color: outCallLink, cursor: 'pointer', fontWeight: 700 }}>
      {secondaryActionLabel}
    </button>}{' '}
    {(!actionWhen || actionWhen(row)) && <button type="button" aria-label={actionLabel} disabled={!actionEnabled} onClick={() => onAction(row)}
      style={{ border: 0, background: 'transparent', color: semantic.accentDanger, cursor: 'pointer', fontWeight: 700 }}>
      {actionLabel}
    </button>}{' '}
    {extra?.(row)}</div>
  </li>)}</ul>;
}
