'use client';

import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ClipboardCheck, Download, House, Link2, Plus, RefreshCw, ShieldCheck, Upload, Wrench } from 'lucide-react';
import { getActiveTenantId, moduleShellApi } from '@/lib/auth';
import { useAuth } from '@/components/AuthProvider';
import { useTenant } from '@/components/TenantProvider';
import {
  listSnapProofCaptures,
  queueSnapProofCapture,
  reconcileSnapProofCaptures,
  sameSnapProofCaptureScope,
  exactSnapProofGuidePin, recoverableSnapProofGuidePin, prepareSnapProofGuideRecovery,
  type SnapProofCaptureScope,
} from '@/lib/snapproof-offline-queue';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';
import SharedCustomerPicker from './SharedCustomerPicker';
import SnapProofTemplateHelp from './SnapProofTemplateHelp';
import {SnapProofEvidenceDownload} from './SnapProofEvidenceDownload';
import {SnapProofReportReview} from './SnapProofReportReview';
import {SnapProofReportReviewWork} from './SnapProofReportReviewWork';
import {SnapProofShareReview} from './SnapProofShareReview';
import { matchesSnapProofGuide, matchesSnapProofGuideFamily, snapProofGuideFamilies, type SnapProofGuideFamily } from './snapproof-guide-search';

export type SnapProofFieldTab =
  | 'customers'
  | 'jobs'
  | 'capture'
  | 'work'
  | 'costs'
  | 'templates'
  | 'team'
  | 'activity'
  | 'reports'
  | 'share'
  | 'exports'
  | 'branding';
type Row = Record<string, any>;
type CaptureBinding = { scope: SnapProofCaptureScope; current: () => boolean };
type ExportFormat='pdf'|'docx';
type ExportReceipt={id:string;reportId:string;filename:string;format:ExportFormat;contentType:string;byteLength:number;exportHash:string};
const exportTypes={pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'} as const;
function exactExportReceipt(row:Row|undefined, reportId:string, format:ExportFormat):row is ExportReceipt {
  return Boolean(row&&typeof row.id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.id)&&
    row.reportId===reportId&&(format==='pdf'||format==='docx')&&row.format===format&&row.contentType===exportTypes[format]&&
    typeof row.filename==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/.test(row.filename)&&row.filename.endsWith('.'+format)&&
    Number.isSafeInteger(row.byteLength)&&row.byteLength>0&&typeof row.exportHash==='string'&&/^[a-f0-9]{64}$/.test(row.exportHash));
}
async function saveExactExport(row:ExportReceipt,stillCurrent:()=>boolean){
  if(!stillCurrent())throw new Error('The workspace changed. Reopen the original report to download.');
  const blob=await moduleShellApi.snapproofos.downloadExport(row.id);
  if(blob.type!==row.contentType||blob.size!==row.byteLength)throw new Error('The download did not match the verified file type or size. No file was saved.');
  const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  const calculated=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  if(calculated!==row.exportHash)throw new Error('The download did not match its verified checksum. No file was saved.');
  if(!stillCurrent())throw new Error('The workspace changed. Reopen the original report to download.');
  saveBlob(blob,row.filename);
}

const colors = {
  panel: '#17191d',
  raised: '#202329',
  line: '#393d45',
  text: '#f5f5f5',
  muted: '#a6a9b0',
  red: '#dc2626',
  redSoft: '#3a1115',
  green: '#34d399',
};
const input: React.CSSProperties = {
  width: '100%',
  minHeight: 43,
  boxSizing: 'border-box',
  border: `1px solid ${colors.line}`,
  borderRadius: 6,
  background: '#111317',
  color: colors.text,
  padding: '10px 11px',
  font: 'inherit',
};
const button: React.CSSProperties = {
  minHeight: 42,
  border: 0,
  borderRadius: 6,
  background: colors.red,
  color: 'white',
  padding: '10px 15px',
  fontWeight: 850,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 7,
};
const quiet: React.CSSProperties = {
  ...button,
  background: colors.raised,
  border: `1px solid ${colors.line}`,
  color: colors.text,
};
const card: React.CSSProperties = {
  border: `1px solid ${colors.line}`,
  borderRadius: 8,
  background: colors.raised,
  padding: 16,
};
const grid: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,240px),1fr))',
  gap: 12,
};

const errorText = (error: any) =>
  error?.error || error?.message || 'SnapProofOS could not save that change.';
const money = (cents: unknown) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(
    Number(cents || 0) / 100,
  );
const base64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] || '');
    reader.readAsDataURL(file);
  });
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function SnapProofFieldWorkspace({
  tab,
  selectedJobId,
  selectedReportId,
  onSelectJob,
  onOpenJob = onSelectJob,
  onOpenCapture,
  canWrite = false,
  canManage = false,
}: {
  tab: SnapProofFieldTab;
  selectedJobId: string | null;
  selectedReportId?: string | null;
  onSelectJob: (id: string) => void;
  onOpenJob?: (id: string) => void;
  onOpenCapture?: (id: string) => void;
  canWrite?: boolean;
  canManage?: boolean;
}) {
  const { user, loading: authLoading, captureIdentity } = useAuth();
  const { activeTenant, loading: tenantLoading } = useTenant();
  const captureScope = useMemo<SnapProofCaptureScope | null>(() =>
    !authLoading && !tenantLoading && user?.id && activeTenant?.id
      ? { userId: user.id, tenantId: activeTenant.id } : null,
  [authLoading, tenantLoading, user?.id, activeTenant?.id]);
  const reportView=useRef({tab,selectedJobId});
  reportView.current={tab,selectedJobId};
  const currentScope = useRef(captureScope);
  currentScope.current = captureScope;
  const currentWrite = useRef(canWrite);
  currentWrite.current = canWrite;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const bindCapture = useCallback((): CaptureBinding | null => {
    if (!captureScope) return null;
    const ownsIdentity = captureIdentity(user);
    return { scope: captureScope, current: () => mounted.current && ownsIdentity()
      && sameSnapProofCaptureScope(captureScope, currentScope.current)
      && getActiveTenantId() === captureScope.tenantId };
  }, [captureIdentity, captureScope, user]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [jobs, setJobs] = useState<Row[]>([]);
  const [templates, setTemplates] = useState<Row[]>([]);
  const [team, setTeam] = useState<Row[]>([]);
  const [events, setEvents] = useState<Row[]>([]);
  const [branding, setBranding] = useState<Row>({});
  const [exports, setExports] = useState<Row[]>([]);
  const [savedDetail, setDetail] = useState<Row | null>(null);
  const detail = savedDetail?.job?.id === selectedJobId ? savedDetail : null;
  const detailReadVersion = useRef(0);
  const [detailUnavailable, setDetailUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [queued, setQueued] = useState(0);
  const [heldCaptures, setHeldCaptures] = useState(false);
  const [online, setOnline] = useState(typeof navigator === 'undefined' || navigator.onLine);
  const [lastShare, setLastShare] = useState<string | null>(null);

  const load = useCallback(async ({ keepWorkspace = false } = {}) => {
    if (!keepWorkspace) setLoading(true);
    setError(null);
    try {
      const tasks: Array<Promise<void>> = [];
      let loadedJobs: Row[] | null = null;
      const needsJobs = ['jobs', 'capture', 'work', 'costs', 'templates', 'reports', 'share', 'exports'].includes(tab);
      const needsCustomers = ['customers', 'jobs'].includes(tab);
      const needsTeam = tab === 'jobs';
      if (needsCustomers) tasks.push(moduleShellApi.snapproofos.customers().then(rows => setCustomers(rows.customers)));
      if (needsJobs) tasks.push(moduleShellApi.snapproofos.jobs().then(rows => {
        loadedJobs = rows.jobs;
        setJobs(rows.jobs);
      }));
      if (tab === 'templates') tasks.push(moduleShellApi.snapproofos.templates().then(rows => setTemplates(rows.templates)));
      if (needsTeam) tasks.push(moduleShellApi.snapproofos.team().then(rows => setTeam(rows.members || [])));
      if (tab === 'activity') tasks.push(moduleShellApi.snapproofos.activity().then(rows => setEvents(rows.events || [])));
      if (tab === 'branding') tasks.push(moduleShellApi.snapproofos.branding().then(value => setBranding(value.branding || {})));
      if (['reports', 'share', 'exports'].includes(tab)) tasks.push(moduleShellApi.snapproofos.listExports().then(rows => setExports(rows.exports)));
      if (tab === 'capture') tasks.push(listSnapProofCaptures(captureScope).then(queue => {
        if (!sameSnapProofCaptureScope(captureScope, currentScope.current)) return;
        setQueued(queue.items.length);
        setHeldCaptures(queue.held);
      }));
      await Promise.all(tasks);
      const jobRows = loadedJobs as Row[] | null;
      if (!jobRows) return;
      const current =
        selectedJobId && jobRows.some((item) => item.id === selectedJobId)
          ? selectedJobId
          : jobRows[0]?.id;
      if (current && !selectedJobId) onSelectJob(current);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setLoading(false);
    }
  }, [selectedJobId, onSelectJob, tab, captureScope]);
  const loadDetail = useCallback(async () => {
    const version=++detailReadVersion.current;
    setDetailUnavailable(false);
    if (!selectedJobId || !['jobs', 'capture', 'work', 'costs', 'templates', 'reports', 'share', 'exports'].includes(tab)) {
      setDetail(null);
      return;
    }
    const requestedTenant=getActiveTenantId();
    const current=()=>mounted.current&&detailReadVersion.current===version&&reportView.current.selectedJobId===selectedJobId&&reportView.current.tab===tab&&getActiveTenantId()===requestedTenant&&(captureScope===null?currentScope.current===null:sameSnapProofCaptureScope(captureScope,currentScope.current));
    try {
      const result=await moduleShellApi.snapproofos.job(selectedJobId);
      if(!current())return;
      if(result?.job?.id!==selectedJobId)throw Error('The requested job could not be verified.');
      setDetail(result);
    } catch (reason) {
      if(current()){setDetail(null);setDetailUnavailable(true);setError(errorText(reason));}
    }
  }, [selectedJobId, tab, captureScope]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    void loadDetail();
    return ()=>{detailReadVersion.current++;};
  }, [loadDetail]);
  useEffect(() => {
    if (!selectedReportId || !detail?.reports?.some((item: Row) => item.id === selectedReportId)) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`snapproof-field-report-${selectedReportId}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detail, selectedReportId]);
  const reconcile = useCallback(async () => {
    const binding = bindCapture();
    if (!binding?.current()) return;
    try {
      const queue = await listSnapProofCaptures(binding.scope);
      if (!binding.current()) return;
      setQueued(queue.items.length);
      setHeldCaptures(queue.held);
      const canWrite = currentWrite.current;
      if (!canWrite || !navigator.onLine) return;
      let receiptMismatch = false,guideChanged=false;
      const result = await reconcileSnapProofCaptures(binding.scope, async () => {
        if (!binding.current() || !currentWrite.current || !navigator.onLine) return false;
        // Catch a changed cookie/account in another tab as well as React state.
        // This check does not replace the upload endpoint's authorization.
        const response = await fetch('/api/auth/me', { credentials: 'include', cache: 'no-store' });
        if (!response.ok) return false;
        const identity = await response.json();
        return binding.current() && currentWrite.current
          && identity.user?.id === binding.scope.userId
          && identity.user?.currentTenantId === binding.scope.tenantId;
      }, async item => {
        const encoded=item.payload.contentBase64;
        if(typeof encoded!=='string'||!encoded.length)throw Error('Queued original bytes are unavailable.');
        // The server may strip JPEG APP1. Verify the original source fingerprint,
        // not merely the shape of its transformed attachment checksum.
        const raw=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
        let originalSha:string;
        try{originalSha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw.buffer as ArrayBuffer)),x=>x.toString(16).padStart(2,'0')).join('');}finally{raw.fill(0);}
        if(!binding.current()||!currentWrite.current||!navigator.onLine)throw Error('Capture ownership changed before upload.');
        const response = await moduleShellApi.snapproofos.uploadJobFile(item.jobId, {
          ...item.payload,
          ...(item.guideRecovery?{guideStep:item.guideRecovery.reviewed,guideRecovery:{originalGuide:item.guideRecovery.original,confirmed:true}}:{}),
          expectedCaptureIdentity: item.scope,
        }).catch(reason=>{if(reason?.code==='SNAPPROOF_CAPTURE_GUIDE_CHANGED')guideChanged=true;throw reason;});
        const file = response?.file;
        // Both creation and idempotent replay return the stored evidence row.
        // Tenant authorization is server-side; the response omits tenantId.
        if (typeof file?.id !== 'string' || !file.id || typeof file.attachmentId !== 'string' || !file.attachmentId ||
          file.caseId !== item.jobId || file.createdByUserId !== binding.scope.userId ||
          file.clientMutationId !== item.id || file.clientMutationId !== item.payload.clientMutationId ||
          (item.payload.guideStep&&!(item.guideRecovery?
            (matchingCaptureGuide(file.privacyMetadata?.captureGuide,item.guideRecovery.reviewed)&&matchingCaptureGuide(file.privacyMetadata?.captureGuideRecovery,item.guideRecovery.original))||
            (response.replayed===true&&matchingCaptureGuide(file.privacyMetadata?.captureGuide,item.guideRecovery.original)&&!file.privacyMetadata?.captureGuideRecovery):
            matchingCaptureGuide(file.privacyMetadata?.captureGuide,item.payload.guideStep)))||
          file.deletedAt !== null || file.privacyMetadata?.sourceSha256!==originalSha || typeof file.attachmentSha256 !== 'string' ||
          !/^[0-9a-f]{64}$/i.test(file.attachmentSha256)) {
          receiptMismatch = true;
          throw new Error('The exact evidence receipt could not be verified.');
        }
      });
      if (!binding.current()) return;
      setQueued(result.remaining);
      setHeldCaptures(result.held);
      if (result.completed) { await load(); await loadDetail(); }
      if(guideChanged&&binding.current())setError('A queued capture belongs to an earlier guide step. Its original file is held on this device and has not been relinked. Review the current job before a new capture.');
      else if (receiptMismatch && binding.current()) {
        setError('Upload not confirmed. Your original capture is still saved on this device. Use Retry to check the same capture.');
      }
    } catch (reason) {
      if (binding.current()) setError(errorText(reason));
    }
  }, [bindCapture, load, loadDetail]);
  useEffect(() => {
    const connected = () => {
      setOnline(true);
      void reconcile();
    };
    const disconnected = () => setOnline(false);
    window.addEventListener('online', connected);
    window.addEventListener('offline', disconnected);
    void reconcile();
    return () => {
      window.removeEventListener('online', connected);
      window.removeEventListener('offline', disconnected);
    };
  }, [reconcile]);
  async function mutate(task: () => Promise<unknown>, options?: { keepWorkspace?: boolean }) {
    setSaving(true);
    setError(null);
    try {
      await task();
      await load(options);
      await loadDetail();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  }
  const selected = detail?.job as Row | undefined;
  if (loading) return <State>Loading field operations…</State>;
  return (
    <section
      id={`snapproofos-${tab}`}
      data-testid="snapproofos-field-workspace"
      style={{ color: colors.text }}
    >
      {error && (
        <div
          role="alert"
          style={{
            ...card,
            background: colors.redSoft,
            borderColor: colors.red,
            color: '#fecaca',
            marginBottom: 14,
          }}
        >
          {error}
        </div>
      )}
      {selectedJobId&&detailUnavailable&&!detail&&<div role="status" style={{...card,marginBottom:14}}>The selected job is unavailable. No other job was opened instead. <button type="button" style={quiet} onClick={()=>void loadDetail()}>Retry selected job</button></div>}
      {!canWrite && (
        <div data-testid="snapproofos-field-read-only" role="status" style={{ ...card, borderColor: '#64748b', background: '#172033', color: '#e2e8f0', marginBottom: 14 }}>
          <strong>Read-only field workspace</strong>
          <div style={{ color: colors.muted, marginTop: 4 }}>You can inspect customers, jobs, proof, costs, reports, and downloads. Ask an organization administrator for edit access before capturing or changing field work.</div>
        </div>
      )}
      {!online && (
        <div role="status" style={{ ...card, borderColor: '#b45309', marginBottom: 14 }}>
          Offline capture mode is active. New photos remain on this device until a connection
          returns.
        </div>
      )}
      {heldCaptures && <div role="status" data-testid="snapproof-held-captures" style={{ ...card, marginBottom: 14 }}>
        Saved captures are held on this device and have not been deleted. Sign in to the original account and workspace to retry. Older captures without a recorded identity need manual recovery and will not upload automatically.
      </div>}
      {queued > 0 && (
        <div
          role="status"
          style={{
            ...card,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            marginBottom: 14,
          }}
        >
          <span>
            {queued} capture{queued === 1 ? '' : 's'} waiting to upload
          </span>
          <button style={quiet} onClick={() => void reconcile()} disabled={!canWrite || !online}>
            <RefreshCw size={15} />
            Retry
          </button>
        </div>
      )}
      {tab === 'customers' && (
        <Customers customers={customers} saving={saving} mutate={mutate} canWrite={canWrite} canManage={canManage} />
      )}{' '}
      {tab === 'jobs' && (
        <Jobs
          customers={customers}
          jobs={jobs}
          team={team}
          selected={selected}
          selectedJobId={selectedJobId}
          onSelect={onOpenJob}
          saving={saving}
          mutate={mutate}
          canWrite={canWrite}
          canManage={canManage}
          bindCapture={bindCapture}
          onOpenCapture={onOpenCapture}
          onGuideComplete={async()=>{await load({keepWorkspace:true});await loadDetail();}}
        />
      )}{' '}
      {tab === 'capture' && (
        <Capture
          key={`${captureScope?.tenantId ?? ''}:${captureScope?.userId ?? ''}`}
          jobs={jobs}
          detail={detail}
          selectedJobId={selectedJobId}
          onSelect={onSelectJob}
          saving={saving}
          bindCapture={bindCapture}
          bindDownload={(jobId)=>{const binding=bindCapture();return ()=>Boolean(binding?.current()&&reportView.current.tab==='capture'&&reportView.current.selectedJobId===jobId);}}
          reconcile={reconcile}
          queuedCaptureCount={queued}
          mutate={mutate}
          canWrite={canWrite && Boolean(captureScope)}
        />
      )}{' '}
      {tab === 'work' && (
        <Work
          key={`${captureScope?.tenantId??''}:${captureScope?.userId??''}:${selectedJobId??''}`}
          jobs={jobs}
          detail={detail}
          selectedJobId={selectedJobId}
          onSelect={onSelectJob}
          saving={saving}
          mutate={mutate}
          canWrite={canWrite}
          canManage={canManage}
          bindCapture={bindCapture}
          bindReviewJob={(jobId)=>{const b=bindCapture();return ()=>Boolean(b?.current()&&reportView.current.tab==='work'&&reportView.current.selectedJobId===jobId);}}
        />
      )}{' '}
      {tab === 'costs' && (
        <Costs
          key={JSON.stringify([captureScope,selectedJobId])}
          bindCapture={bindCapture}
          jobs={jobs}
          detail={detail}
          selectedJobId={selectedJobId}
          onSelect={onSelectJob}
          saving={saving}
          mutate={mutate}
          canWrite={canWrite}
        />
      )}{' '}
      {tab === 'templates' && (
        <Templates
          key={JSON.stringify(captureScope)}
          ownsWorkspace={() => currentWrite.current && Boolean(bindCapture()?.current())}
          jobs={jobs}
          templates={templates}
          saving={saving}
          mutate={(task) => void mutate(task, { keepWorkspace: true })}
          onOpenCapture={onOpenCapture && captureScope ? (id) => { if (bindCapture()?.current()) onOpenCapture(id); } : undefined}
          canWrite={canWrite}
          canManage={canManage}
        />
      )}{' '}
      {tab === 'team' && <Team rows={team} />} {tab === 'activity' && <Activity rows={events} />}{' '}
      {tab === 'branding' && <Branding value={branding} saving={saving} mutate={mutate} canManage={canManage} />}{' '}
      {lastShare && (
        <div style={{ ...card, marginTop: 14, borderColor: colors.green }}>
          <strong>Secure link created</strong>
          <p style={{ color: colors.muted }}>
            This token is shown once. Copy it before leaving this page.
          </p>
          <input
            aria-label="New secure share URL"
            readOnly
            value={`${window.location.origin}${lastShare}`}
            style={input}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      )}
      {tab==='reports'&&canManage&&canWrite&&<SnapProofReportReviewWork key={JSON.stringify(captureScope)} canManage={canManage} canWrite={canWrite} saving={saving} onRecorded={()=>void loadDetail()}/>}
      {['reports', 'share', 'exports'].includes(tab) && !selected && (
        <State>{canWrite ? 'Create or select a job before generating a report, export, or secure share.' : 'Select a job to review its reports, exports, and secure shares.'}</State>
      )}
      {['reports', 'share', 'exports'].includes(tab) && selected && (
        <Reports
          key={JSON.stringify([captureScope,selectedJobId])}
          bindDownload={(jobId,needsWrite=false)=>{
            const binding=bindCapture();
            return ()=>Boolean(binding?.current()&&reportView.current.tab===tab&&reportView.current.selectedJobId===jobId&&
              (!needsWrite||currentWrite.current));
          }}
          detail={detail}
          exports={exports}
          saving={saving}
          mutate={(task)=>void mutate(task,{keepWorkspace:true})}
          setLastShare={setLastShare}
          canWrite={canWrite}
          canManage={canManage}
          selectedReportId={selectedReportId}
        />
      )}
    </section>
  );
}

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div style={{ borderLeft: `4px solid ${colors.red}`, paddingLeft: 12, marginBottom: 16 }}>
        <h2 style={{ margin: '0 0 4px', fontSize: 24 }}>{title}</h2>
        <p style={{ margin: 0, color: colors.muted }}>{description}</p>
      </div>
      {children}
    </div>
  );
}
function State({ children }: { children: React.ReactNode }) {
  return <div style={{ ...card, color: colors.muted }}>{children}</div>;
}
function Label({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'grid', gap: 5, color: colors.muted, fontSize: 12, fontWeight: 750 }}>
      {name}
      {children}
    </label>
  );
}
function Text({
  name,
  value,
  set,
  required,
  type = 'text',
  inputMode,
}: {
  name: string;
  value: string;
  set: (value: string) => void;
  required?: boolean;
  type?: string;
  inputMode?: 'decimal'|'numeric';
}) {
  return (
    <Label name={name}>
      <input
        aria-label={name}
        type={type}
        inputMode={inputMode}
        required={required}
        value={value}
        onChange={(event) => set(event.target.value)}
        style={input}
      />
    </Label>
  );
}
function Select({
  name,
  value,
  set,
  rows,
  required,
}: {
  name: string;
  value: string;
  set: (value: string) => void;
  rows: Array<[string, string]>;
  required?: boolean;
}) {
  return (
    <Label name={name}>
      <select
        aria-label={name}
        required={required}
        value={value}
        onChange={(event) => set(event.target.value)}
        style={input}
      >
        <option value="">Select…</option>
        {rows.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </Label>
  );
}
function Submit({ saving, label, disabled = false }: { saving: boolean; label: string; disabled?: boolean }) {
  return (
    <button type="submit" style={button} disabled={saving || disabled}>
      <Plus size={15} />
      {saving ? 'Saving…' : label}
    </button>
  );
}
function Form({
  children,
  onSubmit,
}: {
  children: React.ReactNode;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <form onSubmit={onSubmit} style={{ ...card, ...grid, alignItems: 'end', marginBottom: 16 }}>
      {children}
    </form>
  );
}
function Status({ value }: { value: string }) {
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 900,
        textTransform: 'uppercase',
        letterSpacing: 0.6,
        display: 'inline-flex',
        alignItems: 'center',
        justifySelf: 'start',
        borderRadius: 99,
        padding: '4px 8px',
        border: '1px solid '+(['completed','approved','clean'].includes(value)?'#467b65':['in_review','pending','submitted'].includes(value)?'#8d7448':value==='rejected'||value==='infected'?'#a75259':'#52616a'),
        background: ['completed','approved','clean'].includes(value)?'#173b30':['in_review','pending','submitted'].includes(value)?'#382e1f':value==='rejected'||value==='infected'?'#431d25':'#27353c',
        color: ['completed','approved','clean'].includes(value)?'#9de6bb':['in_review','pending','submitted'].includes(value)?'#ffd58a':value==='rejected'||value==='infected'?'#ffb5ba':'#d2dfe6',
      }}
    >
      {value.replaceAll('_', ' ')}
    </span>
  );
}

function Customers({
  customers,
  saving,
  mutate,
  canWrite,
  canManage,
}: {
  customers: Row[];
  saving: boolean;
  mutate: (task: () => Promise<unknown>) => void;
  canWrite: boolean;
  canManage: boolean;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [directoryOrganizationId, setDirectoryOrganizationId] = useState('');
  const [phone, setPhone] = useState('');
  const [search, setSearch] = useState('');
  const visibleCustomers = customers.filter((item) =>
    [item.sharedCustomer?.name ?? item.name, item.company, item.sharedCustomer?.email ?? item.email]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(search.toLowerCase())),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite) return;
    void mutate(async () => {
      await moduleShellApi.snapproofos.createCustomer({
        directoryOrganizationId: directoryOrganizationId || null,
        name,
        email: email || null,
        company: company || null,
        phone: phone || null,
      });
      setName('');
      setEmail('');
      setCompany('');
      setPhone('');
      setDirectoryOrganizationId('');
    });
  };
  return (
    <Section
      title="Customers"
      description="Customer history stays attached to every field job and approved report."
    >
      {canWrite && <Form onSubmit={submit}>
        <SharedCustomerPicker moduleSlug="snapproofos" value={directoryOrganizationId} onSelect={customer => {
          setDirectoryOrganizationId(customer?.id ?? '');
          setName(customer?.name ?? ''); setEmail(customer?.email ?? ''); setPhone(customer?.phone ?? '');
        }} />
        {!directoryOrganizationId && <>
        <Text name="Customer name" value={name} set={setName} required />
        <Text name="Company" value={company} set={setCompany} />
        <Text name="Email" value={email} set={setEmail} type="email" />
        <Text name="Phone" value={phone} set={setPhone} />
        </>}
        <Submit saving={saving} label={directoryOrganizationId ? "Use shared customer" : "Create customer"} />
      </Form>}
      <div style={{ ...card, marginBottom: 16 }}>
        <Text name="Search customers" value={search} set={setSearch} />
      </div>
      <div style={grid}>
        {visibleCustomers.length ? (
          visibleCustomers.map((item) => (
            <article key={item.id} style={card}>
              <h3 style={{ margin: '0 0 5px' }}>{item.sharedCustomer?.name ?? item.name}</h3>
              {item.sharedCustomer && <p style={{ color: colors.muted }}>Shared customer: current contact details</p>}
              <div style={{ color: colors.muted }}>{item.company || 'Independent customer'}</div>
              <p>
                {(item.sharedCustomer ? item.sharedCustomer.email : item.email) || 'No email'} · {(item.sharedCustomer ? item.sharedCustomer.phone : item.phone) || 'No phone'}
              </p>
              <strong>{item.jobCount || 0} jobs</strong>
              {canManage && <div style={{ marginTop: 12 }}>
                <button
                  style={quiet}
                  disabled={saving}
                  onClick={() =>
                    void mutate(() => moduleShellApi.snapproofos.archiveCustomer(item.id))
                  }
                >
                  Archive customer
                </button>
              </div>}
            </article>
          ))
        ) : (
          <State>No customers yet.</State>
        )}
      </div>
    </Section>
  );
}

function Jobs({
  customers,
  jobs,
  team,
  selected,
  selectedJobId,
  onSelect,
  saving,
  mutate,
  canWrite,canManage,bindCapture,onOpenCapture,onGuideComplete,
}: {
  customers: Row[];
  jobs: Row[];
  team: Row[];
  selected?: Row;
  selectedJobId: string | null;
  onSelect: (id: string) => void;
  saving: boolean;
  mutate: (task: () => Promise<unknown>) => void;
  canWrite: boolean;
  canManage:boolean;bindCapture:()=>CaptureBinding|null;onOpenCapture?:(id:string)=>void;onGuideComplete:()=>Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [customerId, setCustomer] = useState('');
  const [location, setLocation] = useState('');
  const [jobType, setJobType] = useState('field_service');
  const [assignedToId, setAssignedToId] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const visibleJobs = jobs.filter(
    (item) =>
      (!status || item.status === status) &&
      (!search ||
        [item.reference, item.title, item.customerName, item.assigneeName]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(search.toLowerCase()))),
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite) return;
    void mutate(async () => {
      const result = await moduleShellApi.snapproofos.createJob({
        title,
        customerId: customerId || null,
        siteAddress: location || null,
        jobType,
        assignedToId: assignedToId || null,
        clientMutationId: crypto.randomUUID(),
        sourceContext: { captureChannel: 'operatoros_web' },
      });
      setTitle('');
      setLocation('');
      setAssignedToId('');
      onSelect(result.job.id);
    });
  };
  return (
    <Section
      title="Jobs"
      description="Schedule, assign, document, complete, review, and archive field work without losing proof history."
    >
      {canWrite && <Form onSubmit={submit}>
        <Text name="Job title" value={title} set={setTitle} required />
        <Select
          name="Customer"
          value={customerId}
          set={setCustomer}
          rows={customers.map((item) => [item.id, item.name])}
        />
        <Text name="Location" value={location} set={setLocation} />
        <Text name="Job type" value={jobType} set={setJobType} required />
        <Select
          name="Assignee"
          value={assignedToId}
          set={setAssignedToId}
          rows={team.map((item) => [item.id, item.name || item.email])}
        />
        <Submit saving={saving} label="Create job" />
      </Form>}
      <div style={{ ...card, ...grid, marginBottom: 16 }}>
        <Text name="Search jobs" value={search} set={setSearch} />
        <Select
          name="Filter by status"
          value={status}
          set={setStatus}
          rows={['draft', 'in_progress', 'completed', 'archived'].map((value) => [
            value,
            value.replaceAll('_', ' '),
          ])}
        />
      </div>
      <div className="snapproof-job-layout">
        <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
          {visibleJobs.map((item) => (
            <button
              key={item.id}
              onClick={() => onSelect(item.id)}
              style={{
                ...quiet,
                textAlign: 'left',
                display: 'block',
                borderColor: item.id === selectedJobId ? colors.red : colors.line,
              }}
            >
              <strong>{item.reference}</strong>
              <div>{item.title}</div>
              <Status value={item.status} />
            </button>
          ))}
        </div>
        {selected&&selected.id===selectedJobId ? (
          <article style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <small style={{ color: '#fca5a5' }}>{selected.reference}</small>
                <h3>{selected.title}</h3>
              </div>
              <Status value={selected.status} />
            </div>
            <p style={{ color: colors.muted }}>{selected.description || 'No job description.'}</p>
            <div style={grid}>
              <span>
                <small>Customer</small>
                <br />
                <strong>{selected.customerName || 'Unassigned'}</strong>
              </span>
              <span>
                <small>Location</small>
                <br />
                <strong>{selected.siteAddress || 'Not set'}</strong>
              </span>
              <span>
                <small>Assignee</small>
                <br />
                <strong>{selected.assigneeName || 'Unassigned'}</strong>
              </span>
              <span>
                <small>Proof review</small>
                <br />
                <Status value={selected.proofStatus} />
              </span>
            </div>
            {canManage&&canWrite&&selected.templateId&&['draft','in_progress','completed'].includes(selected.status)&&<GuideCloseout key={selected.id} job={selected} saving={saving} bindCapture={bindCapture} onOpenCapture={onOpenCapture} onComplete={onGuideComplete}/>}
            {canWrite && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 15 }}>
              {selected.status === 'draft' && (
                <button
                  style={button}
                  onClick={() =>
                    void mutate(() =>
                      moduleShellApi.snapproofos.updateJob(selected.id, { status: 'in_progress' }),
                    )
                  }
                >
                  Start job
                </button>
              )}
              {selected.status === 'in_progress' && (
                <button
                  style={button}
                  onClick={() =>
                    void mutate(() =>
                      moduleShellApi.snapproofos.updateJob(selected.id, { status: 'completed' }),
                    )
                  }
                >
                  {canManage&&selected.templateId?'Mark work complete without guide review':'Mark field work complete'}
                </button>
              )}
              {selected.status === 'completed' && (
                <button
                  style={quiet}
                  onClick={() =>
                    void mutate(() => moduleShellApi.snapproofos.submitCase(selected.id))
                  }
                >
                  Submit proof for review
                </button>
              )}
              {selected.status !== 'archived' && (
                <button
                  style={quiet}
                  onClick={() =>
                    void mutate(() =>
                      moduleShellApi.snapproofos.updateJob(selected.id, { status: 'archived' }),
                    )
                  }
                >
                  Archive job
                </button>
              )}
            </div>}
          </article>
        ) : (
          <State>Select a job.</State>
        )}
      </div>
    </Section>
  );
}

type GuideReadinessView={jobId:string;version:number;jobStatus:string;proofStatus:string;templateId:string;templateVersion:number;templateName:string;steps:{stepKey:string;label:string;cleanCount:number;otherCount:number}[];missing:number;reviewDigest:string;canComplete:boolean};
type GuideCompletionIntent={commandId:string;expectedVersion:number;reviewDigest:string;confirmed:true;expectedActorId:string;expectedTenantId:string};
function GuideCloseout({job,saving,bindCapture,onOpenCapture,onComplete}:{job:Row;saving:boolean;bindCapture:()=>CaptureBinding|null;onOpenCapture?:(id:string)=>void;onComplete:()=>Promise<void>}){
 const {user,captureIdentity}=useAuth(),[review,setReview]=useState<GuideReadinessView|null>(null),[checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const scope=JSON.stringify([job.id,job.version,job.templateId,user?.id,getActiveTenantId()]),latest=useRef(scope);latest.current=scope;
 const intent=useRef<GuideCompletionIntent|null>(null),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{const clear=()=>{setReview(null);setChecked(false);setNotice('');intent.current=null;};clear();const hide=()=>{if(document.visibilityState!=='visible')clear();};window.addEventListener('offline',clear);window.addEventListener('storage',clear);document.addEventListener('visibilitychange',hide);return()=>{window.removeEventListener('offline',clear);window.removeEventListener('storage',clear);document.removeEventListener('visibilitychange',hide);};},[scope]);
 const visible=(binding:CaptureBinding,identity:()=>boolean)=>mounted.current&&binding.current()&&identity()&&latest.current===scope&&document.visibilityState==='visible'&&navigator.onLine;
 async function open(){
  const binding=bindCapture();if(!user||!binding?.current()||busy||saving||intent.current||!navigator.onLine)return;
  const identity=captureIdentity(user);setBusy(true);setReview(null);setChecked(false);setNotice('');
  try{const v=await moduleShellApi.snapproofos.guideReadiness(job.id) as GuideReadinessView;
   if(!visible(binding,identity))return;
   if(v.jobId!==job.id||v.version!==job.version||v.templateId!==job.templateId||!Number.isSafeInteger(v.templateVersion)||!Array.isArray(v.steps)||v.steps.length<1||v.steps.length>40||new Set(v.steps.map(x=>x.stepKey)).size!==v.steps.length||v.steps.some(x=>typeof x.label!=='string'||!Number.isSafeInteger(x.cleanCount)||x.cleanCount<0||!Number.isSafeInteger(x.otherCount)||x.otherCount<0)||v.missing!==v.steps.filter(x=>x.cleanCount===0).length||!/^[a-f0-9]{64}$/.test(v.reviewDigest)||typeof v.canComplete!=='boolean'||v.canComplete&&(v.missing!==0||v.jobStatus!=='in_progress'||!['draft','collecting'].includes(v.proofStatus)))throw Error();
   setReview(v);
  }catch{if(visible(binding,identity))setNotice('Current guide review unavailable. Reload the exact job before completing work.');}finally{if(mounted.current)setBusy(false);}
 }
 async function complete(recover=false){
  const binding=bindCapture();if(!user||!binding?.current()||busy||saving||!navigator.onLine)return;
  if(!recover){if(!review?.canComplete||!checked||intent.current)return;intent.current={commandId:crypto.randomUUID(),expectedVersion:review.version,reviewDigest:review.reviewDigest,confirmed:true,expectedActorId:binding.scope.userId,expectedTenantId:binding.scope.tenantId};}
  const p=intent.current;if(!p||p.expectedActorId!==binding.scope.userId||p.expectedTenantId!==binding.scope.tenantId)return;
  const identity=captureIdentity(user);setBusy(true);setNotice('');setChecked(false);
  try{const r=await moduleShellApi.snapproofos.completeReviewedGuide(job.id,p);
   if(!visible(binding,identity))return;
   if(r.jobId!==job.id||r.commandId!==p.commandId||r.expectedVersion!==p.expectedVersion||r.completedVersion!==p.expectedVersion+1||r.reviewDigest!==p.reviewDigest||typeof r.receiptId!=='string'||r.currentStatus!=='completed')throw Error();
   intent.current=null;setReview(null);setNotice('Reviewed field work marked complete. Proof review and approval remain separate.');await onComplete();
  }catch(reason){if(visible(binding,identity)){if((reason as Row)?.code==='SNAPPROOF_GUIDE_REVIEW_CHANGED'){intent.current=null;setReview(null);setNotice('Current job or evidence changed. Reopen guide review before completing.');}else setNotice('Completion not confirmed. Recover the same reviewed command before another action.');}}finally{if(mounted.current)setBusy(false);}
 }
 return <section aria-label="Reviewed guide closeout" style={{...card,display:'grid',gap:8,marginTop:12,minWidth:0,overflowWrap:'anywhere'}}>
  <h4 style={{margin:0}}>Reviewed guide closeout</h4><p>Check captured files for this exact attached guide. Clean scanning is not verification of the work itself. Only mark field work complete after personally reviewing the actual work and evidence.</p>
  <button type="button" style={{...quiet,minHeight:44}} disabled={busy||saving||!!intent.current} onClick={()=>void open()}>Review current capture coverage</button>
  {review&&<><strong>{review.templateName} · revision {review.templateVersion}</strong><p>{review.missing} of {review.steps.length} steps have no linked clean-scanned file. No proof approval is inferred.</p>
   {review.steps.map(x=><div key={x.stepKey} style={{...card,padding:8}}><strong>{x.label}</strong><div>{x.cleanCount} clean-scanned linked files · {x.otherCount} other linked files</div></div>)}
   {review.missing>0&&onOpenCapture&&<button type="button" style={{...quiet,minHeight:44}} disabled={busy||saving} onClick={()=>{if(bindCapture()?.current())onOpenCapture(job.id);}}>Open exact job in Mobile Capture</button>}
   {review.canComplete&&<><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I personally reviewed the actual work and recorded evidence for all listed steps.</label><button type="button" style={{...button,minHeight:44}} disabled={!checked||busy||saving||!!intent.current} onClick={()=>void complete()}>Mark reviewed field work complete</button></>}
  </>}
  {intent.current&&!busy&&<button type="button" style={quiet} disabled={saving} onClick={()=>void complete(true)}>Recover exact guide completion</button>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
type CaptureStep={key:string;label:string;guidance:string};
type CaptureGuidePin={templateId:string;templateVersion:number;stepKey:string;stepDigest:string};
const captureStepDigest=async(step:CaptureStep)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([step.key,step.label,step.guidance])))),x=>x.toString(16).padStart(2,'0')).join('');
const matchingCaptureGuide=(actual:unknown,expected:unknown)=>{const a=actual as CaptureGuidePin,e=expected as CaptureGuidePin;return !!a&&!!e&&a.templateId===e.templateId&&a.templateVersion===e.templateVersion&&a.stepKey===e.stepKey&&a.stepDigest===e.stepDigest;};
function Capture({
  jobs,
  detail,
  selectedJobId,
  onSelect,
  saving,
  bindCapture,
  bindDownload,
  reconcile,
  queuedCaptureCount,
  mutate,
  canWrite,
}: {
  jobs: Row[];
  detail: Row | null;
  selectedJobId: string | null;
  onSelect: (id: string) => void;
  saving: boolean;
  bindCapture: () => CaptureBinding | null;
  bindDownload:(jobId:string)=>()=>boolean;
  reconcile: () => Promise<void>;
  queuedCaptureCount:number;
  mutate: (task: () => Promise<unknown>) => void;
  canWrite: boolean;
}) {
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const captureJobId = jobs.find(job => job.id === selectedJobId)?.id as string | undefined;
  const exactJob=captureJobId&&detail?.job?.id===captureJobId?detail.job:null;
  const guide=exactJob?.sourceContext?.templateSections;
  const templateId=exactJob?.templateId,templateVersion=Number(exactJob?.sourceContext?.templateVersion??1);
  const steps:CaptureStep[]=Array.isArray(guide)?guide.filter((x:Row)=>x&&typeof x.key==='string'&&/^[a-z0-9_-]+$/i.test(x.key)&&typeof x.label==='string'&&typeof x.guidance==='string'):[];
  const guideScope=JSON.stringify([captureJobId,templateId,templateVersion,steps]),currentGuide=useRef(guideScope);currentGuide.current=guideScope;
  const [pins,setPins]=useState<{scope:string;values:CaptureGuidePin[]} | null>(null),[selectedStep,setSelectedStep]=useState<{scope:string;key:string}|null>(null);
  const fileInput=useRef<HTMLInputElement>(null),[draftJobId,setDraftJobId]=useState<string|undefined>();
  const stepKey=selectedStep?.key??'';
  useEffect(()=>{let active=true;setPins(null);
    const [,templateId,templateVersion,steps]=JSON.parse(guideScope) as [unknown,unknown,number,CaptureStep[]];
    if(typeof templateId==='string'&&Number.isSafeInteger(templateVersion)&&templateVersion>=1&&steps.length&&steps.length<=40&&new Set(steps.map(x=>x.key)).size===steps.length)
      void Promise.all(steps.map(async step=>({templateId,templateVersion,stepKey:step.key,stepDigest:await captureStepDigest(step)}))).then(values=>{if(active&&currentGuide.current===guideScope)setPins({scope:guideScope,values});}).catch(()=>{});
    return()=>{active=false;};
  },[guideScope]); // Exact serialized job guide snapshot pins the asynchronously derived hashes.
  const currentPins=pins?.scope===guideScope?pins.values:[];
  const currentPin=selectedStep?.scope===guideScope?currentPins.find(pin=>pin.stepKey===stepKey):undefined;
  const currentFiles=exactJob&&Array.isArray(detail?.files)?detail!.files:[];
  // Actual stored evidence, not an approval or a completed inspection claim.
  const coverage=currentPins.map(pin=>({pin,step:steps.find(step=>step.key===pin.stepKey)!,files:currentFiles.filter((f:Row)=>f.caseId===captureJobId&&f.deletedAt==null&&matchingCaptureGuide(f.privacyMetadata?.captureGuide,pin))}));
  const cleanCoverage=coverage.filter(row=>row.files.some((f:Row)=>f.scanStatus==='clean')).length;
  const [localRevision,setLocalRevision]=useState(0),[localCoverage,setLocalCoverage]=useState<{scope:string;counts:Record<string,number>;unavailable:boolean}>(),[checkingLocal,setCheckingLocal]=useState(false);
  useEffect(()=>{
    let live=true;const binding=bindCapture();setLocalCoverage(undefined);
    if(!binding?.current()||!captureJobId||!guideScope||!currentPins.length){setCheckingLocal(false);return;}
    setCheckingLocal(true);
    void listSnapProofCaptures(binding.scope).then(q=>{
      if(!live||!binding.current()||currentGuide.current!==guideScope)return;
      const counts:Record<string,number>=Object.create(null);
      if(!Array.isArray(q.items))throw Error('Queue unavailable');
      for(const item of q.items){
        if(item.jobId!==captureJobId||item.payload.clientMutationId!==item.id)continue;
        const original=item.payload.guideStep as CaptureGuidePin|undefined;
        if(!original)continue;
        const review=item.guideRecovery;
        const effective=review&&exactSnapProofGuidePin(review.original,original)&&recoverableSnapProofGuidePin(original,review.reviewed)?review.reviewed:original;
        const pin=currentPins.find(p=>matchingCaptureGuide(effective,p));
        if(pin)counts[pin.stepKey]=(counts[pin.stepKey]??0)+1;
      }
      setLocalCoverage({scope:guideScope,counts,unavailable:false});
    }).catch(()=>{if(live&&binding.current()&&currentGuide.current===guideScope)setLocalCoverage({scope:guideScope,counts:Object.create(null),unavailable:true});}).finally(()=>{if(live)setCheckingLocal(false);});
    return()=>{live=false;};
  },[guideScope,pins,captureJobId,bindCapture,queuedCaptureCount,localRevision]);
  const local=localCoverage?.scope===guideScope?localCoverage:undefined;
  const localCount=(key:string)=>local?.counts[key]??0;
  const queuedSteps=coverage.filter(row=>localCount(row.pin.stepKey)>0).length;
  const nextMissing=coverage.find(row=>row.files.length===0&&localCount(row.pin.stepKey)===0);

  const [draftPreview,setDraftPreview]=useState<{file:File;jobId:string;url:string}|null>(null);
  useEffect(()=>{
    if(!file||!captureJobId||draftJobId!==captureJobId||!exactJob||!['image/jpeg','image/png','image/webp'].includes(file.type)||!bindCapture()?.current()){setDraftPreview(null);return;}
    const url=URL.createObjectURL(file);setDraftPreview({file,jobId:captureJobId,url});
    return()=>URL.revokeObjectURL(url);
  },[file,captureJobId,draftJobId,Boolean(exactJob),bindCapture]);
  const previewUrl=draftPreview?.file===file&&draftPreview?.jobId===captureJobId&&bindCapture()?.current()?draftPreview?.url:undefined;
  function chooseStep(step:CaptureStep){
    if(capturing||saving||!currentPins.some(pin=>pin.stepKey===step.key))return;
    if(file||caption.trim()||(title.trim()&&selectedStep?.key!==step.key)){setCaptureError('Finish or clear the current capture draft before changing its guide step.');return;}
    setSelectedStep({scope:guideScope,key:step.key});if(!title.trim())setTitle(step.label);setCaptureError(null);
    fileInput.current?.focus();fileInput.current?.scrollIntoView({block:'center',behavior:'smooth'});
  }
  type HeldGuide={id:string;title:string;createdAt:string;filename:string;mime:string;bytes:number;original:CaptureGuidePin;reviewed?:CaptureGuidePin};
  const [heldReview,setHeldReview]=useState<{scope:string;items:HeldGuide[]}|null>(null),[heldSelection,setHeldSelection]=useState(''),[heldConfirm,setHeldConfirm]=useState(false),[heldBusy,setHeldBusy]=useState(false);
  const heldItems=heldReview?.scope===guideScope?heldReview.items:[];
  async function reviewHeld(){
    const binding=bindCapture();if(!canWrite||!captureJobId||!exactJob||!binding?.current()||heldBusy)return;
    setHeldBusy(true);setHeldConfirm(false);setHeldSelection('');setHeldReview(null);setCaptureError(null);
    try{const q=await listSnapProofCaptures(binding.scope);if(!binding.current()||currentGuide.current!==guideScope)return;
      const items:HeldGuide[]=q.items.filter(x=>x.jobId===captureJobId&&typeof x.payload.title==='string'&&x.payload.guideStep).map(x=>({id:x.id,title:String(x.payload.title),createdAt:x.createdAt,filename:String(x.payload.originalName??'Original file'),mime:String(x.payload.declaredMimeType??'Unknown type'),bytes:typeof x.payload.contentBase64==='string'?Math.floor(x.payload.contentBase64.length*3/4)-(x.payload.contentBase64.endsWith('==')?2:x.payload.contentBase64.endsWith('=')?1:0):0,original:x.payload.guideStep as CaptureGuidePin,reviewed:x.guideRecovery?.reviewed}));
      setHeldReview({scope:guideScope,items});
    }catch{if(binding.current())setCaptureError('Could not review the owned capture queue. Original files remain held.');}finally{setHeldBusy(false);}
  }
  async function recoverHeld(){
    const binding=bindCapture(),item=heldItems.find(x=>x.id===heldSelection),reviewed=item&&currentPins.find(pin=>recoverableSnapProofGuidePin(item.original,pin));
    if(!canWrite||!navigator.onLine||!captureJobId||!binding?.current()||currentGuide.current!==guideScope||!heldConfirm||heldBusy||!item||!reviewed||item.reviewed&&!exactSnapProofGuidePin(item.reviewed,reviewed))return;
    setHeldBusy(true);setHeldConfirm(false);setCaptureError(null);
    try{await prepareSnapProofGuideRecovery(item.id,captureJobId,binding.scope,item.original,reviewed);
      if(!binding.current()||currentGuide.current!==guideScope)return;
      setHeldReview(null);setHeldSelection('');await reconcile();setLocalRevision(n=>n+1);
    }catch{if(binding.current())setCaptureError('Exact held capture recovery could not be confirmed. Original file and replay key remain on this device.');}finally{setHeldBusy(false);}
  }
  const chooseOriginal=(event:React.ChangeEvent<HTMLInputElement>)=>{
    const selected=event.target.files?.[0];event.target.value='';
    if(!selected||capturing||!captureJobId)return;
    const allowed=['image/jpeg','image/png','image/webp','application/pdf','text/plain','text/csv','audio/wav','audio/x-wav','audio/mpeg','audio/mp4'];
    if(!allowed.includes(selected.type)||selected.size<1||selected.size>25*1024*1024){setCaptureError('Choose a nonempty JPEG, PNG, WebP, PDF, TXT, CSV, WAV, MP3 or M4A file up to 25 MiB. The configured server upload limit may be lower.');return;}
    if(selected.name.length>240){setCaptureError('The original filename is too long. Rename the file locally before capturing.');return;}
    setFile(selected);setDraftJobId(captureJobId);setCaptureError(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if(title.trim().length<1||title.trim().length>200||caption.length>500){setCaptureError('Enter a title up to 200 characters and an optional caption up to 500.');return;}
    if (!canWrite || capturing || !file || !captureJobId || !exactJob || draftJobId!==captureJobId || (stepKey&&!currentPin)) return;
    const binding = bindCapture();
    if (!binding?.current()) return;
    setCaptureError(null);
    setCapturing(true);
    try {
      const clientMutationId = crypto.randomUUID();
      const payload = {
        title,
        caption: caption || null,
        fileType: file.type.startsWith('image/')
          ? 'image'
          : file.type.startsWith('audio/')
            ? 'audio'
            : 'document',
        capturedAt: new Date().toISOString(),
        sourceType: 'mobile_capture',
        originalName: file.name,
        declaredMimeType: file.type,
        contentBase64: await base64(file),
        clientMutationId,
        ...(currentPin?{guideStep:currentPin}:{}),
        privacyMetadata: { capture: 'field', exifPolicy: 'strip-app1-before-storage' },
      };
      // A changed identity must not discard an already-read original. The captured local owner and job are immutable.
      // A still-current owner with a changed job/guide must explicitly review it again; never reassign or upload.
      if(binding.current()&&currentGuide.current!==guideScope)throw Error('The job or attached guide changed. Keep the original file and review the current job before capturing.');
      // Save immutable bytes with the identity captured before FileReader awaits.
      // A later login must neither adopt this capture nor upload it as itself.
      await queueSnapProofCapture({
        id: clientMutationId,
        jobId: captureJobId,
        payload,
        createdAt: new Date().toISOString(),
      }, binding.scope);
      if (!binding.current()) return;
      setTitle('');
      setCaption('');
      setFile(null);
      setSelectedStep(null);setDraftJobId(undefined);if(fileInput.current)fileInput.current.value='';
      await reconcile();setLocalRevision(n=>n+1);
    } catch (reason) {
      if (binding.current()) setCaptureError(errorText(reason));
    } finally {
      setCapturing(false);
    }
  };
  return (
    <Section
      title="Mobile capture"
      description="Capture photos, documents, and voice notes from the job. Files are checked before upload, photo location metadata is removed, and offline captures safely resume when the connection returns."
    >
      <div className="snapproof-capture-tip"><div><strong>Choose the job. Capture the actual record.</strong><p>Review the exact guide step and your original file before saving. Local device captures, clean scans and independent approval are separate states.</p></div><img src="/app-brand/snapproofos-thumbnail.webp" alt="" loading="lazy" width={112} height={72}/></div>
      {captureError && <div role="alert">{captureError}</div>}
      {selectedJobId && !captureJobId && <p role="status">This job is unavailable. Choose a job from this workspace before capturing.</p>}
      {coverage.length>0&&<section aria-label="Exact guide capture coverage" style={{...card,display:'grid',gap:12,marginBottom:16,minWidth:0}}>
        <div style={{display:'flex',alignItems:'center',gap:12}}><span aria-hidden="true" style={{display:'grid',placeItems:'center',width:48,height:48,flexShrink:0,borderRadius:10,background:colors.redSoft,color:'#fda4af'}}><Camera size={26}/></span><div style={{minWidth:0}}><strong>{cleanCoverage} of {coverage.length} steps have a linked clean-scanned file</strong><p style={{margin:'4px 0',color:colors.muted,fontSize:13}}>Current attached guide revision {templateVersion}; file coverage, not approval.</p></div></div>
        <div role="progressbar" aria-label="Clean-scanned guide file coverage" aria-valuemin={0} aria-valuemax={coverage.length} aria-valuenow={cleanCoverage} style={{display:'grid',gridTemplateColumns:`repeat(${coverage.length},minmax(0,1fr))`,gap:3,height:10}}>{coverage.map(row=><span key={row.pin.stepKey} style={{borderRadius:3,background:row.files.some((f:Row)=>f.scanStatus==='clean')?colors.green:row.files.length?'#d97706':colors.line}}/>)}</div>
        <div style={{display:'flex',flexWrap:'wrap',gap:12,fontSize:13,color:colors.muted}}><span><span aria-hidden="true" style={{color:colors.green}}>●</span> Clean file</span><span><span aria-hidden="true" style={{color:'#f59e0b'}}>●</span> Not clean-scanned</span><span><span aria-hidden="true" style={{color:colors.line}}>●</span> No linked file</span></div>
        <div style={{display:'grid',gap:6,minWidth:0}}>
          <strong>{checkingLocal||!local?'Checking your device queue...':local.unavailable?'Local queue check unavailable':queuedSteps+' exact guide step'+(queuedSteps===1?' has':'s have')+' original captures waiting on this device'}</strong>
          <small style={{color:colors.muted}}>Local captures are not uploaded or clean-scanned. Quick next skips exact queued steps to avoid accumulating duplicate files; an additional distinct capture remains available under the guide.</small>
          <button type="button" style={quiet} disabled={checkingLocal||capturing||saving} onClick={()=>setLocalRevision(n=>n+1)}>Refresh local guide queue</button>
          {canWrite&&queuedSteps>0&&<button type="button" style={quiet} disabled={capturing||saving||checkingLocal||!navigator.onLine} onClick={()=>void reconcile().finally(()=>setLocalRevision(n=>n+1))}>Retry original owned queued captures</button>}
        </div>
        {canWrite&&nextMissing&&<button type="button" style={{...button,minHeight:44,justifyContent:'flex-start',textAlign:'left'}} disabled={capturing||saving||checkingLocal||!local||local.unavailable||Boolean(file)||Boolean(caption.trim())||Boolean(title.trim()&&selectedStep?.key!==nextMissing.step.key)} onClick={()=>chooseStep(nextMissing.step)}><Camera size={18}/>Capture next missing step: {nextMissing.step.label}</button>}
        {!nextMissing&&<p style={{margin:0,color:colors.muted}}>{queuedSteps?'No additional missing step suggested; some originals remain only on this device. Sync and confirm stored evidence separately.':'Every exact step has a linked file. Confirm scan status and review evidence separately.'}</p>}
      </section>}
      {Array.isArray(guide) && (
        <details style={{ ...card, marginBottom: 16 }} data-testid="snapproof-capture-guide">
          <summary style={{ cursor: 'pointer', fontWeight: 850 }}>What to capture for this job</summary>
          <TemplateSteps sections={guide} />
          {currentPins.length>0&&<section aria-label="Capture step evidence" style={{display:'grid',gap:8,minWidth:0}}>
            <p>Choose a step to associate the next real file. A linked clean-scanned file is not proof that the instruction was completed or approved.</p>
            {steps.map(step=>{const pin=currentPins.find(x=>x.stepKey===step.key),linked=pin?currentFiles.filter((f:Row)=>f.caseId===captureJobId&&matchingCaptureGuide(f.privacyMetadata?.captureGuide,pin)):[];return <div key={step.key} style={{...card,display:'grid',gap:6,minWidth:0,overflowWrap:'anywhere'}}>
              <strong>{step.label}</strong>
              <span>{linked.length?linked.filter((f:Row)=>f.scanStatus==='clean').length+' clean-scanned, '+linked.filter((f:Row)=>f.scanStatus!=='clean').length+' not clean-scanned':'No linked file for this exact step'}</span>
              {localCount(step.key)>0&&<span>{localCount(step.key)} original capture{localCount(step.key)===1?'':'s'} on this device, awaiting confirmed upload</span>}
              {linked.map((f:Row)=><span key={f.id}>{f.title} — {String(f.scanStatus||'not verified')}</span>)}
              {canWrite&&<button type="button" style={{...quiet,minHeight:44}} disabled={capturing||saving||!pin} onClick={()=>chooseStep(step)}>Capture for {step.label}</button>}
            </div>;})}
          </section>}
          {canWrite&&currentPins.length>0&&<section aria-label="Held guide capture recovery" style={{...card,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
            <h4 style={{margin:0}}>Recover a capture after guide revision</h4>
            <p>Only this job's original captured file, the same guide, and an exactly unchanged step may be reviewed against a newer revision. No automatic reassignment or proof approval.</p>
            <button type="button" style={{...quiet,minHeight:44}} disabled={heldBusy||capturing||saving} onClick={()=>void reviewHeld()}>Check held captures for this job</button>
            {heldReview?.scope===guideScope&&<p>{heldItems.length} locally held guided captures for this job.</p>}
            {heldItems.map(x=>{const target=currentPins.find(pin=>recoverableSnapProofGuidePin(x.original,pin)),sameExisting=!x.reviewed||target&&exactSnapProofGuidePin(x.reviewed,target);return <article key={x.id} style={{...card,display:'grid',gap:5}}>
              <strong>{x.title}</strong><span>Originally captured {x.createdAt}; guide revision {x.original.templateVersion}</span><span>{x.filename} · {x.mime} · {x.bytes} bytes retained locally</span>
              {target&&sameExisting?<><span>Same exact step: {steps.find(s=>s.key===target.stepKey)?.label} — current revision {target.templateVersion}</span>
              <label><input type="radio" name="heldCapture" checked={heldSelection===x.id} onChange={()=>{setHeldSelection(x.id);setHeldConfirm(false);}}/> Review this original capture</label></>:<p>Not eligible for reassignment here. Keep the original capture; changed instructions or another pending recovery need separate review.</p>}
            </article>;})}
            {heldSelection&&<><label><input type="checkbox" checked={heldConfirm} onChange={e=>setHeldConfirm(e.target.checked)}/> I reviewed the original recorded capture and confirm it belongs to this unchanged step in the newer revision.</label>
            <button type="button" style={{...button,minHeight:44}} disabled={!heldConfirm||heldBusy||!navigator.onLine||capturing||saving} onClick={()=>void recoverHeld()}>Recover reviewed original capture</button></>}
          </section>}
        </details>
      )}
      {canWrite && <Form onSubmit={(event) => void submit(event)}>
        <Select
          name="Job"
          value={captureJobId || ''}
          set={id=>{if(capturing||file||title.trim()||caption.trim()){setCaptureError('Finish or clear the current capture draft before choosing another job.');return;}onSelect(id);}}
          required
          rows={jobs.map((item) => [item.id, `${item.reference} · ${item.title}`])}
        />
        {selectedStep&&!currentPin&&<p role="alert">The selected guide step changed. Keep the original file and review the current step or explicitly remove the association.</p>}
        {file&&draftJobId!==captureJobId&&<p role="alert">The current file belongs to a different job. Clear the draft before choosing a new file.</p>}
        {selectedStep&&<p role="status">Selected capture step: {steps.find(x=>x.key===stepKey)?.label} <button type="button" style={quiet} disabled={capturing} onClick={()=>setSelectedStep(null)}>Remove step association</button></p>}
        <Text name="Title" value={title} set={setTitle} required />
        <Text name="Caption" value={caption} set={setCaption} />
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(210px,100%),1fr))',gap:8}}>
          <Label name="Take a new job photo"><input aria-label="Take a new job photo" type="file" capture="environment" accept="image/jpeg,image/png,image/webp" disabled={capturing||!captureJobId} onChange={chooseOriginal} style={input}/></Label>
          <Label name="Choose a saved photo, document or voice note"><input aria-label="Camera, file, or voice note" ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,.pdf,.txt,.csv,audio/wav,audio/x-wav,audio/mpeg,audio/mp4" disabled={capturing||!captureJobId} onChange={chooseOriginal} style={input}/></Label>
        </div>
        <small style={{color:colors.muted}}>Files remain in the exact selected job draft until you tap Secure capture. Mobile camera and existing-document selection use distinct controls.</small>
        {file&&draftJobId===captureJobId&&exactJob&&<section aria-label="Review local capture draft" style={{...card,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
          <strong><ClipboardCheck size={16} aria-hidden="true"/> Review your original file</strong>
          {previewUrl&&<img src={previewUrl} alt="Local draft photo preview" style={{display:'block',maxWidth:'100%',width:'100%',maxHeight:260,objectFit:'contain',background:'#111317',borderRadius:6}}/>}
          <span>{file.name} / {Math.ceil(file.size/1024)} KB</span><span>{exactJob.title} {currentPin?'/ '+steps.find(step=>step.key===currentPin.stepKey)?.label:'/ No guide step selected'}</span>
          <small style={{color:colors.muted}}>Original device file only. Not uploaded, scanned, or independently approved yet. Secure capture preserves the original replay identity.</small>
        </section>}
        <Submit saving={saving || capturing} disabled={!file||!captureJobId||!exactJob||!!stepKey&&!currentPin||draftJobId!==captureJobId} label="Secure capture" />
        <button type="button" style={quiet} disabled={capturing} onClick={()=>{setTitle('');setCaption('');setFile(null);setSelectedStep(null);setDraftJobId(undefined);if(fileInput.current)fileInput.current.value='';setCaptureError(null);}}>Clear capture draft</button>
      </Form>}
      <State>
        Files remain private. Clean scan state is required before retrieval; infected content is
        quarantined and pending scans do not download.
      </State>
      <div style={{ ...grid, marginTop: 16 }}>
        {currentFiles.length ? (
          currentFiles.map((item: Row) => (
            <article key={item.id} style={card}>
              <Status value={item.scanStatus || item.status} />
              <h3>{item.title}</h3>
              <p style={{ color: colors.muted }}>{item.caption || item.originalName}</p>
              <small>
                Order {item.sortOrder} · {Math.ceil(Number(item.sizeBytes || 0) / 1024)} KB
              </small>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                <SnapProofEvidenceDownload file={item} jobId={captureJobId!} bindOwner={()=>bindDownload(captureJobId!)} download={moduleShellApi.snapproofos.downloadJobFile} style={quiet} refreshFile={async(id,signal)=>{
                  const tenant=getActiveTenantId(),owns=bindDownload(captureJobId!);if(!tenant||!owns())throw Error('Current job changed.');
                  const response=await fetch('/api/modules/snapproofos/jobs/'+encodeURIComponent(captureJobId!),{signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':tenant}});
                  const value=await response.json();if(signal.aborted||!owns()||getActiveTenantId()!==tenant||!response.ok||!response.headers.get('cache-control')?.includes('no-store')||value.job?.id!==captureJobId||!Array.isArray(value.files)||value.files.length>200)throw Error('Current private file could not be verified.');
                  const exact=value.files.filter((f:Row)=>f.id===id);if(exact.length!==1)throw Error('Current file unavailable.');return exact[0];
                }}/>
                {canWrite && <button
                  style={quiet}
                  disabled={saving}
                  onClick={() =>
                    void mutate(() => moduleShellApi.snapproofos.deleteJobFile(item.id))
                  }
                >
                  Remove
                </button>}
              </div>
            </article>
          ))
        ) : (
          <State>No captured files for this job.</State>
        )}
      </div>
    </Section>
  );
}

function Work({
  jobs,
  detail,
  selectedJobId,
  onSelect,
  saving,
  mutate,
  canWrite,canManage,bindCapture,bindReviewJob,
}: {
  jobs: Row[];
  detail: Row | null;
  selectedJobId: string | null;
  onSelect: (id: string) => void;
  saving: boolean;
  mutate: (task: () => Promise<unknown>,options?:{keepWorkspace?:boolean}) => void;
  canWrite: boolean;canManage:boolean;bindCapture:()=>CaptureBinding|null;bindReviewJob:(jobId:string)=>()=>boolean;
}) {
  const [evidenceId,setEvidenceId]=useState(''),[findingIntent,setFindingIntent]=useState<Record<string,unknown>|null>(null);
  const exactJob=detail?.job?.id===selectedJobId?detail?.job:null;
  const cleanFiles:Row[]=exactJob&&Array.isArray(detail?.files)?detail!.files.filter((f:Row)=>f.caseId===selectedJobId&&f.scanStatus==='clean'&&['captured','in_review','verified'].includes(f.status)&&Number.isSafeInteger(f.version)&&typeof f.attachmentSha256==='string'&&/^[a-f0-9]{64}$/.test(f.attachmentSha256)):[];
  const selectedEvidence=cleanFiles.find(f=>f.id===evidenceId);
  const [issue, setIssue] = useState('');
  const [cause, setCause] = useState('');
  const [resolution, setResolution] = useState('');
  const [severity, setSeverity] = useState('medium');
  const [category,setCategory]=useState(''),[recommendation,setRecommendation]=useState(''),[findingReceipt,setFindingReceipt]=useState('');
  const findingLock=useRef(false);
  const categories=['Electrical','Mechanical / plumbing','Structure / surface','Safety / access','Quality / workmanship','Documentation','Other'];
  function clearFinding(){setFindingIntent(null);setEvidenceId('');setIssue('');setCause('');setResolution('');setCategory('');setRecommendation('');setSeverity('medium');}

  const [note, setNote] = useState('');
  const [visibility, setVisibility] = useState('internal');
  const [voice, setVoice] = useState<File | null>(null);
  const [noteGuide,setNoteGuide]=useState(''),[noteObserved,setNoteObserved]=useState(''),[noteAction,setNoteAction]=useState(''),[noteNext,setNoteNext]=useState('');
  const [noteUnknown,setNoteUnknown]=useState(false),[noteReceipt,setNoteReceipt]=useState(''),[noteConfirmed,setNoteConfirmed]=useState(false);
  const noteLock=useRef(false),noteFile=useRef<HTMLInputElement>(null);
  const noteGuides:Record<string,[string,string,string]>={arrival:['Actual site condition','Actual arrival/access action','Next step or person to contact'],progress:['Work actually observed','Action actually completed','Remaining task or handoff'],blocker:['Actual blocker','Action already attempted','Next safe step or owner'],closeout:['Actual completed work','Evidence reference or check performed','Remaining limitation or handoff']};
  function composeNote(){const labels=noteGuides[noteGuide];if(!labels||!noteObserved.trim()||!noteAction.trim()||note.trim()||noteUnknown||saving)return;
   const body=[labels[0]+': '+noteObserved.trim(),labels[1]+': '+noteAction.trim(),...(noteNext.trim()?[labels[2]+': '+noteNext.trim()]:[])].join('\n');
   if(body.length>5000)return;setNote(body);setVisibility('internal');setNoteConfirmed(false);setNoteReceipt('');setNoteGuide('');setNoteObserved('');setNoteAction('');setNoteNext('');
  }

  const finding = (event: FormEvent) => {
    event.preventDefault();
    const binding=bindCapture();if (!canWrite || !selectedJobId||!exactJob||!binding?.current()||saving||findingLock.current||evidenceId&&!selectedEvidence||!issue.trim()||!cause.trim()) return;
    const p=findingIntent??{commandId:crypto.randomUUID(),expectedActorId:binding.scope.userId,expectedTenantId:binding.scope.tenantId,issue:issue.trim(),cause:cause.trim(),resolution:resolution.trim()||null,recommendation:recommendation.trim()||null,category:category.trim()||null,severity,...(selectedEvidence?{evidenceId:selectedEvidence.id,expectedEvidenceVersion:selectedEvidence.version,expectedEvidenceSha256:selectedEvidence.attachmentSha256}:{})};
    findingLock.current=true;setFindingIntent(p);setFindingReceipt('');
    void mutate(async () => {try{
      if(!binding.current())throw Error('Current account changed.');
      const v=await moduleShellApi.snapproofos.createJobFinding(selectedJobId,p);
      if(!binding.current())return;
      const f=v.finding;
      if(f?.id!==p.commandId||f.caseId!==selectedJobId||f.createdByUserId!==binding.scope.userId||f.tenantId!==binding.scope.tenantId||f.version!==1||f.status!=='open'||f.issue!==p.issue||f.cause!==p.cause||f.resolution!==p.resolution||f.recommendation!==p.recommendation||f.category!==p.category||f.severity!==p.severity||f.evidenceId!==(p.evidenceId??null))throw Error('Exact finding not confirmed. Retry the same reviewed finding.');
      clearFinding();setFindingReceipt('Exact open finding saved: '+f.id+'. Separate corrective evidence and independent review are still required.');
    }finally{findingLock.current=false;}},{keepWorkspace:true});
  };
  const addNote = async (event: FormEvent) => {
    event.preventDefault();
    const binding=bindCapture(),jobId=selectedJobId,body=note.trim(),type=voice?'voice_transcript':visibility,file=voice;
    if (!canWrite||!jobId||!exactJob||!binding?.current()||saving||noteLock.current||noteUnknown||!noteConfirmed||!body||body.length>5000) return;
    noteLock.current=true;setNoteReceipt('');
    void mutate(async () => {
      try {
       const content=file?await base64(file):undefined;
       if(!binding.current())throw Error('Current workspace changed. No note was sent.');
       setNoteUnknown(true);
       const result=await moduleShellApi.snapproofos.createJobNote(jobId,{body,noteType:type,audioName:file?.name,declaredMimeType:file?.type,contentBase64:content});
       if(!binding.current())return;
       const row=result.note;
       if(!row?.id||row.caseId!==jobId||row.createdByUserId!==binding.scope.userId||row.tenantId!==binding.scope.tenantId||row.body!==body||row.noteType!==type||row.customerVisible!==(type==='customer_facing')||Boolean(row.audioAttachmentId)!==Boolean(file))
        throw Error('Saved note not confirmed. Review current job notes before preparing another note.');
       setNoteReceipt('Exact note saved: '+row.id+'. '+(type==='customer_facing'?'Marked customer-facing for future report generation; nothing was sent.':'Private team note; nothing was sent.'));
       setNoteUnknown(false);setNoteConfirmed(false);setNote('');setVoice(null);if(noteFile.current)noteFile.current.value='';
      }finally{noteLock.current=false;}
    },{keepWorkspace:true});
  };
  return (
    <Section
      title="Findings and notes"
      description="Record the issue, cause, resolution, recommendation, severity, and the exact audience for every note."
    >
      <Select
        name="Job"
        value={selectedJobId || ''}
        set={id=>{if(findingIntent||findingLock.current||issue.trim()||cause.trim()||resolution.trim()||category.trim()||recommendation.trim()||note.trim()||voice||noteGuide||noteUnknown||noteLock.current)return;setEvidenceId('');onSelect(id);}}
        required
        rows={jobs.map((item) => [item.id, `${item.reference} · ${item.title}`])}
      />
      <div style={{ height: 12 }} />
      {canWrite&&exactJob&&<><Form onSubmit={finding}>
        <fieldset disabled={saving||!!findingIntent} style={{border:0,padding:0,minWidth:0,display:'grid',gap:8}}>
        <Select name="Link clean-scanned captured evidence (optional)" value={evidenceId} set={setEvidenceId} rows={cleanFiles.map(f=>[f.id,`${f.title} · ${f.originalName||'Captured file'}`])}/>
        {selectedEvidence&&<p>Exact current file revision {selectedEvidence.version}. Clean scanning does not prove the issue itself.</p>}
        <Text name="Issue" value={issue} set={setIssue} required />
        <Text name="Cause" value={cause} set={setCause} required />
        {!cause.trim()&&<button type="button" style={quiet} onClick={()=>setCause('Cause not determined at this observation')}>Cause not determined yet</button>}
        <div role="group" aria-label="Finding category quick picks" style={{...card,display:'grid',gap:8,minWidth:0}}>
          <strong>Finding category</strong><div style={{display:'flex',flexWrap:'wrap',gap:6}}>{categories.map(value=><button key={value} type="button" aria-pressed={category===value} style={{...quiet,...(category===value?{borderColor:colors.red,background:colors.redSoft}:{})}} onClick={()=>setCategory(old=>old===value?'':value)}>{value}</button>)}</div>
          <Label name="Category (optional)"><input aria-label="Category (optional)" style={input} maxLength={60} value={category} onChange={e=>setCategory(e.target.value)}/></Label>
        </div>
        <Label name="Resolution"><textarea aria-label="Resolution" style={{...input,minHeight:72,resize:'vertical'}} maxLength={10000} value={resolution} onChange={e=>setResolution(e.target.value)} placeholder="Actual action already taken, if any."/></Label>
        <Label name="Recommendation"><textarea aria-label="Recommendation" style={{...input,minHeight:72,resize:'vertical'}} maxLength={10000} value={recommendation} onChange={e=>setRecommendation(e.target.value)} placeholder="Actual next step or corrective action recommendation."/></Label>
        <small>Finding text may enter customer reports. Do not include private credentials or internal-only commentary. Recording a recommendation does not resolve the finding.</small>
        <Select
          name="Severity"
          value={severity}
          set={setSeverity}
          required
          rows={['info','low', 'medium', 'high', 'critical'].map((value) => [value, value])}
        />
        </fieldset>
        <Submit saving={saving} disabled={!!evidenceId&&!selectedEvidence||!issue.trim()||!cause.trim()} label={findingIntent?'Recover exact finding':'Add finding'} />
        {findingReceipt&&<p role="status">{findingReceipt}</p>}
        {!findingIntent&&<button type="button" style={quiet} disabled={saving} onClick={clearFinding}>Discard unsaved finding</button>}
        {findingIntent&&<button type="button" style={quiet} disabled={saving} onClick={clearFinding}>Clear uncertain draft and review current findings</button>}
      </Form>
      <Form onSubmit={addNote}>
        <div style={{...card,display:'grid',gap:8,minWidth:0}} aria-label="Guided field note" role="region">
          <strong>Capture a field update</strong><p style={{margin:0,color:colors.muted}}>Build an internal note from actual observations. No follow-up, customer message, or job completion is sent automatically.</p>
          <fieldset disabled={saving||noteUnknown} style={{border:0,padding:0,minWidth:0,display:'grid',gap:8}}><Select name="Field note quick pick" value={noteGuide} set={v=>{setNoteGuide(v);setNoteObserved('');setNoteAction('');setNoteNext('');}} rows={ [['arrival','Arrival / access'],['progress','Work progress'],['blocker','Field blocker'],['closeout','Work closeout']] }/>
          {noteGuide&&noteGuides[noteGuide]&&<><Text name={noteGuides[noteGuide][0]} value={noteObserved} set={setNoteObserved}/>
           <Text name={noteGuides[noteGuide][1]} value={noteAction} set={setNoteAction}/><Text name={noteGuides[noteGuide][2]} value={noteNext} set={setNoteNext}/>
           <button type="button" style={quiet} disabled={saving||noteUnknown||!!note.trim()||!noteObserved.trim()||!noteAction.trim()||noteObserved.length+noteAction.length+noteNext.length>4700} onClick={composeNote}>Build editable internal note</button>{noteObserved.length+noteAction.length+noteNext.length>4700&&<p>Shorten the combined observations to 4,700 characters before composing.</p>}</>}</fieldset>
        </div>
        <fieldset disabled={saving||noteUnknown} style={{border:0,padding:0,minWidth:0,display:'grid',gap:8}}>
        <Label name="Note"><textarea aria-label="Note" style={{...input,minHeight:100,resize:'vertical'}} maxLength={5000} value={note} required onChange={e=>{setNote(e.target.value);setNoteConfirmed(false);setNoteReceipt('');}}/></Label>
        <Select
          name="Audience"
          value={visibility}
          set={v=>{setVisibility(v);setNoteConfirmed(false);}}
          required
          rows={[
            ['internal', 'Internal team'],
            ['customer_facing', 'Customer-facing'],
          ]}
        />
        <Label name="Optional voice note">
          <input
            ref={noteFile}
            aria-label="Optional voice note"
            type="file"
            accept="audio/wav,audio/mpeg,audio/mp4"
            onChange={(event) => {setVoice(event.target.files?.[0] || null);setNoteConfirmed(false);}}
            style={input}
          />
        </Label>
        <p>{voice?'Voice transcript is internal and will not be included as a customer-facing note.':visibility==='customer_facing'?'This note may be included in future customer report snapshots.':'This note stays internal to the team.'}</p>
        <label><input type="checkbox" checked={noteConfirmed} onChange={e=>setNoteConfirmed(e.target.checked)}/> I reviewed this exact note and its audience.</label>
        </fieldset>
        <Submit saving={saving} disabled={noteUnknown||!note.trim()||!noteConfirmed} label="Add note" />
        {noteReceipt&&<p role="status">{noteReceipt}</p>}
        {noteUnknown&&<><p role="alert">Note submission is unconfirmed. Refresh and inspect current job notes before creating any separate note. No automatic retry.</p>
          <button type="button" style={quiet} disabled={saving} onClick={()=>void mutate(async()=>{},{keepWorkspace:true})}>Refresh current saved notes</button>
          <button type="button" style={quiet} disabled={saving} onClick={()=>{setNoteUnknown(false);setNoteConfirmed(false);setNote('');setVoice(null);if(noteFile.current)noteFile.current.value='';}}>I checked the saved notes; discard this uncertain draft</button></>}
      </Form></>}
      <div style={grid}>
        {exactJob&&detail?.findings?.map((item: Row) => (
          <article key={item.id} style={card}>
            <Status value={item.severity} /> <Status value={item.status} />
            <h3>{item.issue || item.title}</h3>{item.category&&<p><strong>Category:</strong> {item.category}</p>}
            <p>
              <strong>Cause:</strong> {item.cause || item.description}
            </p>
            <p>
              <strong>Resolution:</strong> {item.resolution || 'Pending'}
            </p>
            {item.recommendation&&<p><strong>Recommendation:</strong> {item.recommendation}</p>}
            {item.status==='resolved'&&item.resolutionEvidence?.evidenceId&&<p>Corrective evidence recorded: {detail?.files?.find((x:Row)=>x.id===item.resolutionEvidence.evidenceId&&x.caseId===selectedJobId)?.title??'Current file unavailable'} · revision {item.resolutionEvidence.evidenceVersion}</p>}
            {item.evidenceId&&<p>Original linked evidence: {detail?.files?.find((x:Row)=>x.id===item.evidenceId&&x.caseId===selectedJobId)?.title??'Current file unavailable'}</p>}
            {canManage&&canWrite&&['open','accepted'].includes(item.status)&&['draft','collecting','rejected'].includes(exactJob.proofStatus)&&<FindingResolutionReview key={item.id+':'+item.version} jobId={selectedJobId!} finding={item} files={cleanFiles} bindCapture={bindCapture} bindReviewJob={bindReviewJob} saving={saving} mutate={mutate}/>}
          </article>
        ))}
        {exactJob&&detail?.notes?.map((item: Row) => (
          <article key={item.id} style={card}>
            <Status value={item.noteType} />
            <p>{item.body}</p>
            {item.audioAttachmentId && (
              <button
                style={quiet}
                onClick={() =>
                  void moduleShellApi.snapproofos
                    .downloadVoiceNote(item.id)
                    .then((blob) => saveBlob(blob, `voice-note-${item.id}.mp3`))
                }
              >
                <Download size={14} />
                Play or download voice note
              </button>
            )}
          </article>
        ))}
      </div>
    </Section>
  );
}

function FindingResolutionReview({jobId,finding,files,bindCapture,bindReviewJob,saving,mutate}:{jobId:string;finding:Row;files:Row[];bindCapture:()=>CaptureBinding|null;bindReviewJob:(jobId:string)=>()=>boolean;saving:boolean;mutate:(task:()=>Promise<unknown>)=>void}){
 const [evidenceId,setEvidenceId]=useState(''),[resolution,setResolution]=useState(''),[confirmed,setConfirmed]=useState(false),[intent,setIntent]=useState<Record<string,unknown>|null>(null);
 const choices=files.filter(f=>f.id!==finding.evidenceId),e=choices.find(f=>f.id===evidenceId),original=files.find(f=>f.id===finding.evidenceId);
 const [comparison,setComparison]=useState(false),[comparisonError,setComparisonError]=useState('');
 function bindPhoto(){return bindReviewJob(jobId);}
 async function refreshPhoto(id:string,signal:AbortSignal){
  const b=bindCapture(),owns=bindPhoto();if(!b||!owns())throw Error('Current private finding changed.');
  const response=await fetch('/api/modules/snapproofos/jobs/'+encodeURIComponent(jobId),{signal,cache:'no-store',credentials:'same-origin',redirect:'error',headers:{'X-Tenant-Id':b.scope.tenantId}});
  const value=await response.json();if(signal.aborted||!owns()||!response.ok||!response.headers.get('cache-control')?.includes('no-store')||value.job?.id!==jobId||!Array.isArray(value.files)||value.files.length>200||!Array.isArray(value.findings)||value.findings.length>200)throw Error('Current private finding or evidence could not be verified.');
  const matches=value.findings.filter((f:Row)=>f.id===finding.id&&f.caseId===jobId);const current=matches[0];
  if(matches.length!==1||current.version!==finding.version||current.evidenceId!==finding.evidenceId||current.status!==finding.status||!['draft','collecting','rejected'].includes(value.job.proofStatus))throw Error('Current finding changed. Reload before comparing evidence.');
    for(const expected of [original,e].filter((item):item is Row=>!!item)){
   const match=value.files.filter((f:Row)=>f.id===expected.id&&f.caseId===jobId);
   if(match.length!==1||['version','attachmentId','attachmentSha256','sizeBytes','detectedMimeType','originalName','scanStatus','status','deletedAt'].some(k=>match[0][k]!==expected[k]))throw Error('Current original or corrective evidence changed. Reload before comparing.');
  }
  const exact=value.files.filter((f:Row)=>f.id===id&&f.caseId===jobId&&['captured','in_review','verified'].includes(f.status));if(exact.length!==1)throw Error('Current file unavailable.');return exact[0];
 }
 function save(){
  const binding=bindCapture();if(!binding?.current()||saving||!e||!resolution.trim()||!confirmed&&!intent)return;
  const p=intent??{commandId:crypto.randomUUID(),jobId,expectedVersion:finding.version,evidenceId:e.id,expectedEvidenceVersion:e.version,expectedEvidenceSha256:e.attachmentSha256,resolution:resolution.trim(),confirmed:true,expectedActorId:binding.scope.userId,expectedTenantId:binding.scope.tenantId};setComparison(false);setIntent(p);
  mutate(async()=>{if(!binding.current())throw Error('Current account changed');const v=await moduleShellApi.snapproofos.reviewFindingResolution(finding.id,p);
   if(!binding.current())return;if(v.commandId!==p.commandId||!v.receiptId||v.finding?.id!==finding.id||v.finding?.caseId!==jobId||v.finding?.status!=='resolved'||v.finding?.version!==finding.version+1||v.finding?.resolution!==p.resolution)throw Error('Resolution not confirmed. Recover original reviewed action.');
   setIntent(null);setConfirmed(false);
  });
 }
 return <details aria-label="Review actual finding resolution" onToggle={ev=>{if(!ev.currentTarget.open)setComparison(false);}} style={{...card,display:'grid',gap:8,minWidth:0}}><summary>Review actual finding resolution</summary>
  <p>Choose separate clean-scanned corrective evidence and describe the actual reviewed correction. Resolution text may appear in a client report; do not include private notes. This does not approve the job or report.</p>
  {!choices.length?<p>No separate clean-scanned corrective file available.</p>:<fieldset disabled={saving||!!intent} style={{border:0,padding:0,display:'grid',gap:8,minWidth:0}}>
   <Select name="Corrective evidence" value={evidenceId} set={value=>{setComparison(false);setComparisonError('');setEvidenceId(value);setConfirmed(false);}} rows={choices.map(f=>[f.id,`${f.title} · revision ${f.version}`])}/>
   {e&&<section aria-label="Compare original and corrective evidence" style={{display:'grid',gap:8,minWidth:0}}>
    <button type="button" aria-expanded={comparison} style={quiet} onClick={()=>{setComparisonError('');setComparison(old=>!old);}}>{comparison?'Close private evidence comparison':'Compare exact original and corrective evidence'}</button>
    {comparisonError&&<p role="alert">{comparisonError}</p>}{comparison&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,220px),1fr))',gap:10,minWidth:0}}>
     <article style={{...card,minWidth:0}}><h4>Before / Original linked evidence</h4>{original?<><p>{original.title} / revision {original.version}</p><SnapProofEvidenceDownload key={original.id+':'+original.version} file={original} jobId={jobId} previewOnly onPreviewFailure={message=>{setComparison(false);setComparisonError(message);}} bindOwner={bindPhoto} refreshFile={refreshPhoto} download={moduleShellApi.snapproofos.downloadJobFile} style={quiet}/></>:<p>No current clean original file is available for this finding. Do not infer previous conditions.</p>}</article>
     <article style={{...card,minWidth:0}}><h4>After / Selected corrective evidence</h4><p>{e.title} / revision {e.version}</p><SnapProofEvidenceDownload key={e.id+':'+e.version} file={e} jobId={jobId} previewOnly onPreviewFailure={message=>{setComparison(false);setComparisonError(message);}} bindOwner={bindPhoto} refreshFile={refreshPhoto} download={moduleShellApi.snapproofos.downloadJobFile} style={quiet}/></article>
     <small>Compare actual captured conditions. Verified stored bytes do not establish a successful repair. No file is exported, and this comparison does not record a finding decision.</small>
    </div>}
   </section>}
   <label>Actual reviewed correction<textarea style={{...input,width:'100%'}} value={resolution} maxLength={10000} onChange={ev=>{setResolution(ev.target.value);setConfirmed(false);}}/></label>
   <label><input type="checkbox" checked={confirmed} onChange={ev=>setConfirmed(ev.target.checked)}/> I reviewed the actual correction and selected evidence.</label>
  </fieldset>}
  <button type="button" style={{...button,minHeight:44}} disabled={saving||!e||!resolution.trim()||!confirmed&&!intent} onClick={save}>{intent?'Recover reviewed resolution':'Record reviewed finding resolution'}</button>
  {intent&&<button type="button" style={quiet} disabled={saving} onClick={()=>{setIntent(null);setConfirmed(false);}}>Clear uncertain resolution draft</button>}
 </details>;
}

// Exact decimal input; preview and recorded amounts use the server's
// positive half-up cents rounding, not floating point multiplication.
function fixedUnits(value:string,decimals:number,max:number){const m=/^(\d{1,8})(?:\.(\d{1,3}))?$/.exec(value.trim());if(!m||((m[2]?.length??0)>decimals))return null;
 const n=Number(m[1])*10**decimals+Number((m[2]??'').padEnd(decimals,'0'));return Number.isSafeInteger(n)&&n<=max?n:null;}
const lineCents=(units:number,cents:number,scale:number)=>Number((BigInt(units)*BigInt(cents)+BigInt(scale/2))/BigInt(scale));
function Costs({jobs,detail,selectedJobId,onSelect,saving,mutate,canWrite,bindCapture}:{
 jobs:Row[];detail:Row|null;selectedJobId:string|null;onSelect:(id:string)=>void;saving:boolean;
 mutate:(task:()=>Promise<unknown>,options?:{keepWorkspace?:boolean})=>void;canWrite:boolean;bindCapture:()=>CaptureBinding|null;
}){
 const [part,setPart]=useState(''),[partNo,setPartNo]=useState(''),[quantity,setQuantity]=useState('1'),[price,setPrice]=useState('0'),[cost,setCost]=useState('0'),[partNote,setPartNote]=useState('');
 const [description,setDescription]=useState(''),[hours,setHours]=useState('1'),[rate,setRate]=useState('0'),[workDate,setWorkDate]=useState(''),[ownLabor,setOwnLabor]=useState(false);
 const [unknown,setUnknown]=useState<'part'|'labor'>(),[receipt,setReceipt]=useState(''),lock=useRef(false);
 const job=detail?.job?.id===selectedJobId?detail?.job:null,editable=!!job&&['draft','collecting','rejected'].includes(String(job.proofStatus??job.status));
 const qty=fixedUnits(quantity,3,100000000),p=fixedUnits(price,2,100000000),c=fixedUnits(cost,2,100000000),h=fixedUnits(hours,2,1000000),r=fixedUnits(rate,2,100000000);
 const partReady=qty!==null&&qty>0&&p!==null&&c!==null&&part.trim().length>0&&part.trim().length<=200&&partNo.trim().length<=120&&partNote.trim().length<=5000;
 const laborReady=h!==null&&h>0&&r!==null&&description.trim().length>0&&description.trim().length<=500&&(!workDate||/^\d{4}-\d{2}-\d{2}$/.test(workDate));
 function clearPart(){setPart('');setPartNo('');setQuantity('1');setPrice('0');setCost('0');setPartNote('');}
 function clearLabor(){setDescription('');setHours('1');setRate('0');setWorkDate('');setOwnLabor(false);}
 function addPart(event:FormEvent){event.preventDefault();const binding=bindCapture();
  if(!canWrite||!editable||!selectedJobId||!binding?.current()||saving||lock.current||unknown||!partReady||qty===null||p===null||c===null)return;
  const id=selectedJobId,cmd={name:part.trim(),partNumber:partNo.trim()||null,quantity:qty/1000,unitPriceCents:p,unitCostCents:c,notes:partNote.trim()||null};
  lock.current=true;setReceipt('');
  void mutate(async()=>{try{if(!binding.current())return;setUnknown('part');
   const result=await moduleShellApi.snapproofos.createPart(id,cmd);if(!binding.current())return;const x=result.part;
   if(!x?.id||x.caseId!==id||x.tenantId!==binding.scope.tenantId||x.createdByUserId!==binding.scope.userId||x.name!==cmd.name||x.partNumber!==cmd.partNumber||Number(x.quantity)!==cmd.quantity||Number(x.unitPriceCents)!==p||Number(x.unitCostCents)!==c||x.notes!==cmd.notes||Number(x.totalPriceCents)!==lineCents(qty,p,1000))throw Error('Exact part save not confirmed. Review current job lines before creating another.');
   setReceipt('Exact part recorded: '+x.name+' / '+money(x.totalPriceCents)+'. No invoice or payment created.');setUnknown(undefined);clearPart();
  }finally{lock.current=false;}},{keepWorkspace:true});
 }
 function addLabor(event:FormEvent){event.preventDefault();const binding=bindCapture();
  if(!canWrite||!editable||!selectedJobId||!binding?.current()||saving||lock.current||unknown||!laborReady||h===null||r===null)return;
  const id=selectedJobId,cmd={description:description.trim(),hours:h/100,rateCents:r,workDate:workDate||null,technicianId:ownLabor?binding.scope.userId:null};
  lock.current=true;setReceipt('');
  void mutate(async()=>{try{if(!binding.current())return;setUnknown('labor');
   const result=await moduleShellApi.snapproofos.createLabor(id,cmd);if(!binding.current())return;const x=result.labor;
   if(!x?.id||x.caseId!==id||x.tenantId!==binding.scope.tenantId||x.createdByUserId!==binding.scope.userId||x.description!==cmd.description||Number(x.hours)!==cmd.hours||Number(x.rateCents)!==r||(x.workDate?String(x.workDate).slice(0,10):null)!==cmd.workDate||x.technicianUserId!==cmd.technicianId||Number(x.totalCents)!==lineCents(h,r,100))throw Error('Exact labor save not confirmed. Review current job lines before creating another.');
   setReceipt('Exact labor recorded: '+x.description+' / '+money(x.totalCents)+'. No invoice or payment created.');setUnknown(undefined);clearLabor();
  }finally{lock.current=false;}},{keepWorkspace:true});
 }
 const parts=job&&Array.isArray(detail?.parts)?detail.parts.filter((x:Row)=>x.caseId===selectedJobId):[],labor=job&&Array.isArray(detail?.labor)?detail.labor.filter((x:Row)=>x.caseId===selectedJobId):[];
 const partTotal=parts.reduce((sum:number,x:Row)=>sum+Number(x.totalPriceCents||0),0),laborTotal=labor.reduce((sum:number,x:Row)=>sum+Number(x.totalCents||0),0);
 return <Section title="Parts and labor" description="Record actual material and labor lines for your job report. Internal cost and customer price are separate; no payment or invoice is created.">
  <Select name="Job" value={selectedJobId||''} set={id=>{if(!saving&&!unknown&&!part.trim()&&!description.trim())onSelect(id);}} required rows={jobs.map(x=>[x.id,x.reference+' / '+x.title])}/>
  {job&&canWrite&&!editable&&<State>This proof state is not editable. Review the saved job and reports.</State>}
  {receipt&&<p role="status">{receipt}</p>}
  {unknown&&<div role="alert" style={card}><p>The original {unknown} save is unconfirmed. Check the current job lines before creating any separate entry. No retry is automatic.</p><button type="button" style={quiet} disabled={saving} onClick={()=>void mutate(async()=>{},{keepWorkspace:true})}>Refresh saved cost lines</button><button type="button" style={quiet} disabled={saving} onClick={()=>{unknown==='part'?clearPart():clearLabor();setUnknown(undefined);}}>I checked the saved lines; discard uncertain draft</button></div>}
  {canWrite&&editable&&<>
   <Form onSubmit={addPart}><fieldset disabled={saving||!!unknown} style={{border:0,padding:0,minWidth:0,display:'grid',gap:8}}>
    <strong>Material or part</strong><Text name="Part" value={part} set={setPart} required/><Text name="Part number (optional)" value={partNo} set={setPartNo}/>
    <Text name="Quantity" inputMode="decimal" value={quantity} set={setQuantity} required/><div style={{display:'flex',flexWrap:'wrap',gap:6}}>{['1','2','5','10'].map(n=><button type="button" style={quiet} key={n} onClick={()=>setQuantity(n)}>{n} units</button>)}</div>
    <Text name="Internal unit cost (USD)" inputMode="decimal" value={cost} set={setCost} required/><Text name="Unit price" inputMode="decimal" value={price} set={setPrice} required/>
    <Label name="Report-visible part note (optional)"><textarea style={input} maxLength={5000} value={partNote} onChange={e=>setPartNote(e.target.value)}/></Label>
    {(qty===null||qty<=0||p===null||c===null)&&<small>Enter a positive quantity with up to three decimal places and prices with up to two decimal places.</small>}
    {qty!==null&&qty>0&&p!==null&&c!==null&&<div style={card}><strong>Line preview: {money(lineCents(qty,p,1000))}</strong><p>Recorded internal material cost: {money(lineCents(qty,c,1000))}. No amount is charged.</p></div>}
    </fieldset><Submit saving={saving} disabled={!partReady||!!unknown} label="Add part"/><button type="button" style={quiet} disabled={saving||!!unknown} onClick={clearPart}>Discard unsaved part</button>
   </Form>
   <Form onSubmit={addLabor}><fieldset disabled={saving||!!unknown} style={{border:0,padding:0,minWidth:0,display:'grid',gap:8}}>
    <strong>Actual labor</strong><Text name="Labor description" value={description} set={setDescription} required/><Text name="Actual work date (optional)" type="date" value={workDate} set={setWorkDate}/>
    <label><input type="checkbox" checked={ownLabor} onChange={e=>setOwnLabor(e.target.checked)}/> Record this as my own labor</label>
    <Text name="Hours" inputMode="decimal" value={hours} set={setHours} required/><div style={{display:'flex',flexWrap:'wrap',gap:6}}>{['0.25','0.5','1','2'].map(n=><button type="button" style={quiet} key={n} onClick={()=>setHours(n)}>{n} hours</button>)}</div>
    <Text name="Hourly rate" inputMode="decimal" value={rate} set={setRate} required/>
    {(h===null||h<=0||r===null)&&<small>Enter positive hours and a rate with up to two decimal places.</small>}
    {h!==null&&h>0&&r!==null&&<div style={card}><strong>Labor line preview: {money(lineCents(h,r,100))}</strong><p>No amount is charged.</p></div>}
    </fieldset><Submit saving={saving} disabled={!laborReady||!!unknown} label="Add labor"/><button type="button" style={quiet} disabled={saving||!!unknown} onClick={clearLabor}>Discard unsaved labor</button>
   </Form>
  </>}
  <div style={grid}><article style={card}><small>Recorded parts customer total</small><h3>{money(partTotal)}</h3>{parts.map((row:Row)=><p key={row.id}>{row.name}{row.partNumber?' / '+row.partNumber:''} x {row.quantity} - {money(row.totalPriceCents)}</p>)}</article>
   <article style={card}><small>Recorded labor total</small><h3>{money(laborTotal)}</h3>{labor.map((row:Row)=><p key={row.id}>{row.description} - {row.hours}h{row.workDate?' / '+String(row.workDate).slice(0,10):''} - {money(row.totalCents)}</p>)}</article>
   <article style={{...card,borderColor:colors.red}}><small>Recorded job report total</small><h3>{money(partTotal+laborTotal)}</h3><p>Not an invoice or payment.</p></article></div>
 </Section>;
}

function Templates({
  jobs,
  templates,
  saving,
  mutate,
  onOpenCapture,
  canWrite,
  canManage,
  ownsWorkspace,
}: {
  jobs: Row[];
  templates: Row[];
  saving: boolean;
  mutate: (task: () => Promise<unknown>) => void;
  onOpenCapture?: (id: string) => void;
  canWrite: boolean;
  canManage: boolean;
  ownsWorkspace: () => boolean;
}) {
  const [templateId, setTemplateId] = useState('');
  const [guideSearch, setGuideSearch] = useState('');
  const [guideFamily,setGuideFamily]=useState<SnapProofGuideFamily>('all');
  const [jobId, setJobId] = useState('');
  const [reviewKey, setReviewKey] = useState('');
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const visibleTemplates = templates.filter(item => matchesSnapProofGuide(item, guideSearch)&&matchesSnapProofGuideFamily(item,guideFamily));
  const template = visibleTemplates.find((item) => item.id === templateId);
  const eligibleJobs = jobs.filter((item) => ['draft', 'in_progress'].includes(item.status) && ['draft', 'collecting'].includes(item.proofStatus));
  const target = eligibleJobs.find((item) => item.id === jobId);
  const templateVersion=template&&Number.isSafeInteger(template.version)&&template.version>0?Number(template.version):undefined;
  const sameTemplate=Boolean(template&&target?.templateId===template.id);
  const attached=Boolean(sameTemplate&&(template?.isSystem||templateVersion===undefined||target?.sourceContext?.templateVersion===templateVersion||templateVersion===1&&target?.sourceContext?.templateVersion===undefined));
  const replacing = Boolean(template && target?.templateId && !attached);
  const existingGuide = replacing ? templates.find(item => item.id === target?.templateId) : null;
  const targetVersion: unknown = target?.version;
  const version = typeof targetVersion === 'number' && Number.isSafeInteger(targetVersion) && targetVersion > 0 ? targetVersion : undefined;
  const selectionKey = JSON.stringify([target?.id, target?.templateId, version, template?.id,templateVersion, template?.name, template?.defaultJobType, template?.sections]);
  const reviewing = replacing && reviewKey === selectionKey;
  useEffect(() => { if (reviewing) reviewHeading.current?.focus(); }, [reviewing]);
  useEffect(() => {
    if (templateId && !template) { setTemplateId(''); setJobId(''); setReviewKey(''); }
    else if (jobId && !target) { setJobId(''); setReviewKey(''); }
  }, [templateId, template, jobId, target]);

  function apply(expectedVersion: number) {
    if (!target || !template || saving || !ownsWorkspace()) return;
    const id = target.id;
    const guide = template.id;
    setReviewKey('');
    mutate(() => moduleShellApi.snapproofos.applyTemplate(id, guide, expectedVersion,templateVersion));
  }

  const icons = { wrench: Wrench, house: House, shield: ShieldCheck, clipboard: ClipboardCheck, camera: Camera };
  return (
    <Section
      title="Job templates"
      description="Choose the proof your crew should collect, then attach the guide to a job."
    >
      <SnapProofTemplateHelp />
      {canManage && canWrite && <CaptureGuideEditor selected={template} saving={saving} mutate={mutate} ownsWorkspace={ownsWorkspace} />}
      <h3>1. Choose a capture guide</h3>
      <div role="group" aria-label="Capture guide category" style={{display:'flex',flexWrap:'wrap',gap:8}}>
        {Object.entries(snapProofGuideFamilies).map(([key,label])=><button type="button" key={key} aria-pressed={guideFamily===key} style={{...quiet,minHeight:44,borderColor:guideFamily===key?colors.green:colors.line,maxWidth:'100%'}} disabled={saving}
          onClick={()=>{setGuideFamily(key as SnapProofGuideFamily);setReviewKey('');if(template&&!matchesSnapProofGuideFamily(template,key as SnapProofGuideFamily)){setTemplateId('');setJobId('');}}}>{label}</button>)}
      </div>
      <label style={{ display: 'grid', gap: 6 }}>
        Search capture guides
        <input style={input} value={guideSearch} disabled={saving} placeholder="Search by job type or capture step"
          onChange={event => {
            const next = event.target.value;
            setGuideSearch(next);
            setReviewKey('');
            if (template && !matchesSnapProofGuide(template, next)) { setTemplateId(''); setJobId(''); }
          }} />
      </label>
      <p role="status">{visibleTemplates.length} of {templates.length} capture guides</p>
      {guideSearch && <button type="button" style={quiet} disabled={saving} onClick={() => { setGuideSearch(''); setReviewKey(''); }}>Clear search</button>}
      {!visibleTemplates.length && <p>No capture guides match this search.</p>}
      <div style={grid}>
        {visibleTemplates.map((item) => {
          const Icon = icons[item.icon as keyof typeof icons] || ClipboardCheck;
          const active = templateId === item.id;
          return (
            <button
              type="button"
              key={item.id}
              aria-pressed={active}
              style={{ ...quiet, ...card, alignItems: 'start', textAlign: 'left', justifyContent: 'start',
                borderColor: active ? colors.green : colors.line, borderWidth: 2 }}
              disabled={saving}
              onClick={() => { if (templateId !== item.id) setJobId(''); setTemplateId(item.id); setReviewKey(''); }}
            >
              <Icon size={20} aria-hidden="true" style={{ flexShrink: 0, color: active ? colors.green : colors.muted }} />
              <span>
                <strong style={{ display: 'block' }}>{item.name}</strong>
                {!item.isSystem&&Number.isSafeInteger(item.version)&&<small>Organization guide · revision {item.version}</small>}
                <span style={{ display: 'block', marginTop: 6, fontWeight: 500, color: colors.muted }}>
                  {item.description || 'Reusable field workflow'}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {template && (
        <div style={{ ...card, marginTop: 16 }}>
          <h3 style={{ marginTop: 0 }}>2. Preview: {template.name}</h3>
          <TemplateSteps sections={template.sections} />
          {canWrite && (
            <>
              <h3>3. Attach to a job</h3>
              {eligibleJobs.length ? (
                <div data-testid="snapproof-template-attach">
                  <Select name="Job to update" value={target?.id || ''} set={(id) => { setJobId(id); setReviewKey(''); }}
                    rows={eligibleJobs.map((item) => [item.id, `${item.reference} · ${item.title}`])} />
                  <p style={{ color: colors.muted }}>
                    Applying replaces the job type and any previous guide. Existing evidence stays in place.
                  </p>
                  {replacing && target ? <>
                    <button ref={reviewButton} type="button" disabled={saving || version === undefined} style={button}
                      onClick={() => setReviewKey(selectionKey)}>Review guide replacement</button>
                    {reviewing && version !== undefined && (
                      <section aria-labelledby="snapproof-replace-guide-heading" style={{ ...card, marginTop: 12 }}>
                        <h4 id="snapproof-replace-guide-heading" ref={reviewHeading} tabIndex={-1}>Review guide replacement</h4>
                        <p><strong>{target.reference} · {target.title}</strong></p>
                        <p>Replace {target.sourceContext?.templateName||existingGuide?.name || 'the current guide'}{sameTemplate?' (previous revision)':''} with <strong>{template.name}</strong>{template.defaultJobType ? <> (job type: {String(template.defaultJobType).replaceAll('_', ' ')})</> : null}. Existing evidence stays in place.</p>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                          <button type="button" style={button} disabled={saving} onClick={() => apply(version)}>Replace guide on this job</button>
                          <button type="button" style={quiet} onClick={() => { setReviewKey(''); reviewButton.current?.focus(); }}>Keep existing guide</button>
                        </div>
                      </section>
                    )}
                  </> : <button type="button" disabled={saving || !target || attached || version === undefined} style={button} onClick={() => { if (version !== undefined) apply(version); }}>
                    {attached ? 'Already attached' : saving ? 'Applying…' : 'Apply template'}
                  </button>}
                  {target && !attached && version === undefined && <p role="status">Reload Templates to verify this job before changing its guide.</p>}
                  <div role="status" aria-atomic="true">
                    {attached && target && !saving && (
                      <p>Guide attached: <strong>{template.name}</strong> for <strong>{target.reference} · {target.title}</strong>.
                        {!onOpenCapture && ' Select this job in Mobile Capture to see what to collect.'}</p>
                    )}
                  </div>
                  {attached && target && !saving && onOpenCapture && (
                    <button type="button" style={{ ...quiet, maxWidth: '100%', textAlign: 'left' }} onClick={() => onOpenCapture(target.id)}>
                      <Camera size={18} aria-hidden="true" style={{ flexShrink: 0 }} /> Open this job in Mobile Capture
                    </button>
                  )}
                </div>
              ) : <p style={{ color: colors.muted }}>Create a job before attaching a guide. Closed jobs cannot be changed here.</p>}
            </>
          )}
        </div>
      )}
    </Section>
  );
}
type GuideStep = { key: string; label: string; guidance: string };
type GuideDraft = { templateId: string; expectedVersion?:number; name: string; description: string; defaultJobType: string; icon: string; sections: GuideStep[] };
function CaptureGuideEditor({ selected, saving, mutate, ownsWorkspace }: { selected?: Row; saving: boolean; mutate: (task: () => Promise<unknown>) => void; ownsWorkspace: () => boolean }) {
  const [draft, setDraft] = useState<GuideDraft | null>(null), [review, setReview] = useState(false), [attempted, setAttempted] = useState(false), [notice,setNotice] = useState('');
  const start = (source?: Row,edit=false) => {
    const raw=Array.isArray(source?.sections)?source.sections:[];
    const sections=raw.filter((x:unknown):x is GuideStep=>!!x&&typeof x==='object'&&'key' in x&&typeof x.key==='string'&&'label' in x&&typeof x.label==='string'&&'guidance' in x&&typeof x.guidance==='string').map((x:GuideStep,n:number)=>({key:edit?x.key:'step-'+(n+1),label:x.label,guidance:x.guidance}));
    if(edit&&(!source||source.isSystem||!Number.isSafeInteger(source.version)||source.version<1||!sections.length||sections.length!==raw.length||sections.length>40)){setNotice('Exact editable guide could not be verified. Reload or create a new guide.');return;}
    setDraft({templateId:edit?source!.id:crypto.randomUUID(),...(edit?{expectedVersion:source!.version}:{}),name:source ? edit?String(source.name):String(source.name).slice(0,144)+' - Custom' : '',description:source?.description || '',defaultJobType:source?.defaultJobType || 'field_service',icon:source?.icon || 'clipboard',sections:sections.length ? sections : [{key:'step-1',label:'',guidance:''}]});setReview(false);setAttempted(false);setNotice('');
  };
  function change(next: GuideDraft) { if(!attempted){setDraft(next);setReview(false);} }
  const valid = !!draft?.name.trim() && !!draft.sections.length && draft.sections.every(s=>s.label.trim()&&s.guidance.trim());
  function save() {
    if (!draft || !valid || !review || saving || !ownsWorkspace()) return;
    const exact = {...draft,name:draft.name.trim(),description:draft.description.trim(),defaultJobType:draft.defaultJobType.trim(),sections:draft.sections.map(s=>({...s,label:s.label.trim(),guidance:s.guidance.trim()}))};
    setAttempted(true);setNotice('Checking the exact saved guide.');
    mutate(async()=>{
      if(!ownsWorkspace())throw Error('Workspace changed.');
      try { if(exact.expectedVersion!==undefined)await moduleShellApi.snapproofos.updateTemplate(exact.templateId,{expectedVersion:exact.expectedVersion,name:exact.name,description:exact.description,defaultJobType:exact.defaultJobType,sections:exact.sections});else await moduleShellApi.snapproofos.createTemplate(exact); } catch { /* Recover by exact ID, never generate a second ID. */ }
      if(!ownsWorkspace())throw Error('Workspace changed.');
      const {templates}=await moduleShellApi.snapproofos.templates();
      if(!ownsWorkspace())return;
      const verified=templates.find(t=>t.id===exact.templateId&&!t.isSystem&&(exact.expectedVersion===undefined||t.version===exact.expectedVersion+1)&&t.name===exact.name&&(t.description||'')===exact.description&&t.defaultJobType===exact.defaultJobType&&(exact.expectedVersion!==undefined||t.icon===exact.icon)&&JSON.stringify(t.sections?.map((s:GuideStep)=>({key:s.key,label:s.label,guidance:s.guidance})))===JSON.stringify(exact.sections));
      if(!verified){setNotice(exact.expectedVersion!==undefined?'Revision not confirmed. Recover the same reviewed revision or cancel and reload the guide before a new edit.':'Save not confirmed. Retry the same reviewed guide; no new command is created.');throw Error('Custom guide not confirmed.');}
      setDraft(null);setReview(false);setAttempted(false);setNotice(exact.expectedVersion!==undefined?'Current organization guide revision verified. Previously attached jobs keep their own capture instructions until explicitly replaced.':'Reusable guide saved to this organization. Choose it from the capture guides below and attach it to a job.');
    });
  }
  return <section style={{...card,display:'grid',gap:10,minWidth:0}} aria-label="Organization capture guide editor">
    <h3 style={{margin:0}}>Your organization's capture guides</h3>
    <p style={{color:colors.muted,margin:0}}>Create reusable instructions for your crew. Keep customer data, passwords, actual evidence and private job details out of templates.</p>
    {!draft && <div style={{display:'flex',flexWrap:'wrap',gap:8}}><button type="button" style={quiet} disabled={saving} onClick={()=>start()}>Build a custom capture guide</button>{selected&&<button type="button" style={quiet} disabled={saving} onClick={()=>start(selected)}>Customize selected guide</button>}{selected&&!selected.isSystem&&Number.isSafeInteger(selected.version)&&selected.version>0&&<button type="button" style={quiet} disabled={saving} onClick={()=>start(selected,true)}>Edit organization guide</button>}</div>}
    {draft&&<>
      {draft.expectedVersion!==undefined&&<p>Editing revision {draft.expectedVersion}. Existing job snapshots and evidence will not change.</p>}
      <fieldset disabled={saving||attempted} style={{display:'grid',gap:10,minWidth:0,border:0,padding:0}}>
        <label>Guide name<input style={input} maxLength={160} value={draft.name} onChange={e=>change({...draft,name:e.target.value})}/></label>
        <label>Guide description<textarea style={{...input,width:'100%'}} maxLength={5000} value={draft.description} onChange={e=>change({...draft,description:e.target.value})}/></label>
        <label>Job type<input style={input} maxLength={80} value={draft.defaultJobType} onChange={e=>change({...draft,defaultJobType:e.target.value})}/></label>
        {draft.sections.map((step,n)=><fieldset key={step.key} style={{...card,display:'grid',gap:8,minWidth:0}}><legend>Capture step {n+1}</legend><label>Step {n+1} title<input style={input} maxLength={160} value={step.label} onChange={e=>change({...draft,sections:draft.sections.map(s=>s.key===step.key?{...s,label:e.target.value}:s)})}/></label><label>Step {n+1} instructions<textarea style={{...input,width:'100%'}} maxLength={2000} value={step.guidance} onChange={e=>change({...draft,sections:draft.sections.map(s=>s.key===step.key?{...s,guidance:e.target.value}:s)})}/></label>
          <button type="button" style={quiet} disabled={n===0} onClick={()=>{const steps=[...draft.sections];[steps[n-1],steps[n]]=[steps[n],steps[n-1]];change({...draft,sections:steps});}}>Move step {n+1} up</button>
          <button type="button" style={quiet} disabled={n===draft.sections.length-1} onClick={()=>{const steps=[...draft.sections];[steps[n],steps[n+1]]=[steps[n+1],steps[n]];change({...draft,sections:steps});}}>Move step {n+1} down</button>
          <button type="button" style={quiet} disabled={draft.sections.length===1} onClick={()=>change({...draft,sections:draft.sections.filter(s=>s.key!==step.key)})}>Remove step {n+1}</button></fieldset>)}
        <button type="button" style={quiet} disabled={draft.sections.length>=40} onClick={()=>change({...draft,sections:[...draft.sections,{key:crypto.randomUUID(),label:'',guidance:''}]})}>Add capture step</button>
      </fieldset>
      {!review&&<button type="button" style={button} disabled={!valid||!draft.defaultJobType.trim()||saving} onClick={()=>setReview(true)}>Review reusable guide</button>}
      {review&&<section aria-label="Review custom capture guide" style={card}><strong>{draft.name}</strong><TemplateSteps sections={draft.sections}/><button type="button" style={button} disabled={saving} onClick={save}>{attempted?'Retry exact guide save':draft.expectedVersion!==undefined?'Save reviewed guide revision':'Save organization capture guide'}</button></section>}
      {(!attempted||draft.expectedVersion!==undefined)&&<button type="button" style={quiet} disabled={saving} onClick={()=>{setDraft(null);setReview(false);}}>Cancel guide editor</button>}
    </>}
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
function TemplateSteps({ sections }: { sections: unknown }) {
  const steps = Array.isArray(sections) ? sections.filter(
    (step): step is { key?: string; label: string; guidance?: string } =>
      step !== null && typeof step === 'object' && typeof step.label === 'string' && step.label.trim().length > 0,
  ) : [];
  if (!steps.length) return <p style={{ color: colors.muted }}>No capture steps are listed for this template.</p>;
  return (
    <ol style={{ display: 'grid', gap: 12, paddingLeft: 24 }}>
      {steps.map((step, index) => (
        <li key={index}>
          <strong>{step.label}</strong>
          {typeof step.guidance === 'string' && <div style={{ color: colors.muted, marginTop: 2 }}>{step.guidance}</div>}
        </li>
      ))}
    </ol>
  );
}
function Team({ rows }: { rows: Row[] }) {
  return (
    <Section
      title="Team and assignment"
      description="See who can work in SnapProofOS and assign the right person to each job. Manage membership and roles in OperatorOS."
    >
      <div style={grid}>
        {rows.map((item) => (
          <article key={item.id} style={card}>
            <h3>{item.name || item.email}</h3>
            <p style={{ color: colors.muted }}>{item.email}</p>
            <Status value={`${item.role} · ${item.moduleAccess}`} />
          </article>
        ))}
      </div>
    </Section>
  );
}
function Activity({ rows }: { rows: Row[] }) {
  return (
    <Section
      title="Activity and audit"
      description="See who completed each field action and when, all in your organization’s activity history."
    >
      <div style={{ display: 'grid', gap: 8 }}>
        {rows.length ? (
          rows.map((item) => (
            <article key={item.id} style={card}>
              <Status value={item.event_type || item.eventType} />
              <strong style={{ display: 'block', marginTop: 5 }}>{item.summary}</strong>
              <small style={{ color: colors.muted }}>
                {new Date(item.created_at || item.createdAt).toLocaleString()}
              </small>
            </article>
          ))
        ) : (
          <State>No activity yet.</State>
        )}
      </div>
    </Section>
  );
}
function Branding({
  value,
  saving,
  mutate,
  canManage,
}: {
  value: Row;
  saving: boolean;
  mutate: (task: () => Promise<unknown>) => void;
  canManage: boolean;
}) {
  const [company, setCompany] = useState(value.companyName || '');
  const [accent, setAccent] = useState(value.accentColor || '#dc2626');
  const [footer, setFooter] = useState(value.footerText || '');
  const [email, setEmail] = useState(value.contactEmail || '');
  const [phone, setPhone] = useState(value.contactPhone || '');
  const [website, setWebsite] = useState(value.website || '');
  const [logo, setLogo] = useState<File | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canManage) return;
    void mutate(async () => {
      await moduleShellApi.snapproofos.updateBranding({
        companyName: company || null,
        accentColor: accent,
        footerText: footer || null,
        contactEmail: email || null,
        contactPhone: phone || null,
        website: website || null,
      });
      if (logo) {
        await moduleShellApi.snapproofos.uploadBrandingLogo({
          originalName: logo.name,
          declaredMimeType: logo.type,
          contentBase64: await base64(logo),
        });
        setLogo(null);
      }
    });
  };
  return (
    <Section
      title="Organization branding"
      description="Approved reports snapshot these values so later brand changes cannot rewrite historical documents."
    >
      {canManage ? <Form onSubmit={submit}>
        <Text name="Company name" value={company} set={setCompany} />
        <Text name="Accent color" value={accent} set={setAccent} type="color" />
        <Text name="Report footer" value={footer} set={setFooter} />
        <Text name="Contact email" value={email} set={setEmail} type="email" />
        <Text name="Contact phone" value={phone} set={setPhone} />
        <Text name="Website" value={website} set={setWebsite} type="url" />
        <Label name="Report logo (PNG or JPEG)">
          <input
            aria-label="Report logo (PNG or JPEG)"
            type="file"
            accept="image/png,image/jpeg"
            onChange={(event) => setLogo(event.target.files?.[0] || null)}
            style={input}
          />
        </Label>
        <Submit saving={saving} label="Save branding" />
      </Form> : <State>Only an organization administrator can change report branding. You can still download and review the current logo below.</State>}
      {value.logoAttachmentId && (
        <button
          style={quiet}
          onClick={() =>
            void moduleShellApi.snapproofos
              .downloadBrandingLogo()
              .then((blob) => saveBlob(blob, 'snapproofos-organization-logo'))
          }
        >
          <Download size={14} />
          Download current logo
        </button>
      )}
      <State>
        Profile, team, usage, plan access, and billing controls remain in OperatorOS.
      </State>
    </Section>
  );
}

function ReportExportRecovery({jobId,report,bindDownload,downloadStored,blocked,onSeparate,busy}:{jobId:string;report:Row;bindDownload:(jobId:string)=>()=>boolean;downloadStored:(row:Row)=>Promise<boolean>;blocked:ExportFormat[];onSeparate:(format:ExportFormat)=>void;busy:boolean}){
 const [rows,setRows]=useState<Row[]>(),[truncated,setTruncated]=useState(false),[working,setWorking]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const [pdfId,setPdfId]=useState(''),[docxId,setDocxId]=useState(''),[packageChecked,setPackageChecked]=useState(false);
 const active=useRef<AbortController>();useEffect(()=>()=>active.current?.abort(),[jobId,report.id,report.version]);
 async function find(){if(active.current||busy||!Number.isSafeInteger(report.version)||report.version<1)return;const tenant=getActiveTenantId(),owns=bindDownload(jobId);if(!tenant||!owns())return;
  const c=new AbortController();active.current=c;setWorking(true);setRows(undefined);setNotice('');setError('');setPdfId('');setDocxId('');setPackageChecked(false);
  try{const response=await fetch('/api/modules/snapproofos/reports/'+encodeURIComponent(report.id)+'/exports?expectedVersion='+report.version,{signal:c.signal,credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'X-Tenant-Id':tenant}});const result=await response.json();
   if(c.signal.aborted||!owns())return;
   if(!response.ok||!response.headers.get('cache-control')?.includes('no-store')||result.reportId!==report.id||result.jobId!==jobId||result.reportVersion!==report.version||!Array.isArray(result.exports)||result.exports.length>100||typeof result.truncated!=='boolean'||result.exports.some((r:Row)=>r.caseId!==jobId||typeof r.createdAt!=='string'||!Number.isFinite(Date.parse(r.createdAt))||!exactExportReceipt(r,report.id,r.format)))throw Error('Exact saved report exports could not be confirmed. No new file was created.');
   setRows(result.exports);setTruncated(result.truncated);setNotice('Existing stored exports checked. Nothing new was created.');
  }catch(e){if(!c.signal.aborted&&owns())setError(errorText(e));}finally{if(active.current===c){active.current=undefined;if(!c.signal.aborted)setWorking(false);}}
 }
 const chosenPdf=rows?.find(r=>r.id===pdfId&&r.format==='pdf'),chosenDocx=rows?.find(r=>r.id===docxId&&r.format==='docx');
 const reportFingerprint=typeof report.contentHash==='string'&&/^[a-f0-9]{64}$/.test(report.contentHash)?report.contentHash:'';
 const packageEligible=!!chosenPdf&&chosenPdf.byteLength<=8*1024*1024&&(!docxId||!!chosenDocx&&chosenDocx.byteLength<=8*1024*1024)&&!!reportFingerprint&&report.status==='approved';
 async function packageReport(){
  if(!packageEligible||!chosenPdf||!packageChecked||active.current||busy||working)return;
  const tenant=getActiveTenantId(),owns=bindDownload(jobId);if(!tenant||!owns())return;
  const c=new AbortController();active.current=c;setWorking(true);setNotice('');setError('');
  const current=()=>!c.signal.aborted&&owns()&&getActiveTenantId()===tenant;
  try{
   const params=new URLSearchParams({expectedVersion:String(report.version),expectedContentHash:reportFingerprint,pdfId:chosenPdf.id,pdfHash:chosenPdf.exportHash,...(chosenDocx?{docxId:chosenDocx.id,docxHash:chosenDocx.exportHash}:{})});
   const response=await fetch('/api/modules/snapproofos/reports/'+encodeURIComponent(report.id)+'/delivery-package?'+params,{signal:c.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenant}});
   if(!current())return;
   const h=response.headers,expected=h.get('x-snapproof-package-sha256');
   if(!response.ok||!h.get('cache-control')?.includes('no-store')||h.get('content-type')!=='application/zip'||h.get('x-snapproof-report-id')!==report.id||h.get('x-snapproof-report-version')!==String(report.version)||h.get('x-snapproof-report-sha256')!==reportFingerprint||h.get('x-snapproof-pdf-id')!==pdfId||h.get('x-snapproof-pdf-sha256')!==chosenPdf.exportHash||h.get('x-snapproof-docx-id')!==(chosenDocx?.id??'none')||h.get('x-snapproof-docx-sha256')!==(chosenDocx?.exportHash??'none')||!expected||!/^[a-f0-9]{64}$/.test(expected))throw Error('The exact approved package could not be verified. No file was saved.');
   const blob=await response.blob();if(!current())return;
   if(blob.size<22||blob.size>16*1024*1024+8192)throw Error('Unexpected package size. No file was saved.');
   const bytes=new Uint8Array(await blob.arrayBuffer());const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
   if(!current())return;if(digest!==expected||bytes[0]!==0x50||bytes[1]!==0x4b||bytes[2]!==3||bytes[3]!==4)throw Error('The package integrity check failed. No file was saved.');
   saveBlob(blob,'snapproof-'+report.id+'-r'+report.version+'-private-package.zip');setNotice('Exact approved package downloaded with verified SHA-256. Nothing was sent or shared.');setPackageChecked(false);
  }catch(e){if(current())setError(errorText(e));}finally{if(active.current===c){active.current=undefined;if(!c.signal.aborted)setWorking(false);}}
 }
 return <section aria-label="Recover stored approved report exports" style={{...card,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere',marginTop:12}}>
  <strong>Recover an existing approved PDF or DOCX</strong><p style={{margin:0,color:colors.muted,fontSize:13}}>Read only, exact report revision. If generation was interrupted, choose an already saved file by its recorded time and fingerprint instead of creating a duplicate.</p>
  {!!blocked.length&&<p style={{color:'#fcd34d'}}>A prior {blocked.join(' or ').toUpperCase()} request was not confirmed. Check stored exports before generating another.</p>}
  <button type="button" style={quiet} disabled={busy||working} onClick={()=>void find()}>Find stored files for this report</button>{error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {rows&&<><p>{rows.length} exact stored exports.{truncated?' First 100 shown.':''}</p>{rows.map(r=><div key={r.id} style={{...card,display:'grid',gap:6,minWidth:0}}><strong>{r.filename}</strong><span>{new Date(r.createdAt).toLocaleString()} / {r.byteLength} bytes</span><small style={{fontFamily:'monospace'}}>SHA-256: {r.exportHash}</small><button type="button" style={quiet} disabled={busy||working} onClick={()=>void downloadStored(r)}>Recover stored {r.format.toUpperCase()} file</button></div>)}
  {rows&&reportFingerprint&&<section aria-label="Private approved report package" style={{...card,display:'grid',gap:8,minWidth:0,overflowWrap:'anywhere'}}>
   <strong>Prepare a private delivery package</strong><p style={{margin:0,color:colors.muted}}>Choose an exact stored PDF, plus an optional editable DOCX from the same approved revision. A ZIP contains those files, their checksum manifest and a private handoff note. No raw evidence, recipient or share link is included.</p>
   <label>Approved PDF<select aria-label="Approved PDF" style={input} value={pdfId} disabled={busy||working} onChange={e=>{setPdfId(e.target.value);setPackageChecked(false);}}><option value="">Choose existing PDF</option>{rows.filter(r=>r.format==='pdf'&&r.byteLength<=8*1024*1024).map(r=><option key={r.id} value={r.id}>{new Date(r.createdAt).toLocaleString()} / {r.exportHash.slice(0,12)}</option>)}</select></label>
   <label>Optional editable DOCX<select aria-label="Optional editable DOCX" style={input} value={docxId} disabled={busy||working} onChange={e=>{setDocxId(e.target.value);setPackageChecked(false);}}><option value="">Do not include editable copy</option>{rows.filter(r=>r.format==='docx'&&r.byteLength<=8*1024*1024).map(r=><option key={r.id} value={r.id}>{new Date(r.createdAt).toLocaleString()} / {r.exportHash.slice(0,12)}</option>)}</select></label>
   {!rows.some(r=>r.format==='pdf'&&r.byteLength<=8*1024*1024)&&<p>No suitable saved PDF. Generate an approved PDF first, then find stored files again. Package limit: 8 MiB per file.</p>}
   <label><input type="checkbox" checked={packageChecked} disabled={!packageEligible||busy||working} onChange={e=>setPackageChecked(e.target.checked)}/> I selected these exact approved files for private local use. I will separately verify any intended recipient and delivery permissions.</label>
   <button type="button" style={button} disabled={!packageEligible||!packageChecked||busy||working} onClick={()=>void packageReport()}><Download size={14}/>Download verified private ZIP</button>
  </section>}
  {blocked.map(format=><button key={format} type="button" style={quiet} disabled={busy||working} onClick={()=>onSeparate(format)}>Allow a separate new {format.toUpperCase()} export</button>)}
  </>}
 </section>;
}

function Reports({
  bindDownload,
  detail,
  exports,
  saving,
  mutate,
  setLastShare,
  canWrite,
  canManage,
  selectedReportId,
}: {
  bindDownload:(jobId:string,needsWrite?:boolean)=>()=>boolean;
  detail: Row | null;
  exports: Row[];
  saving: boolean;
  mutate: (task: () => Promise<unknown>) => void;
  setLastShare: (url: string | null) => void;
  canWrite: boolean;
  canManage: boolean;
  selectedReportId?: string | null;
}) {
  const reports = detail?.reports || [];
  const job = detail?.job;
  const sourceContext = (job?.sourceContext ?? {}) as Row;
  const tradeFlowJobId =
    sourceContext.sourceModule === 'tradeflowkit' &&
    typeof sourceContext.jobId === 'string' &&
    /^[0-9a-f-]{36}$/i.test(sourceContext.jobId)
      ? sourceContext.jobId
      : null;
  const [draftTitle,setDraftTitle]=useState(()=>job?`${job.reference} Client Field Report`:'');
  const [draftType,setDraftType]=useState('full_report'),[draftTone,setDraftTone]=useState('client_friendly');
  const [draftReceipt,setDraftReceipt]=useState<{id:string;title:string;hash:string}>(),[draftUnknown,setDraftUnknown]=useState(false);
  const draftLock=useRef(false);
  const reportTypes=[['full_report','Full field report'],['client_summary','Client summary'],['technical_summary','Technical summary'],['estimate','Estimate record'],['change_order','Change order record'],['executive_summary','Executive summary']];
  const tones=[['client_friendly','Client friendly'],['technical','Technical'],['executive','Executive'],['concise','Concise'],['detailed','Detailed']];
  const create = (event:FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canWrite || !job || saving || draftLock.current || draftUnknown || draftReceipt || !draftTitle.trim() || draftTitle.trim().length>200) return;
    const owns=bindDownload(job.id,true);if(!owns())return;
    const title=draftTitle.trim(),reportType=draftType,tone=draftTone;
    draftLock.current=true;
    void mutate(async()=>{
      try{
        const result=await moduleShellApi.snapproofos.generateReport({jobId:job.id,title,reportType,tone}),report=result?.report;
        if(!owns())return;
        if(!report?.id||report.caseId!==job.id||report.status!=='draft'||report.title!==title||report.reportType!==reportType||report.tone!==tone||!Number.isSafeInteger(report.version)||report.version<1||!(/^[a-f0-9]{64}$/.test(report.contentHash)))throw Error('The exact stored draft could not be confirmed. Review existing reports before creating another.');
        setDraftReceipt({id:report.id,title,hash:report.contentHash});
      }catch(reason){if(owns())setDraftUnknown(true);throw reason;}
      finally{draftLock.current=false;}
    });
  };
  const downloadLock=useRef(false);
  const [readingExport,setReadingExport]=useState(false),[downloadError,setDownloadError]=useState(''),[recoveryRequired,setRecoveryRequired]=useState<Record<string,ExportFormat[]>>({});
  const exportReport = (reportId: string, format: ExportFormat) => {
    if (!canWrite) return;
    if (!job||downloadLock.current||saving||recoveryRequired[reportId]?.includes(format)) return;
    const owns=bindDownload(job.id,true);
    if(!owns())return;
    downloadLock.current=true;
    setDownloadError('');
    void mutate(async () => {
      try{
        const result = await moduleShellApi.snapproofos.createReportExport(reportId, format);
        if(!exactExportReceipt(result?.export,reportId,format))
          throw new Error('The export receipt did not match this approved report. Check export history before creating another file.');
        await saveExactExport(result.export,owns);
      }catch(reason){if(owns())setRecoveryRequired(old=>({...old,[reportId]:[...new Set([...(old[reportId]??[]),format])]}));throw reason;}finally{downloadLock.current=false;}
    });
  };
  async function downloadStored(row:Row):Promise<boolean>{
    if(!job||row.caseId!==job.id||downloadLock.current||saving||!exactExportReceipt(row,row.reportId,row.format))return false;
    const owns=bindDownload(job.id);
    if(!owns())return false;
    downloadLock.current=true;setReadingExport(true);setDownloadError('');
    try{await saveExactExport(row,owns);if(owns())setRecoveryRequired(old=>({...old,[row.reportId]:(old[row.reportId]??[]).filter(format=>format!==row.format)}));return true;}
    catch(reason){setDownloadError(errorText(reason));return false;}
    finally{downloadLock.current=false;setReadingExport(false);}
  }
  const share = (reportId: string) => {
    if (!canWrite) return;
    void mutate(async () => {
      const result = await moduleShellApi.snapproofos.createShareLink(reportId, {
        expiresInDays: 7,
        allowDownload: true,
      });
      setLastShare(result.shareLink.url);
    });
  };
  return (
    <div style={{ marginTop: 22 }}>
      <Section
        title="Reports, exports, and secure shares"
        description="Move each customer report from draft to approval, download a checked PDF or DOCX file, and create a share link that expires and can be revoked."
      >
        {job&&<div className="snapproof-review-desk-header" style={{...card,marginBottom:12}}>
          <span className="snapproof-review-desk-icon" aria-hidden="true"><ClipboardCheck size={25}/></span>
          <div><span className="snapproof-hero-kicker">Selected job report workspace</span><h3>{job.reference} · {job.title}</h3><p style={{color:colors.muted,margin:'5px 0 0'}}>Draft composition and approved exports belong to this job. Cross-job manager review is separate above.</p></div>
        </div>}
        {job&&canWrite&&<form aria-label="Compose a private field report" onSubmit={create} style={{...card,display:'grid',gap:10,minWidth:0,overflowWrap:'anywhere',borderColor:'#4b686e'}}>
          <strong>Compose your field report</strong><p style={{margin:0,color:colors.muted}}>Job {job.reference}: {job.title}. Choose the report identity and tone. The saved draft captures current server records; the type and tone labels do not remove records or verify evidence. Approval remains separate.</p>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,130px),1fr))',gap:8}}>
            {[['Findings',detail?.findings],['Evidence records',detail?.files],['Customer-visible notes',Array.isArray(detail?.notes)?detail.notes.filter((n:Row)=>n.customerVisible||n.noteType==='customer_facing'):undefined],['Parts',detail?.parts],['Labor',detail?.labor]].map(([name,rows])=><div key={String(name)} style={{background:colors.panel,padding:10,borderRadius:6}}><strong>{Array.isArray(rows)?rows.length:'Unknown'}</strong><div style={{color:colors.muted,fontSize:12}}>{String(name)}</div></div>)}
          </div>
          <label>Draft report title<input style={input} required maxLength={200} value={draftTitle} disabled={saving||draftUnknown||!!draftReceipt} onChange={e=>setDraftTitle(e.target.value)}/></label>
          <label>Report type<select aria-label="Report type" style={input} value={draftType} disabled={saving||draftUnknown||!!draftReceipt} onChange={e=>setDraftType(e.target.value)}>{reportTypes.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
          <label>Report tone<select aria-label="Report tone" style={input} value={draftTone} disabled={saving||draftUnknown||!!draftReceipt} onChange={e=>setDraftTone(e.target.value)}>{tones.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
          <button style={button} disabled={saving||draftUnknown||!!draftReceipt||!draftTitle.trim()}>Generate draft report</button>
          {draftReceipt&&<><p role="status">Saved exact private draft: {draftReceipt.title}. Fingerprint {draftReceipt.hash}. No report was approved or sent.</p><button type="button" style={quiet} onClick={()=>document.getElementById('snapproof-field-report-'+draftReceipt.id)?.scrollIntoView({block:'center'})}>Go to saved draft</button><button type="button" style={quiet} disabled={saving} onClick={()=>setDraftReceipt(undefined)}>Compose another separate draft</button></>}
          {draftUnknown&&<><p role="alert">Draft creation is unconfirmed. Check the saved reports below or reload the job; do not create another copy until you have checked.</p><button type="button" style={quiet} disabled={saving} onClick={()=>{void mutate(async()=>{});}}>Check saved report list</button><button type="button" style={quiet} disabled={saving} onClick={()=>setDraftUnknown(false)}>I checked the current list; prepare a separate draft</button></>}
        </form>}
        <div style={{ ...grid, marginTop: 12 }}>
          {reports.map((item: Row) => {
            const highlighted = item.id === selectedReportId;
            const verifiedExports = exports.filter((exported) => exported.caseId===job?.id&&exactExportReceipt(exported,item.id,exported.format));
            return (
            <article
              key={item.id}
              id={`snapproof-field-report-${item.id}`}
              data-highlighted={highlighted ? 'true' : undefined}
              aria-current={highlighted ? 'true' : undefined}
              style={{ ...card, borderColor: highlighted ? colors.green : colors.line, background: highlighted ? '#102a28' : colors.raised, boxShadow: highlighted ? '0 0 0 3px rgba(52,211,153,.13)' : undefined }}
            >
              <Status value={item.status} />
              <h3>{item.title}</h3>
              <p style={{color:colors.muted,fontSize:13}}>{reportTypes.find(([value])=>value===item.reportType)?.[1]??'Recorded report'} / {tones.find(([value])=>value===item.tone)?.[1]??'Recorded tone'}</p>
              {verifiedExports.length ? (
                <div style={{ color: colors.green, fontSize: 12 }}>
                  File verified · {verifiedExports.length} checked export{verifiedExports.length === 1 ? '' : 's'} available
                </div>
              ) : (
                <div style={{ color: colors.muted, fontSize: 12 }}>
                  {item.status === 'approved'
                    ? 'Report approved · create an export to verify the downloadable file'
                    : item.status === 'in_review'
                      ? 'Report submitted for review · no verified export yet'
                      : 'Report draft saved · no verified export yet'}
                </div>
              )}
              {job&&<SnapProofReportReview key={item.id+':'+item.version} job={job} report={item} canReview={canManage&&canWrite} canSubmit={canWrite} saving={saving} bind={bindDownload} mutate={mutate}/>}
              <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginTop: 12 }}>
                {canWrite && item.status === 'approved' && (
                  <>
                    <button style={quiet} disabled={saving||readingExport||recoveryRequired[item.id]?.includes('pdf')} onClick={() => exportReport(item.id, 'pdf')}>
                      <Download size={14} />
                      Create / download PDF
                    </button>
                    <button style={quiet} disabled={saving||readingExport||recoveryRequired[item.id]?.includes('docx')} onClick={() => exportReport(item.id, 'docx')}>
                      <Download size={14} />
                      DOCX
                    </button>
                    <button style={quiet} disabled={saving} onClick={() => share(item.id)}>
                      <Link2 size={14} />
                      Share
                    </button>
                  </>
                )}
              </div>
              {job&&<SnapProofShareReview jobId={String(job.id)} reportId={String(item.id)} canWrite={canWrite} saving={saving} bind={bindDownload}/>}
              {item.status==='approved'&&job&&<ReportExportRecovery key={'recover:'+item.id+':'+item.version} jobId={job.id} report={item} bindDownload={bindDownload} downloadStored={downloadStored} blocked={recoveryRequired[item.id]??[]} busy={saving||readingExport} onSeparate={format=>setRecoveryRequired(old=>({...old,[item.id]:(old[item.id]??[]).filter(x=>x!==format)}))}/>}
              {item.status === 'approved' && (() => {
                const hasVerifiedPdf = verifiedExports.some(exported => exported.format === 'pdf');
                if (!tradeFlowJobId) {
                  return (
                    <p style={{ color: colors.muted, fontSize: 12, lineHeight: 1.5, marginTop: 12 }}>
                      Returning proof to TradeFlowKit is available only when the field job originated from a TradeFlowKit job. This approved report can still be downloaded or shared from SnapProofOS.
                    </p>
                  );
                }
                if (!hasVerifiedPdf) {
                  return (
                    <p style={{ color: '#fcd34d', fontSize: 12, lineHeight: 1.5, marginTop: 12 }}>
                      Download the approved PDF first. SnapProofOS must create and verify that file before it can be attached to the originating TradeFlowKit job.
                    </p>
                  );
                }
                return (
                  <div style={{ marginTop: 14 }}>
                    <OutcomeWorkflowAction
                      workflowKey="snapproof.approved_report_to_tradeflowkit"
                      aggregateId={item.id}
                      sourceVersion={item.version}
                      sourceDeepLink={`/modules/snapproofos/reports/${item.id}`}
                      title="Return approved proof to the original TradeFlowKit job"
                      description={`Attach “${item.title}” to the exact job that requested this field proof, without changing its quote, invoice, payment, or job status.`}
                      destinationLabel="TradeFlowKit"
                      actionLabel="Review TradeFlowKit attachment"
                      payload={{ tradeFlowJobId }}
                      previewItems={[
                        { label: 'One verified PDF attachment', detail: 'Uses the latest approved SnapProofOS PDF after SnapProofOS confirms the file is unchanged.' },
                        { label: 'One link on the originating TradeFlowKit job', detail: 'The attachment stays tied to the existing customer job that created this proof request.' },
                      ]}
                      confirmationText="I reviewed the destination job and approved report. This adds the verified PDF as a job attachment only; it does not send it to the customer, issue an invoice, collect payment, or change job status."
                      disabled={!canWrite}
                      disabledReason={!canWrite ? 'You need proof edit access to return this report to TradeFlowKit.' : undefined}
                      testId={`snapproof-tradeflow-handoff-${item.id}`}
                    />
                  </div>
                );
              })()}
            </article>
          );})}
        </div>
        <h3>Export history</h3>
        {downloadError&&<p role="alert">{downloadError}</p>}
        <div style={grid}>
          {exports
            .filter((item) => item.caseId === job?.id)
            .map((item) => !item.reportId||!exactExportReceipt(item,item.reportId,item.format) ? (
              <article key={item.id} style={card}>
                <p>Earlier export record</p>
                <small style={{color:colors.muted}}>This record has no verifiable PDF or DOCX to download.</small>
              </article>
            ) : (
              <article key={item.id} style={card}>
                <Status value={item.format} />
                <p>{item.filename}</p>
                <small style={{ color: colors.green }}>
                  File verified{item.byteLength ? ` · ${Math.max(1, Math.ceil(Number(item.byteLength) / 1024)).toLocaleString()} KB` : ''}
                </small>
                <button
                  style={quiet}
                  disabled={saving||readingExport}
                  onClick={() => void downloadStored(item)}
                >
                  <Download size={14} />
                  Download verified file
                </button>
              </article>
            ))}
        </div>
      </Section>
    </div>
  );
}
