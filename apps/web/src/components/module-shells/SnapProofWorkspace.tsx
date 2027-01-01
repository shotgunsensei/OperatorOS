'use client';

import CoreSuiteSection from './CoreSuiteSection';

import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Archive,
  Camera,
  BriefcaseBusiness,
  FileText,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileClock,
  Plus,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  moduleShellApi,
  type SnapProofCase,
  type SnapProofEvidence,
  type SnapProofReport,
} from '@/lib/auth';
import { cardStyle, fontSize, radius, semantic, space } from '@/lib/design-tokens';
import { EmptyState, LoadingState } from '@/components/ExperiencePrimitives';
import SnapProofFieldWorkspace, { type SnapProofFieldTab } from './SnapProofFieldWorkspace';
import type { SnapProofRouteArea } from './SnapProofRoute.contract';
import CoreSuiteWorkdayBrief from './CoreSuiteWorkdayBrief';
import { buildSnapProofWorkflowFocus } from '@/lib/companion-workflow';
import quality from './CreativeWorkspaceQuality.module.css';

type Tab = 'dashboard' | 'customers' | 'projects' | 'jobs' | 'capture' | 'work' | 'costs' | 'templates' | 'team' | 'activity' | 'cases' | 'evidence' | 'review' | 'findings' | 'reports' | 'share' | 'exports' | 'custody' | 'retention' | 'branding' | 'settings';
const fieldTabs = new Set<Tab>(['customers', 'projects', 'jobs', 'capture', 'work', 'costs', 'templates', 'team', 'activity', 'reports', 'share', 'exports', 'branding']);

interface SnapProofWorkspaceProps {
  view: SnapProofRouteArea;
  recordId?: string;
  tenantKey?: string;
  hrefFor?: (path: string) => string;
  canWrite?: boolean;
  canManage?: boolean;
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  border: `1px solid ${semantic.border}`,
  background: semantic.bg,
  color: semantic.text,
  borderRadius: radius.sm,
  padding: '10px 12px',
  font: 'inherit',
  boxSizing: 'border-box',
};
const buttonStyle: React.CSSProperties = {
  border: 0,
  borderRadius: radius.sm,
  background: '#b91c1c',
  color: '#ffffff',
  fontWeight: 750,
  padding: '10px 15px',
  cursor: 'pointer',
};
const subtleButton: React.CSSProperties = {
  ...buttonStyle,
  background: semantic.bgPanel,
  border: `1px solid ${semantic.border}`,
  color: semantic.textMuted,
};
const dangerButton: React.CSSProperties = {
  ...subtleButton,
  borderColor: `${semantic.accentDanger}66`,
  color: semantic.accentDanger,
};

function errorText(error: any) {
  return error?.error || error?.message || "We couldn't process that in SnapProof. Please try again.";
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

async function getReportById(reportId: string, tenantKey?: string): Promise<SnapProofReport> {
  const response = await fetch(`/api/modules/snapproofos/reports/${encodeURIComponent(reportId)}`, {
    credentials: 'include',
    headers: tenantKey ? { 'X-Tenant-Id': tenantKey } : undefined,
  });
  const body = await response.json().catch(() => ({ error: 'The requested report could not be loaded.' }));
  if (!response.ok) throw { status: response.status, ...body };
  return body.report as SnapProofReport;
}

const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] || '');
    reader.readAsDataURL(file);
  });
}

export default function SnapProofWorkspace({ view, recordId, tenantKey, hrefFor = path => path, canWrite = false, canManage = false }: SnapProofWorkspaceProps) {
  const router = useRouter();
  const tab: Tab = view === 'overview' ? 'dashboard' : view;
  const reportRouteRequested = tab === 'reports' && Boolean(recordId);
  const selectedReportId = reportRouteRequested && recordId && UUID_PATTERN.test(recordId) ? recordId : null;
  const initialCaseId = tab === 'reports' ? null : recordId ?? null;
  const [dashboard, setDashboard] = useState<Record<string, any>>({});
  const [cases, setCases] = useState<SnapProofCase[]>([]);
  const [evidence, setEvidence] = useState<SnapProofEvidence[]>([]);
  const [reports, setReports] = useState<SnapProofReport[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(initialCaseId);
  const selectedCaseIdRef = useRef<string | null>(initialCaseId);
  const detailReadVersion = useRef(0);
  const [detail, setDetail] = useState<any>(null);
  const [custody, setCustody] = useState<Array<Record<string, any>>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chooseCase = useCallback((caseId: string | null) => {
    if (selectedCaseIdRef.current !== caseId) {
      detailReadVersion.current++;
      setDetail(null);
      setCustody([]);
    }
    selectedCaseIdRef.current = caseId;
    setSelectedCaseId(caseId);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (reportRouteRequested && !selectedReportId) {
        throw new Error('This report link is invalid. Open Reports and choose a saved report.');
      }
      const requestedReport = selectedReportId
        ? await getReportById(selectedReportId, tenantKey)
        : null;
      const needsCases = ['dashboard', 'cases', 'evidence', 'review', 'findings', 'reports', 'custody', 'retention'].includes(tab);
      const tasks: Array<Promise<void>> = [];
      if (tab === 'dashboard') tasks.push(moduleShellApi.snapproofos.dashboard().then(setDashboard));
      if (needsCases) tasks.push(moduleShellApi.snapproofos.listCases('limit=100').then(caseRows => {
        setCases(caseRows.items);
        if (requestedReport?.caseId) {
          chooseCase(requestedReport.caseId);
          return;
        }
        const current = selectedCaseIdRef.current;
        // The recent list is capped; absence is not authorization to substitute another case.
        chooseCase(current ?? caseRows.items[0]?.id ?? null);
      }));
      if (['dashboard', 'evidence', 'review'].includes(tab)) tasks.push(moduleShellApi.snapproofos.listEvidence('limit=100').then(rows => setEvidence(rows.items)));
      if (['dashboard', 'review', 'reports'].includes(tab)) tasks.push(moduleShellApi.snapproofos.listReports('limit=100').then(rows => {
        setReports(requestedReport && !rows.items.some(item => item.id === requestedReport.id)
          ? [requestedReport, ...rows.items]
          : rows.items);
      }));
      await Promise.all(tasks);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [chooseCase, reportRouteRequested, selectedReportId, tab, tenantKey]);

  const loadDetail = useCallback(async (caseId: string | null) => {
    const version = ++detailReadVersion.current;
    // Never keep another case's proof visible while this selection is loading.
    setDetail(null);
    setCustody([]);
    if (!caseId || !['cases', 'evidence', 'review', 'findings', 'reports', 'custody', 'retention'].includes(tab)) {
      return;
    }
    const current = () => detailReadVersion.current === version && selectedCaseIdRef.current === caseId;
    try {
      const [caseDetail, chain] = await Promise.all([
        moduleShellApi.snapproofos.getCase(caseId),
        tab === 'custody' ? moduleShellApi.snapproofos.custody(caseId) : Promise.resolve({ events: [] }),
      ]);
      if (!current()) return;
      if (caseDetail?.case?.id !== caseId || !Number.isSafeInteger(caseDetail.case.version) || typeof caseDetail.case.title !== 'string') {
        throw new Error('The requested case could not be verified.');
      }
      setDetail(caseDetail);
      setCustody(chain.events);
    } catch (err) {
      if (current()) setError(errorText(err));
    }
  }, [tab]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void loadDetail(selectedCaseId);
    return () => { detailReadVersion.current++; };
  }, [selectedCaseId, loadDetail]);
  useEffect(() => { if (recordId && tab !== 'reports') chooseCase(recordId); }, [chooseCase, recordId, tab]);

  const navigate = (next: Tab) => {
    const path = next === 'dashboard' ? '/' : `/${next}`;
    router.push(hrefFor(path));
  };

  const selectCase = (caseId: string) => {
    chooseCase(caseId);
    router.push(hrefFor(`/jobs/${caseId}`));
  };

  const selectEvidenceCase = (caseId: string) => {
    chooseCase(caseId);
    router.push(hrefFor(`/cases/${caseId}`));
  };

  async function mutate(task: () => Promise<unknown>) {
    setSaving(true);
    setError(null);
    try {
      await task();
      await load();
      await loadDetail(selectedCaseIdRef.current);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  const exactDetail = detail?.case?.id === selectedCaseId ? detail : null;
  const selectedCase = exactDetail?.case as SnapProofCase | undefined;
  const visibleCases = selectedCase ? [selectedCase, ...cases.filter(row => row.id !== selectedCase.id)] : cases;
  const caseReady = Boolean(selectedCase);
  const fieldTab: SnapProofFieldTab | null = fieldTabs.has(tab)
    ? (tab === 'projects' ? 'jobs' : tab as SnapProofFieldTab)
    : null;

  return (
    <section
      id="snapproofos-workspace"
      className={quality.workspace}
      data-testid={`snapproofos-${view}-route`}
      data-workspace-view={view}
      data-evidence="persisted-field-proof-and-private-evidence"
      data-private-evidence-contract="persisted-private-evidence-only"
      data-can-write={canWrite ? 'true' : 'false'}
      data-can-manage={canManage ? 'true' : 'false'}
      data-phase="50"
      tabIndex={-1}
      style={{
        minHeight: 0,
        minWidth: 0,
        background: 'transparent',
        color: semantic.text,
        colorScheme: 'dark',
        padding: 0,
      }}
    >
      {error && <div role="alert" style={{ ...cardStyle, background: '#1f0a12', borderColor: '#be123c', color: '#fda4af', marginBottom: space.lg }}>{error}</div>}
      {!canWrite && !fieldTab && (
        <div data-testid="snapproofos-read-only" role="status" style={{ ...cardStyle, background: '#111827', borderColor: '#475569', color: '#cbd5e1', marginBottom: space.lg }}>
          <strong>Read-only access</strong>
          <div style={{ color: '#94a3b8', marginTop: 4 }}>You can review jobs, evidence, reports, exports, and activity. Ask an organization administrator to change your SnapProofOS access before adding or changing proof.</div>
        </div>
      )}
      {loading ? <div style={{ ...cardStyle, background: '#0f172a', color: '#94a3b8' }}>Loading your evidence workspace…</div> : (
        <>
          {tab === 'dashboard' && <Dashboard counts={dashboard.counts || {}} cases={cases} evidence={evidence} reports={reports} onOpen={selectCase} navigate={navigate} hrefFor={hrefFor} canWrite={canWrite} />}
          {fieldTab && <SnapProofFieldWorkspace tab={fieldTab} selectedJobId={selectedCaseId} selectedReportId={selectedReportId} onSelectJob={chooseCase} onOpenJob={selectCase} onOpenCapture={id => router.push(hrefFor(`/capture/${encodeURIComponent(id)}`))} canWrite={canWrite} canManage={canManage} />}
          {!fieldTab && selectedCaseId && !caseReady && ['cases','evidence','review','findings','custody','retention'].includes(tab) && <div role="status" style={{...cardStyle,marginBottom:space.md}}>The selected case is not verified. <button type="button" style={subtleButton} onClick={()=>void loadDetail(selectedCaseId)}>Retry selected case</button></div>}
          {tab === 'cases' && <CasesPanel cases={visibleCases} detail={exactDetail} selectedCaseId={selectedCaseId} saving={saving} onSelect={selectEvidenceCase} mutate={mutate} canWrite={canWrite} />}
          {tab === 'evidence' && <EvidencePanel cases={visibleCases} evidence={evidence} selectedCaseId={selectedCaseId} caseReady={caseReady} saving={saving} onSelectCase={chooseCase} mutate={mutate} canWrite={canWrite} />}
          {tab === 'review' && <ReviewPanel caseDetail={exactDetail} evidence={evidence} reports={reports} saving={saving} mutate={mutate} canManage={canManage} />}
          {tab === 'findings' && <FindingsPanel cases={visibleCases} detail={exactDetail} selectedCaseId={selectedCaseId} caseReady={caseReady} saving={saving} onSelectCase={chooseCase} mutate={mutate} canWrite={canWrite} />}
          {tab === 'reports' && <ReportsPanel cases={visibleCases} reports={reports} selectedCaseId={selectedCaseId} caseReady={caseReady} selectedReportId={selectedReportId} saving={saving} onSelectCase={chooseCase} mutate={mutate} canWrite={canWrite} />}
          {tab === 'custody' && <CustodyPanel cases={visibleCases} selectedCaseId={selectedCaseId} events={caseReady ? custody : []} onSelectCase={chooseCase} />}
          {tab === 'retention' && <RetentionPanel cases={visibleCases} selectedCase={selectedCase} onSelectCase={chooseCase} saving={saving} mutate={mutate} canManage={canManage} />}
          {tab === 'settings' && <SettingsPanel />}
        </>
      )}
    </section>
  );
}

function Panel({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) {
  return <section id={id} tabIndex={-1}><h2 style={{ marginBottom: 4 }}>{title}</h2><p style={{ color: '#94a3b8', marginTop: 0 }}>{description}</p>{children}</section>;
}

function Dashboard({ counts, cases, evidence, reports, onOpen, navigate, hrefFor, canWrite }: { counts: Record<string, number>; cases: SnapProofCase[]; evidence: SnapProofEvidence[]; reports: SnapProofReport[]; onOpen: (id: string) => void; navigate: (tab: Tab) => void; hrefFor: (path: string) => string; canWrite: boolean }) {
  const brief = buildSnapProofWorkflowFocus(counts, cases, evidence, reports);
  return <Panel id="snapproofos-dashboard" title="Field operations command dashboard" description="See customers, active and overdue jobs, captured proof, approval state, financial totals, and recent activity.">
    <div className="snapproof-field-hero">
      <div className="snapproof-field-hero-copy">
        <span className="snapproof-hero-kicker">SnapProofOS / field operations</span>
        <h2>From worksite to verified report.</h2>
        <p>Plan the job, capture the original evidence, record findings, and prepare a private customer-ready report.</p>
        <div className="snapproof-hero-actions">
          <Link href={hrefFor(canWrite?'/capture':'/jobs')} className="snapproof-hero-action">{canWrite?<Camera size={16}/>:<BriefcaseBusiness size={16}/>} {canWrite?'Start job capture':'Browse current jobs'}</Link>
          <Link href={hrefFor('/reports')} className="snapproof-hero-action snapproof-hero-secondary"><FileText size={15}/> Open report desk</Link>
        </div>
      </div>
      <img className="snapproof-hero-image" src="/app-brand/snapproofos-hero.webp" alt="Field camera recording an industrial structural connection" width={736} height={414}/>
    </div>
    <div className="snapproof-field-kpis" aria-label="Current proof workload">
      {[
        ['Active jobs',counts.activeJobs],['Overdue jobs',counts.overdueJobs],
        ['Evidence awaiting review',counts.evidenceInReview],['Approved reports',counts.approvedReports],
      ].map(([label,value])=><div key={String(label)} className="snapproof-field-kpi"><strong>{typeof value==='number'?value:'—'}</strong><span>{label}</span></div>)}
    </div>
    <div style={{ marginBottom: space.lg }}>
      <CoreSuiteWorkdayBrief moduleId="snapproofos" eyebrow="Next best proof actions" brief={brief} hrefFor={hrefFor} />
    </div>
    <CoreSuiteSection title="Proof and job totals" description="Expand the detailed counts when reviewing your workspace.">
<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: space.md }}>
      {[
        ['Cases', counts.cases ?? 0],
        ['Customers', counts.customers ?? 0],
        ['Active jobs', counts.activeJobs ?? 0],
        ['Overdue jobs', counts.overdueJobs ?? 0],
        ['Evidence', counts.evidence ?? 0],
        ['Awaiting review', counts.evidenceInReview ?? 0],
        ['Open findings', counts.openFindings ?? 0],
        ['Approved reports', counts.approvedReports ?? 0],
        [
          'Documented value',
          money(Number(counts.partsRevenueCents ?? 0) + Number(counts.laborRevenueCents ?? 0)),
        ],
        ['Activity (7 days)', counts.recentActivity ?? 0],
      ].map(([label, value]) => <div key={String(label)} style={{ ...cardStyle, background: '#0f172a', borderColor: '#1e3a4f' }}><div style={{ color: '#94a3b8', fontSize: 12 }}>{label}</div><div style={{ fontSize: 28, fontWeight: 800, marginTop: 5 }}>{String(value)}</div></div>)}
    </div>
</CoreSuiteSection>
    <div style={{ ...cardStyle, background: '#0f172a', marginTop: space.lg }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}><h3 style={{ margin: 0 }}>Recently updated jobs</h3><button style={buttonStyle} onClick={() => navigate('jobs')}><Plus size={15} /> {canWrite ? 'New job' : 'View jobs'}</button></div>
      {cases.length ? cases.slice(0, 6).map(item => <button key={item.id} onClick={() => onOpen(item.id)} style={{ width: '100%', textAlign: 'left', padding: '12px 0', border: 0, borderTop: '1px solid #1e293b', background: 'transparent', color: '#e2e8f0', cursor: 'pointer' }}><strong>{item.reference} · {item.title}</strong><span style={{ float: 'right', color: '#5eead4' }}>{item.status.replaceAll('_', ' ')}</span></button>) : <Empty text="No evidence cases yet. Create your first case to begin collecting proof." />}
    </div>
  </Panel>;
}

function CasesPanel({ cases, detail, selectedCaseId, saving, onSelect, mutate, canWrite }: { cases: SnapProofCase[]; detail: any; selectedCaseId: string | null; saving: boolean; onSelect: (id: string) => void; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [reference, setReference] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite) return;
    void mutate(async () => {
      const created = await moduleShellApi.snapproofos.createCase({ reference, title, description: description || null, caseType: 'proof_of_work', sourceContext: { captureChannel: 'operatoros_web' } });
      setReference(''); setTitle(''); setDescription(''); onSelect(created.id);
    });
  };
  const selected = detail?.case as SnapProofCase | undefined;
  return <Panel id="snapproofos-cases" title="Evidence cases" description="Group related evidence, notes, findings, review decisions, and reports under a single case reference.">
    {canWrite && <Form onSubmit={submit}><Field label="Case reference" value={reference} onChange={setReference} required /><Field label="Title" value={title} onChange={setTitle} required /><Field label="Description" value={description} onChange={setDescription} /><Submit saving={saving} label="Create evidence case" /></Form>}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,280px),1fr))', gap: space.lg }}>
      <div style={{ display: 'grid', gap: 8, alignContent: 'start' }}>{cases.length ? cases.map(item => <button key={item.id} onClick={() => onSelect(item.id)} style={{ ...subtleButton, textAlign: 'left', borderColor: selectedCaseId === item.id ? '#14b8a6' : '#334155' }}><strong>{item.reference}</strong><div style={{ color: '#94a3b8', marginTop: 4 }}>{item.title}</div><small style={{ color: '#5eead4' }}>{item.status.replaceAll('_', ' ')}</small></button>) : <Empty text="No cases yet." />}</div>
      {selected ? <div style={{ ...cardStyle, background: '#0f172a' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}><div><small style={{ color: '#5eead4' }}>{selected.reference}</small><h3 style={{ margin: '4px 0' }}>{selected.title}</h3></div><Status value={selected.status} /></div>
        <p style={{ color: '#94a3b8' }}>{selected.description || 'No description recorded.'}</p>
        <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12 }}><Fact label="Evidence" value={String(detail.evidence?.length || 0)} /><Fact label="Findings" value={String(detail.findings?.length || 0)} /><Fact label="Comments" value={String(detail.comments?.length || 0)} /><Fact label="Version" value={String(selected.version)} /></dl>
        {canWrite && ['draft', 'collecting', 'rejected'].includes(selected.status) && <button disabled={saving} style={{ ...buttonStyle, marginTop: 14 }} onClick={() => void mutate(() => moduleShellApi.snapproofos.submitCase(selected.id))}><ClipboardCheck size={15} /> Submit case for review</button>}
      </div> : <Empty text="Select a case to review its evidence and activity." />}
    </div>
  </Panel>;
}

function EvidencePanel({ cases, evidence, selectedCaseId, caseReady, saving, onSelectCase, mutate, canWrite }: { cases: SnapProofCase[]; evidence: SnapProofEvidence[]; selectedCaseId: string | null; caseReady: boolean; saving: boolean; onSelectCase: (id: string) => void; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [sourceType, setSourceType] = useState('field_capture');
  const [evidenceType, setEvidenceType] = useState('note');
  const [file, setFile] = useState<File | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite || !selectedCaseId || !caseReady) return;
    void mutate(async () => {
      const contentBase64 = file ? await fileBase64(file) : null;
      await moduleShellApi.snapproofos.createEvidence(selectedCaseId, {
        title, description: description || null, sourceType, evidenceType,
        capturedAt: new Date().toISOString(),
        sourceReference: 'OperatorOS web capture',
        captureContext: { captureChannel: 'operatoros_web' },
        originalName: file?.name ?? null,
        declaredMimeType: file?.type ?? null,
        contentBase64,
      });
      setTitle(''); setDescription(''); setFile(null);
    });
  };
  const download = (item: SnapProofEvidence) => void mutate(async () => {
    downloadBlob(await moduleShellApi.snapproofos.downloadEvidence(item.id), `snapproof-${item.id}`);
  });
  return <Panel id="snapproofos-evidence" title="Secure evidence capture" description="Uploads stay private, pass required file and safety checks, and remain available only to approved users.">
    {canWrite && <Form onSubmit={submit}>
      <Select label="Case" value={selectedCaseId || ''} onChange={onSelectCase} required options={cases.map(item => [item.id, `${item.reference} · ${item.title}`])} />
      <Select label="Evidence type" value={evidenceType} onChange={value => { setEvidenceType(value); if (value === 'note') setFile(null); }} required options={[['note', 'Evidence note'], ['photo', 'Photo'], ['document', 'Document'], ['screenshot', 'Screenshot'], ['log', 'Log file']]} />
      <Field label="Title" value={title} onChange={setTitle} required />
      <Field label="Where it came from" value={sourceType} onChange={setSourceType} required />
      <Field label="Description / note" value={description} onChange={setDescription} multiline={evidenceType === 'note'} required={evidenceType === 'note'} />
      {evidenceType !== 'note' && <label style={labelStyle}>Private file<input aria-label="Private file" type="file" required onChange={event => setFile(event.target.files?.[0] || null)} accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.json,.txt,.csv" style={{ ...inputStyle, marginTop: 5 }} /></label>}
      <Submit saving={saving} disabled={!caseReady} label={evidenceType === 'note' ? 'Add evidence note' : 'Upload evidence'} Icon={Upload} />
    </Form>}
    <CardGrid>{evidence.length ? evidence.map(item => <article key={item.id} style={{ ...cardStyle, background: '#0f172a', borderLeft: `3px solid ${item.status === 'verified' ? '#14b8a6' : '#0ea5e9'}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><h3 style={{ marginTop: 0 }}>{item.title}</h3><Status value={item.status} /></div>
      <p style={{ color: '#94a3b8' }}>{item.caseReference || item.caseTitle} · {item.evidenceType} · {new Date(item.capturedAt).toLocaleString()}</p>
      {item.attachmentSha256 && <details style={{ color: '#67e8f9', fontSize: 11, wordBreak: 'break-all' }}><summary>Technical file-verification details</summary><code>SHA-256 {item.attachmentSha256}</code></details>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
        {canWrite && ['captured', 'rejected'].includes(item.status) && <button style={buttonStyle} onClick={() => void mutate(() => moduleShellApi.snapproofos.submitEvidence(item.id))}>Submit for review</button>}
        {item.attachmentId && <><button style={subtleButton} onClick={() => download(item)}><Download size={14} /> Download</button>{canWrite && <button style={subtleButton} onClick={() => void mutate(() => moduleShellApi.snapproofos.verifyIntegrity(item.id))}><ShieldCheck size={14} /> Check file is unchanged</button>}</>}
      </div>
    </article>) : <Empty text="No evidence has been captured." />}</CardGrid>
  </Panel>;
}

function ReviewPanel({ caseDetail, evidence, reports, saving, mutate, canManage }: { caseDetail: any; evidence: SnapProofEvidence[]; reports: SnapProofReport[]; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canManage: boolean }) {
  const pendingEvidence = evidence.filter(item => item.status === 'in_review');
  const pendingReports = reports.filter(item => item.status === 'in_review');
  const currentCase = caseDetail?.case as SnapProofCase | undefined;
  return <Panel id="snapproofos-review" title="Reviewer queue" description="Only organization administrators can approve or reject submitted work; opening this page does not change a member’s access.">
    {!canManage && <ManagerNotice text="You can inspect submitted proof here, but only an organization administrator can approve or reject it." />}
    <h3>Evidence awaiting decision</h3>
    <CardGrid>{pendingEvidence.length ? pendingEvidence.map(item => <article key={item.id} style={{ ...cardStyle, background: '#0f172a' }}><h4>{item.title}</h4><p style={{ color: '#94a3b8' }}>{item.caseReference} · {item.evidenceType}</p>{canManage && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><button disabled={saving} style={buttonStyle} onClick={() => void mutate(() => moduleShellApi.snapproofos.decideEvidence(item.id, { expectedVersion: item.version, decision: 'approve' }))}><CheckCircle2 size={14} /> Verify</button><button disabled={saving} style={dangerButton} onClick={() => void mutate(() => moduleShellApi.snapproofos.decideEvidence(item.id, { expectedVersion: item.version, decision: 'reject', reason: 'Reviewer rejected evidence' }))}>Reject</button></div>}</article>) : <Empty text="No evidence is awaiting review." />}</CardGrid>
    <h3 style={{ marginTop: space.xl }}>Case decision</h3>
    {currentCase?.status === 'in_review' ? <div style={{ ...cardStyle, background: '#0f172a' }}><strong>{currentCase.reference} · {currentCase.title}</strong>{canManage && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}><button style={buttonStyle} onClick={() => void mutate(() => moduleShellApi.snapproofos.decideCase(currentCase.id, { expectedVersion: currentCase.version, decision: 'approve' }))}>Approve case</button><button style={dangerButton} onClick={() => void mutate(() => moduleShellApi.snapproofos.decideCase(currentCase.id, { expectedVersion: currentCase.version, decision: 'reject', reason: 'Reviewer requested changes' }))}>Reject case</button></div>}</div> : <Empty text="Select a submitted case from Cases to review it. Approval remains blocked until all evidence is verified." />}
    <h3 style={{ marginTop: space.xl }}>Reports awaiting decision</h3>
    <CardGrid>{pendingReports.length ? pendingReports.map(item => <article key={item.id} style={{ ...cardStyle, background: '#0f172a' }}><h4>{item.title}</h4><strong style={{ color: '#67e8f9' }}>Ready for approval</strong><details style={{ color: '#67e8f9', fontSize: 11, wordBreak: 'break-all', marginTop: 8 }}><summary>Technical details</summary><code>Content check {item.contentHash}</code></details>{canManage && <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button style={buttonStyle} onClick={() => void mutate(() => moduleShellApi.snapproofos.decideReport(item.id, { expectedVersion: item.version, decision: 'approve' }))}>Approve report</button><button style={dangerButton} onClick={() => void mutate(() => moduleShellApi.snapproofos.decideReport(item.id, { expectedVersion: item.version, decision: 'reject', reason: 'Reviewer requested changes' }))}>Reject</button></div>}</article>) : <Empty text="No reports are awaiting review." />}</CardGrid>
  </Panel>;
}

function FindingsPanel({ cases, detail, selectedCaseId, caseReady, saving, onSelectCase, mutate, canWrite }: { cases: SnapProofCase[]; detail: any; selectedCaseId: string | null; caseReady: boolean; saving: boolean; onSelectCase: (id: string) => void; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState('medium');
  const [comment, setComment] = useState('');
  const createFinding = (event: FormEvent) => { event.preventDefault(); if (!canWrite || !selectedCaseId || !caseReady) return; void mutate(async () => { await moduleShellApi.snapproofos.createFinding(selectedCaseId, { title, description, severity }); setTitle(''); setDescription(''); }); };
  const addComment = (event: FormEvent) => { event.preventDefault(); if (!canWrite || !selectedCaseId || !caseReady) return; void mutate(async () => { await moduleShellApi.snapproofos.createComment(selectedCaseId, { body: comment, commentType: 'internal' }); setComment(''); }); };
  return <Panel id="snapproofos-findings" title="Findings and internal review notes" description="Record what the team found and keep internal notes in the case history so the next reviewer sees the full story.">
    <Select label="Active case" value={selectedCaseId || ''} onChange={onSelectCase} required options={cases.map(item => [item.id, `${item.reference} · ${item.title}`])} />
    <div style={{ height: 12 }} />
    {canWrite && <><Form onSubmit={createFinding}><Field label="Finding title" value={title} onChange={setTitle} required /><Field label="Description" value={description} onChange={setDescription} required multiline /><Select label="Severity" value={severity} onChange={setSeverity} required options={['info', 'low', 'medium', 'high', 'critical'].map(value => [value, value])} /><Submit saving={saving} disabled={!caseReady} label="Record finding" /></Form>
    <Form onSubmit={addComment}><Field label="Internal note" value={comment} onChange={setComment} required multiline /><Submit saving={saving} disabled={!caseReady} label="Add internal note" /></Form></>}
    <h3>Findings</h3><CardGrid>{detail?.findings?.length ? detail.findings.map((item: any) => <article key={item.id} style={{ ...cardStyle, background: '#0f172a' }}><strong>{item.title}</strong><Status value={item.severity} /><p style={{ color: '#94a3b8' }}>{item.description}</p></article>) : <Empty text="No findings recorded for this case." />}</CardGrid>
    <h3>Internal notes</h3><div style={{ display: 'grid', gap: 8 }}>{detail?.comments?.length ? detail.comments.map((item: any) => <div key={item.id} style={{ ...cardStyle, background: '#0f172a' }}><small style={{ color: '#5eead4' }}>{item.commentType} · {new Date(item.createdAt).toLocaleString()}</small><p style={{ marginBottom: 0 }}>{item.body}</p></div>) : <Empty text="No internal notes recorded." />}</div>
  </Panel>;
}

function ReportsPanel({ cases, reports, selectedCaseId, caseReady, selectedReportId, saving, onSelectCase, mutate, canWrite }: { cases: SnapProofCase[]; reports: SnapProofReport[]; selectedCaseId: string | null; caseReady: boolean; selectedReportId: string | null; saving: boolean; onSelectCase: (id: string) => void; mutate: (task: () => Promise<unknown>) => Promise<void>; canWrite: boolean }) {
  const [title, setTitle] = useState('');
  const [pending,setPending]=useState<{id:string;caseId:string;expectedVersion:number;expectedContentHash:string;requestId:string}>();const submitLock=useRef(false);
  function submit(item:SnapProofReport){if(!canWrite||saving||submitLock.current||pending&&pending.id!==item.id)return;
    const command=pending??{id:item.id,caseId:item.caseId,expectedVersion:item.version,expectedContentHash:item.contentHash,requestId:crypto.randomUUID()};
    if(command.id!==item.id||command.caseId!==item.caseId||command.expectedVersion!==item.version||command.expectedContentHash!==item.contentHash)return;
    setPending(command);submitLock.current=true;void mutate(async()=>{try{const receipt=await moduleShellApi.snapproofos.submitReport(command.id,{expectedVersion:command.expectedVersion,expectedContentHash:command.expectedContentHash,requestId:command.requestId});if(receipt.id!==command.id||receipt.caseId!==command.caseId||receipt.status!=='in_review'||receipt.version!==command.expectedVersion+1||receipt.contentHash!==command.expectedContentHash||receipt.requestId!==command.requestId||!receipt.submissionReceiptId)throw Error('Exact report submission unconfirmed. Recover the original request.');setPending(undefined);}finally{submitLock.current=false;}});
  }
  const create = (event: FormEvent) => { event.preventDefault(); if (!canWrite || !selectedCaseId || !caseReady) return; void mutate(async () => { await moduleShellApi.snapproofos.createReport(selectedCaseId, title); setTitle(''); }); };
  const download = (item: SnapProofReport, format: 'json' | 'csv') => void mutate(async () => downloadBlob(await moduleShellApi.snapproofos.downloadReport(item.id, format), `snapproof-${item.id}.${format}`));
  return <Panel id="snapproofos-case-report-history" title="Approved reports and exports" description="Reports preserve the photos, notes, findings, and costs selected for a case. Only approved reports can create tamper-evident files with a clear creation history.">
    {canWrite && <Form onSubmit={create}><Select label="Case" value={selectedCaseId || ''} onChange={onSelectCase} required options={cases.map(item => [item.id, `${item.reference} · ${item.title}`])} /><Field label="Report title" value={title} onChange={setTitle} required /><Submit saving={saving} disabled={!caseReady} label="Create report snapshot" /></Form>}
    <CardGrid>{reports.length ? reports.map(item => {
      const highlighted = item.id === selectedReportId;
      return <article
        key={item.id}
        id={`snapproof-case-report-${item.id}`}
        data-highlighted={highlighted ? 'true' : undefined}
        aria-current={highlighted ? 'true' : undefined}
        style={{ ...cardStyle, background: highlighted ? '#102a3b' : '#0f172a', borderColor: highlighted ? '#2dd4bf' : cardStyle.borderColor, boxShadow: highlighted ? '0 0 0 3px rgba(45,212,191,.12)' : undefined }}
      ><div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><h3 style={{ marginTop: 0 }}>{item.title}</h3><Status value={item.status} /></div><p style={{ color: '#94a3b8' }}>{item.caseReference || item.caseTitle}</p><strong style={{ color: '#67e8f9' }}>{item.status === 'approved' ? 'File verified' : item.status === 'in_review' ? 'Ready for approval' : 'Report saved'}</strong><details style={{ color: '#67e8f9', fontSize: 11, wordBreak: 'break-all', marginTop: 8 }}><summary>Technical details</summary><code>Content check {item.contentHash}</code></details><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>{canWrite && ['draft', 'rejected'].includes(item.status) && <button style={buttonStyle} disabled={saving||!!pending&&pending.id!==item.id} onClick={()=>submit(item)}>{pending?.id===item.id?'Recover original report submission':'Submit report'}</button>}{item.status === 'approved' && <><button style={subtleButton} onClick={() => download(item, 'json')}><Download size={14} /> JSON</button><button style={subtleButton} onClick={() => download(item, 'csv')}><Download size={14} /> CSV</button></>}</div></article>;
    }) : <Empty text="No report snapshots exist." />}</CardGrid>
  </Panel>;
}

function CustodyPanel({ cases, selectedCaseId, events, onSelectCase }: { cases: SnapProofCase[]; selectedCaseId: string | null; events: Array<Record<string, any>>; onSelectCase: (id: string) => void }) {
  const valid = useMemo(() => events.length > 0 && events.every((event, index) => index === 0 ? event.previousHash === null : event.previousHash === events[index - 1]?.eventHash), [events]);
  return <Panel id="snapproofos-custody" title="Chain of custody" description="Follow who added, reviewed, or changed each item and verify that the displayed evidence trail remains intact.">
    <Select label="Case" value={selectedCaseId || ''} onChange={onSelectCase} required options={cases.map(item => [item.id, `${item.reference} · ${item.title}`])} />
    <div style={{ ...cardStyle, background: valid ? '#06201b' : events.length ? '#290b13' : semantic.bgPanel, borderColor: valid ? '#0f766e' : events.length ? '#be123c' : semantic.border, margin: `${space.md}px 0` }}><ShieldCheck size={18} /> <strong>{events.length === 0 ? 'No custody events to verify' : valid ? 'Displayed custody links are continuous' : 'Displayed custody chain is discontinuous'}</strong></div>
    <div style={{ display: 'grid', gap: 8 }}>{events.length ? events.map(event => <article key={event.id} style={{ ...cardStyle, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}><strong style={{ color: semantic.accentSuccess }}>Recorded action {event.sequenceNumber}</strong><div><strong>{String(event.eventType).replaceAll('_', ' ')}</strong><div style={{ color: semantic.textMuted, fontSize: fontSize.xs }}>{new Date(event.createdAt).toLocaleString()}</div><details style={{ display: 'block', color: semantic.accentInfo, fontSize: 10, wordBreak: 'break-all', marginTop: 6 }}><summary>Technical details</summary><code>{event.eventHash}</code></details></div></article>) : <Empty text="No custody events exist for this case." />}</div>
  </Panel>;
}

function RetentionPanel({ cases, selectedCase, onSelectCase, saving, mutate, canManage }: { cases: SnapProofCase[]; selectedCase?: SnapProofCase; onSelectCase: (id: string) => void; saving: boolean; mutate: (task: () => Promise<unknown>) => Promise<void>; canManage: boolean }) {
  const [retentionDate, setRetentionDate] = useState('');
  useEffect(() => setRetentionDate(selectedCase?.retentionUntil ? selectedCase.retentionUntil.slice(0, 10) : ''), [selectedCase?.retentionUntil]);
  return <Panel id="snapproofos-retention" title="Retention, legal hold, and archive" description="Organization administrators control retention. Legal hold blocks archive and future purge eligibility.">
    {!canManage && <ManagerNotice text="You can review each case’s retention and legal-hold status. An organization administrator must make changes or archive a case." />}
    <Select label="Case" value={selectedCase?.id || ''} onChange={onSelectCase} required options={cases.map(item => [item.id, `${item.reference} · ${item.title}`])} />
    {selectedCase ? <div style={{ ...cardStyle, background: '#0f172a', marginTop: space.md }}>
      {canManage ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 12, alignItems: 'end' }}>
          <label style={labelStyle}>Retain until<input type="date" value={retentionDate} onChange={event => setRetentionDate(event.target.value)} style={{ ...inputStyle, marginTop: 5 }} /></label>
          <button disabled={saving || !retentionDate} style={buttonStyle} onClick={() => void mutate(() => moduleShellApi.snapproofos.setRetention(selectedCase.id, { expectedVersion: selectedCase.version, retentionUntil: new Date(`${retentionDate}T23:59:59Z`).toISOString() }))}>Save retention</button>
          <button disabled={saving} style={selectedCase.legalHold ? dangerButton : subtleButton} onClick={() => void mutate(() => moduleShellApi.snapproofos.setRetention(selectedCase.id, { expectedVersion: selectedCase.version, legalHold: !selectedCase.legalHold }))}>{selectedCase.legalHold ? 'Release legal hold' : 'Place legal hold'}</button>
          <button disabled={saving || selectedCase.legalHold || !['approved', 'rejected'].includes(selectedCase.status)} style={subtleButton} onClick={() => void mutate(() => moduleShellApi.snapproofos.archiveCase(selectedCase.id))}><Archive size={14} /> Archive case</button>
        </div> : <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 12, margin: 0 }}><Fact label="Retain until" value={selectedCase.retentionUntil ? new Date(selectedCase.retentionUntil).toLocaleDateString() : 'Not set'} /><Fact label="Legal hold" value={selectedCase.legalHold ? 'Active' : 'Not active'} /><Fact label="Case status" value={selectedCase.status.replaceAll('_', ' ')} /></dl>}
    </div> : <Empty text="Select a case to manage retention." />}
  </Panel>;
}

function SettingsPanel() {
  return <Panel id="snapproofos-settings" title="Privacy, review, and access" description="Review the safeguards that apply to private proof, approvals, sharing, and account access.">
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(250px,1fr))', gap: space.md }}>
      <Info title="Private evidence storage" text="Raw files have no public links. Every download requires an active, authorized account." />
      <Info title="Who can approve" text="Members may collect and submit. Organization administrators approve, reject, set legal holds, and archive." />
      <Info title="Accounts and billing" text="Profile, membership, billing, logout, and module access remain in the shared OperatorOS header." />
      <Info title="Customer sharing" text="SnapProofOS creates controlled, expiring report links. Send a link through your organization’s approved external channel and revoke it here when access should end." />
    </div>
  </Panel>;
}

const labelStyle: React.CSSProperties = { color: '#94a3b8', fontSize: 12 };
function Form({ onSubmit, children }: { onSubmit: (event: FormEvent) => void; children: React.ReactNode }) {
  return <form onSubmit={onSubmit} style={{ ...cardStyle, background: '#0f172a', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: space.md, alignItems: 'end', marginBottom: space.lg }}>{children}</form>;
}
function CardGrid({ children }: { children: React.ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(270px,1fr))', gap: space.md }}>{children}</div>;
}
function Field({ label, value, onChange, required, multiline }: { label: string; value: string; onChange: (value: string) => void; required?: boolean; multiline?: boolean }) {
  return <label style={labelStyle}>{label}{multiline ? <textarea aria-label={label} required={required} value={value} onChange={event => onChange(event.target.value)} rows={3} style={{ ...inputStyle, marginTop: 5, resize: 'vertical' }} /> : <input aria-label={label} required={required} value={value} onChange={event => onChange(event.target.value)} style={{ ...inputStyle, marginTop: 5 }} />}</label>;
}
function Select({ label, value, onChange, options, required }: { label: string; value: string; onChange: (value: string) => void; options: string[][]; required?: boolean }) {
  return <label style={labelStyle}>{label}<select aria-label={label} required={required} value={value} onChange={event => onChange(event.target.value)} style={{ ...inputStyle, marginTop: 5 }}><option value="">Select…</option>{options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>;
}
function Submit({ saving, label, Icon = Plus, disabled = false }: { saving: boolean; label: string; Icon?: typeof Plus; disabled?: boolean }) {
  return <button type="submit" disabled={saving || disabled} style={{ ...buttonStyle, opacity: saving || disabled ? .55 : 1, display: 'inline-flex', justifyContent: 'center', alignItems: 'center', gap: 7 }}><Icon size={15} /> {saving ? 'Saving…' : label}</button>;
}
function Empty({ text }: { text: string }) {
  return <div style={{ ...cardStyle, background: '#0f172a', color: '#94a3b8', fontSize: fontSize.sm }}>{text}</div>;
}
function Status({ value }: { value: string }) {
  return <span style={{ color: '#5eead4', fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: .5 }}>{value.replaceAll('_', ' ')}</span>;
}
function Fact({ label, value }: { label: string; value: string }) {
  return <div><dt style={{ color: '#94a3b8', fontSize: 11 }}>{label}</dt><dd style={{ margin: '3px 0 0', fontWeight: 800 }}>{value}</dd></div>;
}
function Info({ title, text }: { title: string; text: string }) {
  return <article style={{ ...cardStyle, background: '#0f172a' }}><FileClock size={20} color="#2dd4bf" /><h3>{title}</h3><p style={{ color: '#94a3b8', marginBottom: 0 }}>{text}</p></article>;
}
function ManagerNotice({ text }: { text: string }) {
  return <div role="status" style={{ ...cardStyle, background: '#111827', borderColor: '#475569', color: '#cbd5e1', marginBottom: space.md }}><strong>Administrator review only</strong><div style={{ color: '#94a3b8', marginTop: 4 }}>{text}</div></div>;
}
