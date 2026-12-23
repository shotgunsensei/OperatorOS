'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CalendarClock, CheckCircle2, Clock3, Download, Loader2, PhoneCall, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { moduleShellApi } from '@/lib/auth';
import { cardStyle, fontSize, radius, semantic, space } from '@/lib/design-tokens';
import type { OutCallRouteArea } from './OutCallRoute.contract';
import styles from './OutCallWorkspace.module.css';
import { OutCallRehearsal } from './VoiceRehearsal';
import { OutCallBusinessReminderPreview } from './OutCallBusinessReminderPreview';
import {normalizeOutCallPhone,maskedOutCallPhone,exactVerificationReceipt,initialCallbackProfile,validCallbackProfile} from './outcall-exact-setup';

type Row = Record<string, any>;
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
  const canonicalPhone=normalizeOutCallPhone(phone);
  const [profile, setProfile] = useState({ name: '', message: '' });
  const [editingProfileId, setEditingProfileId] = useState('');
  const [trigger, setTrigger] = useState({ profileId: '', phrase: '', neutralReply: 'Request received.', delaySeconds: 0 });
  const [editingTriggerId, setEditingTriggerId] = useState('');
  const [runAt, setRunAt] = useState('');
  const [scheduleProfile,setScheduleProfile]=useState('');
  const initializedScheduleProfile=useRef(false);
  const [privacyPassword, setPrivacyPassword] = useState('');
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const pendingSchedule = useRef<{ profileId: string; idempotencyKey: string; runAt?: string } | null>(null);
  const [scheduleUnresolved, setScheduleUnresolved] = useState(false);
  const [olderCalls, setOlderCalls] = useState<Row[]>([]);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [uncheckedCancellation, setUncheckedCancellation] = useState<string | null>(null);
  const confirmedCancellations = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      const next = await moduleShellApi.outcall.workspace() as Workspace;
      if (recordId && !next.calls.some(call => call.id === recordId)) {
        const record = await moduleShellApi.outcall.callRecord(recordId) as { call: Row };
        setOlderCalls([record.call]);
      }
      setWorkspace({ ...next, calls: next.calls.map(call => call.status === 'scheduled' && confirmedCancellations.current.has(call.id) ? { ...call, status: 'canceled' } : call) });
      setError('');
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [recordId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(()=>{
    if(!workspace||initializedScheduleProfile.current)return;
    initializedScheduleProfile.current=true;
    setScheduleProfile(initialCallbackProfile(workspace.profiles));
  },[workspace]);

  async function run(name: string, action: () => Promise<unknown>, success: string) {
    if (!canWrite || busy) return;
    setBusy(name); setError(''); setNotice('');
    try {
      await action();
      setNotice(success);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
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
  const canVerify=canWrite&&accepted&&providerReady&&!busy&&!!canonicalPhone;
  function resetVerification(){
    if(busy)return;
    setVerificationPhone(null);setVerificationCode('');setError('');setNotice('');
  }
  const completedChecks = [accepted, verified, hasProfile, providerReady].filter(Boolean).length;
  const prepareProfile = { href: hrefFor('/contacts'), label: 'Prepare a private profile' };
  const nextAction = !accepted ? { href: '#outcall-readiness', label: 'Review safety acknowledgement' }
    : !providerReady ? (hasProfile ? { href: '#outcall-readiness', label: 'See what is blocking calling' } : prepareProfile)
      : !verified ? { href: hrefFor('/verification'), label: 'Verify my mobile' }
        : !hasProfile ? prepareProfile
          : { href: hrefFor('/schedules'), label: 'Open verified-self call setup' };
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
    setBusy(`cancel-${row.id}`); setError(''); setNotice('');
    try {
      const result = (checkOnly
        ? await moduleShellApi.outcall.callRecord(row.id)
        : await moduleShellApi.outcall.cancel(row.id)) as { call?: Row } | null;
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
      setUncheckedCancellation(row.id);
      setNotice(checkOnly ? 'The exact call status could not be verified.' : 'Cancellation not confirmed. Check the call before taking another action.');
    } finally {
      setBusy('');
    }
  }

  async function loadOlderCalls() {
    if (loadingOlder || !calls.length) return;
    setLoadingOlder(true);
    try {
      const page = await moduleShellApi.outcall.callsPage(String(calls.at(-1)!.id)) as { calls: Row[]; hasMore: boolean };
      setOlderCalls(previous => [...previous, ...page.calls.filter(row => !previous.some(current => current.id === row.id))]);
      setOlderHasMore(page.hasMore);
    } catch (e) { setError(errorMessage(e)); }
    finally { setLoadingOlder(false); }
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

      {view === 'overview' && <section className={styles.currentStep} aria-label="Your next callback setup step">
        <div><span className={styles.eyebrow}>Next step</span>
          <h2>{completedChecks===4?'Review your verified callback setup':'Get your private callback ready'}</h2>
          <p>This opens a setup page or checklist. It does not send a code, place a call, or set a schedule.</p>
        </div>
        <Link href={nextAction.href}>{nextAction.label}</Link>
      </section>}

      <section id="outcall-readiness" className={styles.readiness} tabIndex={-1} style={{ ...cardStyle, marginBottom: space.lg }}>
        <header className={styles.readinessHeader}><div><span className={styles.eyebrow}>Verified-self calling</span><h2 style={{ marginTop: 7, fontSize: 20 }}>Readiness and safety</h2></div><span className={styles.checkCount}>{completedChecks} of 4 checks complete</span></header>
        <progress className={styles.progress} max={4} value={completedChecks} aria-label="Setup checks completed" />
        <div className={styles.checks}>
          <Status ok={accepted} text={accepted ? 'Safety acknowledgement saved' : 'Review the safety acknowledgement'} />
          <Status ok={verified} text={verified ? `Verified ${workspace.settings?.phoneMasked}` : 'Mobile verification required'} />
          <Status ok={workspace.profiles.length > 0} text={workspace.profiles.length > 0 ? 'Rescue profile configured' : 'Add a rescue profile'} />
          <Status ok={providerReady} text={workspace.provider.name === 'test' ? 'Test mode: no real calls' : providerReady ? 'Calling service connected' : workspace.provider.configured ? 'Calling awaits activation' : 'Calling setup required'} />
        </div>
        {!accepted && (
          <button data-testid="button-outcall-accept-safety" style={{ ...button, marginTop: 16 }} disabled={!canWrite || !!busy}
            onClick={() => run('safety', moduleShellApi.outcall.acceptSafety, 'Safety acknowledgement saved.')}>
            <ShieldCheck size={16} /> I understand the safety limitations
          </button>
        )}
        {!providerReady && <p style={{ color: '#d29922', marginBottom: 0 }}>{workspace.provider.configured ? 'Calling is configured and awaiting controlled activation. Phone verification, calls, and SMS triggers are unavailable until activation is accepted.' : 'Phone verification and calling are not connected yet. You can prepare a profile; contact support to review service setup.'}</p>}
      </section>

      {view === 'overview' && <OutCallRehearsal nextAction={nextAction} canWrite={canWrite} />}

      {view === 'overview' && <details className={styles.moreSteps}>
        <summary>All callback setup pages</summary>
        <nav className={styles.nextSteps} aria-label="Prepare your callback">
        <Link href={hrefFor('/verification')}><PhoneCall size={20} aria-hidden="true" /><strong>Verify your mobile</strong><span>Only your independently verified number can receive a call.</span><small>{verified ? 'Review verified destination' : 'Open mobile verification'}</small></Link>
        <Link href={hrefFor('/contacts')}><ShieldCheck size={20} aria-hidden="true" /><strong>Prepare a private profile</strong><span>Choose the neutral message you want to hear when a callback arrives.</span><small>{workspace.profiles.length ? 'Review rescue profiles' : 'Create a rescue profile'}</small></Link>
        <Link href={hrefFor('/schedules')}><CalendarClock size={20} aria-hidden="true" /><strong>Review call schedules</strong><span>See planned requests and cancel a scheduled callback before submission.</span><small>Open schedules</small></Link>
        </nav>
      </details>}

      {view === 'overview' && canWrite && <OutCallBusinessReminderPreview />}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,300px),1fr))', gap: space.lg }}>
        {view === 'verification' && <section id="outcall-setup" tabIndex={-1} style={cardStyle}>
          <h2 style={{ marginTop: 0, fontSize: 18 }}>Verified mobile</h2>
          {verified ? <p><CheckCircle2 size={16} /> {workspace.settings?.phoneMasked}</p> : (
            <>
              <label>Mobile number, including country code<input type="tel" inputMode="tel" autoComplete="tel" data-testid="input-outcall-phone" style={input} value={phone} onChange={e => {setPhone(e.target.value);setVerificationCode('');setNotice('');setError('');}} placeholder="+1 555 123 4567" disabled={!canWrite||!!busy||!!verificationPhone} /></label>
              <p style={{ color: semantic.textMuted, fontSize: fontSize.sm }}>We send a one-time code to confirm this is your number. It is the only destination OutCall can call.</p>
              {workspace.provider.name === 'test' ? (
                <button data-testid="button-outcall-verify-phone" style={button} disabled={!canVerify}
                  onClick={() => {if(!canonicalPhone)return;void run('phone',async()=>{
                    const result=await moduleShellApi.outcall.verifyPhone(canonicalPhone,'000000');
                    if(!exactVerificationReceipt(canonicalPhone,result,'verified'))throw new Error('Phone ownership verification could not be confirmed.');
                  },'Phone ownership verified.');}}>
                  Verify phone
                </button>
              ) : !verificationPhone ? (
                <button data-testid="button-outcall-start-verification" style={button} disabled={!canVerify}
                  onClick={() => {if(!canonicalPhone)return;void run('phone-start',async()=>{
                    const result=await moduleShellApi.outcall.startPhoneVerification(canonicalPhone);
                    if(!exactVerificationReceipt(canonicalPhone,result,'started'))throw new Error('The verification request could not be confirmed. No delivery is confirmed.');
                    setVerificationPhone(canonicalPhone);setVerificationCode('');
                  },'Verification requested. SMS delivery is not confirmed.');}}>
                  Send verification code
                </button>
              ) : (
                <div style={{display:'grid',gap:10,marginTop:10}}>
                  <p>Verification requested for {maskedOutCallPhone(verificationPhone)}. Enter the code you receive.</p>
                  <label>Verification code<input data-testid="input-outcall-verification-code" inputMode="numeric" autoComplete="one-time-code" style={input} value={verificationCode} onChange={e=>setVerificationCode(e.target.value)} disabled={!canWrite||!!busy} maxLength={10}/></label>
                  <button data-testid="button-outcall-confirm-verification" style={button}
                    disabled={!canVerify||workspace.provider.name!=='twilio'||canonicalPhone!==verificationPhone||!/^\d{4,10}$/.test(verificationCode)}
                    onClick={()=>{if(!verificationPhone||canonicalPhone!==verificationPhone)return;void run('phone-confirm',async()=>{
                      const result=await moduleShellApi.outcall.confirmPhoneVerification(verificationPhone,verificationCode);
                      if(!exactVerificationReceipt(verificationPhone,result,'verified'))throw new Error('Phone ownership verification could not be confirmed.');
                      setVerificationCode('');setVerificationPhone(null);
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
          <input aria-label="Rescue profile name" data-testid="input-outcall-profile-name" style={input} value={profile.name} onChange={e => setProfile({ ...profile, name: e.target.value })} placeholder="Trusted callback" disabled={!canWrite} />
          <textarea aria-label="Neutral assistance message" data-testid="input-outcall-profile-message" style={{ ...input, minHeight: 88, marginTop: 10 }} value={profile.message} onChange={e => setProfile({ ...profile, message: e.target.value })} placeholder="A neutral, non-emergency message to play" disabled={!canWrite} />
          <button data-testid="button-outcall-create-profile" style={{ ...button, marginTop: 10 }} disabled={!canWrite || !!busy}
            onClick={() => run('profile', async () => {
              if (editingProfileId) await moduleShellApi.outcall.updateProfile(editingProfileId, profile);
              else await moduleShellApi.outcall.createProfile(profile);
              setEditingProfileId('');
              setProfile({ name: '', message: '' });
            }, editingProfileId ? 'Rescue profile updated.' : 'Rescue profile created.')}>
            <Plus size={16} /> {editingProfileId ? 'Save profile' : 'Create profile'}
          </button>
          <ActionList rows={workspace.profiles} empty="No rescue profiles yet." render={row => `${row.name} · ${row.language}`}
            secondaryActionLabel="Edit profile" onSecondaryAction={row => {
              setEditingProfileId(String(row.id));
              setProfile({ name: String(row.name ?? ''), message: String(row.message ?? '') });
            }}
            secondaryActionEnabled={canWrite}
            actionLabel="Remove profile" actionEnabled={canWrite} onAction={row => run(`profile-${row.id}`, () => moduleShellApi.outcall.deleteProfile(row.id), 'Rescue profile removed.')} />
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

        {['schedules', 'calls', 'reminders', 'history'].includes(view) && <section id="outcall-schedule" tabIndex={-1} style={cardStyle}>
          <h2 style={{ marginTop: 0, fontSize: 18 }}>{view === 'history' ? 'Call delivery history' : view === 'calls' ? 'Call requests' : view === 'reminders' ? 'Exit-call reminders' : 'Schedule an exit call'}</h2>
          <p style={{ color: semantic.textMuted }}>Calls can only go to your verified number.</p>
          {['schedules', 'reminders'].includes(view) && <>
          {verified&&<p>Verified callback destination: {workspace.settings?.phoneMasked||'Number verified (masked receipt unavailable)'}</p>}
          <label>Rescue profile for callback<select aria-label="Rescue profile for callback" style={{...input,marginBottom:10}} value={scheduleProfile}
            disabled={!canWrite||!!busy||scheduleUnresolved} onChange={event=>setScheduleProfile(event.target.value)}>
            <option value="">Choose a rescue profile</option>
            {scheduleProfile&&!scheduleProfileValid&&<option value={scheduleProfile} disabled>Previously selected profile unavailable</option>}
            {workspace.profiles.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>
          {scheduleProfile&&!scheduleProfileValid&&<p role="status">The selected profile is no longer available. {scheduleUnresolved?'Only the same uncertain request may be retried.':'Choose another profile before requesting a call.'}</p>}
          <label>When to call (optional)<input type="datetime-local" style={{ ...input, marginBottom: 10 }} value={runAt} onChange={event => setRunAt(event.target.value)} disabled={!canWrite || scheduleUnresolved} /></label>
          <button data-testid="button-outcall-schedule" style={button}
            disabled={!canWrite||!accepted||!verified||!providerReady||(!scheduleUnresolved&&!scheduleProfileValid)||!!busy||uncheckedCancellation!==null}
            onClick={() => run('call', async () => {
              const retry = pendingSchedule.current !== null;
              if(!retry&&!scheduleProfileValid)throw new Error('Choose the exact rescue profile before requesting a call.');
              pendingSchedule.current ??= {
                profileId: scheduleProfile,
                idempotencyKey: crypto.randomUUID(),
                ...(runAt ? { runAt: new Date(runAt).toISOString() } : {}),
              };
              setScheduleUnresolved(true);
              try {
                await moduleShellApi.outcall.schedule(pendingSchedule.current);
              } catch (failure) {
                const status = (failure as { status?: number }).status;
                // An initial, definitive rejection permits correcting the
                // form. Once an earlier response was lost, retain that key
                // even if a later retry is denied after access changes.
                if (!retry && (status != null && [400, 401, 403, 404, 422, 429].includes(status))) {
                  pendingSchedule.current = null;
                  setScheduleUnresolved(false);
                }
                throw failure;
              }
              pendingSchedule.current = null;
              setScheduleUnresolved(false);
            }, 'Durable call request scheduled.')}>
            {runAt ? <CalendarClock size={16} /> : <PhoneCall size={16} />} {scheduleUnresolved ? 'Retry same call request' : runAt ? 'Schedule call' : 'Call me now'}
          </button></>}
          {selectedCall && <article data-testid="outcall-call-record" style={{ ...cardStyle, marginTop: 12 }}><strong>{selectedCall.destinationMasked}</strong><p style={{ color: semantic.textMuted }}>{callStatus(selectedCall)} · scheduled {new Date(selectedCall.scheduledAt).toLocaleString()}</p><small>Delivery status: {callStatus(selectedCall)}. A call appears as completed only after the calling service confirms it.</small></article>}
          <ActionList rows={calls} empty="No call requests yet." render={row => `${row.destinationMasked} · ${callStatus(row)} · ${new Date(row.scheduledAt).toLocaleString()}`}
            secondaryActionLabel="Open call record" onSecondaryAction={row => router.push(hrefFor(`/calls/${row.id}`))}
            actionLabel="Cancel call" actionWhen={row => row.status === 'scheduled' && row.id !== uncheckedCancellation}
            actionEnabled={canWrite && !busy && uncheckedCancellation === null}
            onAction={row => void cancelOrCheck(row, false)}
            extra={row => row.id === uncheckedCancellation && <button type="button" style={{ ...button, marginTop: 6 }} disabled={!canWrite || !!busy} onClick={() => void cancelOrCheck(row, true)}>Check cancellation</button>} />
          {uncheckedCancellation && !calls.some(row => row.id === uncheckedCancellation) && <button type="button" style={{ ...button, marginTop: 6 }} disabled={!canWrite || !!busy} onClick={() => void cancelOrCheck({ id: uncheckedCancellation }, true)}>Check cancellation</button>}
          {(olderHasMore ?? workspace.callsHasMore) && <button type="button" style={{ ...button, marginTop: 12 }} disabled={loadingOlder} onClick={() => void loadOlderCalls()}>{loadingOlder ? 'Loading older calls…' : 'Load older calls'}</button>}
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
    : String(call.providerStatus || call.status).replaceAll('_', ' ');
}

function Status({ ok, text }: { ok: boolean; text: string }) {
  return <div className={styles.status} data-ready={ok}>
    {ok ? <CheckCircle2 size={19} color={semantic.accentSuccess} aria-hidden="true" /> : <AlertTriangle size={19} color="#e8b74f" aria-hidden="true" />}
    <span><small>{ok ? 'Ready' : 'Needs attention'}</small><strong>{text}</strong></span>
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
  return <ul style={{ paddingLeft: 20, color: semantic.textMuted }}>{rows.map(row => <li key={row.id} style={{ marginTop: 8 }}>
    <Clock3 size={12} /> {render(row)}{' '}
    {secondaryActionLabel && onSecondaryAction && <button type="button" aria-label={secondaryActionLabel} disabled={!secondaryActionEnabled} onClick={() => onSecondaryAction(row)}
      style={{ border: 0, background: 'transparent', color: outCallLink, cursor: 'pointer', fontWeight: 700 }}>
      {secondaryActionLabel}
    </button>}{' '}
    {(!actionWhen || actionWhen(row)) && <button type="button" aria-label={actionLabel} disabled={!actionEnabled} onClick={() => onAction(row)}
      style={{ border: 0, background: 'transparent', color: semantic.accentDanger, cursor: 'pointer', fontWeight: 700 }}>
      {actionLabel}
    </button>}{' '}
    {extra?.(row)}
  </li>)}</ul>;
}
