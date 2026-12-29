'use client';
import TradeFlowKitMyWork from './TradeFlowKitMyWork';
import TradeFlowKitJobRevenueDesk from './TradeFlowKitJobRevenueDesk';

import React, { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, Bookmark, CheckCircle2, Circle, Clock3, Download, ListChecks, Loader2, Pencil, Plus, RefreshCw, Save, Search, Settings2, Share2, Trash2, Wrench, X } from 'lucide-react';
import {
  moduleShellApi,
  type TradeFlowKitJob,
  type TradeFlowKitOperationsResponse,
  type TradeFlowKitRevenueResponse,
  type TradeFlowKitSavedView,
  type TradeFlowKitSettings,
  type TradeFlowKitTask,
  type TradeFlowKitWorkflow,
} from '@/lib/auth';
import { buildTradeFlowKitWorkday } from '@/lib/core-suite-workday';
import CoreSuiteWorkdayBrief from './CoreSuiteWorkdayBrief';
import CoreSuiteSection from './CoreSuiteSection';
import TradeFlowKitNewJob from './TradeFlowKitNewJob';
import TradeFlowKitDispatchDay from './TradeFlowKitDispatchDay';
import TradeFlowKitDispatchDesk from './TradeFlowKitDispatchDesk';
import TradeFlowKitCloseoutDesk from './TradeFlowKitCloseoutDesk';
import TradeFlowKitFieldStart from './TradeFlowKitFieldStart';
import TradeFlowKitFieldWorksheet from './TradeFlowKitFieldWorksheet';
import type {BlockerReceipt} from './TradeFlowKitFieldBlocker';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';
import { jobAppointmentLocal, jobAppointmentUpdate, exactJobAppointmentReceipt } from './tradeflow-job-appointment';

const empty: TradeFlowKitOperationsResponse = {
  jobs: [], tasks: [], payments: [], settings: null,
  metrics: { leads: 0, jobs: 0, tasks: 0, completed_tasks: 0, invoiced_cents: '0', collected_cents: '0', outstanding_cents: '0' },
  pagination: { limit: 50, offset: 0, returned: 0 },
};
const emptyRevenue: TradeFlowKitRevenueResponse = { customers: [], jobs: [], quotes: [], invoices: [] };
const money = (value: string | number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Number(value) / 100);

function message(error: unknown): string {
  if (error && typeof error === 'object' && 'error' in error && typeof error.error === 'string') return error.error;
  if (error instanceof Error) return error.message;
  return 'TradeFlowKit operation failed.';
}

export type TradeFlowKitOperationsView = 'full' | 'dashboard' | 'jobs' | 'analytics' | 'settings';

interface TradeFlowKitJobAttachment {
  id: string;
  originalName: string;
  sizeBytes: number;
  detectedMimeType: string;
  scanStatus: string;
  createdAt: string;
}

async function attachmentRequest(path: string, tenantKey: string): Promise<Response> {
  const response = await fetch(`/api${path}`, {
    credentials: 'include',
    headers: { 'X-Tenant-Id': tenantKey },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: 'The attachment request failed.' }));
    throw { status: response.status, ...body };
  }
  return response;
}

async function listJobAttachments(jobId: string, tenantKey: string): Promise<TradeFlowKitJobAttachment[]> {
  const response = await attachmentRequest(
    `/modules/tradeflowkit/jobs/${encodeURIComponent(jobId)}/attachments`,
    tenantKey,
  );
  const body = await response.json() as { attachments?: TradeFlowKitJobAttachment[] };
  if (!Array.isArray(body?.attachments)) throw new Error('The job file list could not be verified.');
  return body.attachments;
}

function saveAttachment(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export default function TradeFlowKitOperations({
  tenantKey,
  canWrite,
  canManage,
  view = 'full',
  recordId,
  highlightedAttachmentId,
  initialCustomerId,
  actorKey,
  routePrefix = '',
}: {
  tenantKey: string;
  canWrite: boolean;
  canManage: boolean;
  view?: TradeFlowKitOperationsView;
  recordId?: string;
  highlightedAttachmentId?: string;
  initialCustomerId?: string;
  actorKey?: string;
  routePrefix?: string;
}) {
  const exactDetail = view === 'jobs' && Boolean(recordId);
  const [jobWorkflows,setJobWorkflows]=useState<{scope:string;rows:TradeFlowKitWorkflow[];error?:string}|null>(null);
  const [data, setData] = useState(empty);
  const [dataScope, setDataScope] = useState<string | null>(null);
  const [revenue, setRevenue] = useState(emptyRevenue);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ scope: string; message: string } | null>(null);
  const [revenueError, setRevenueError] = useState<string | null>(null);
  const [savedViewsError, setSavedViewsError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [fieldBlockerReceipt,setFieldBlockerReceipt]=useState<BlockerReceipt|null>(null);
  const [selectedJobId, setSelectedJobId] = useState('');
  const [taskDraft, setTaskDraft] = useState<{ key: string; title: string; priority: string } | null>(null);
  const [settings, setSettings] = useState<TradeFlowKitSettings | null>(null);
  const [savedViews, setSavedViews] = useState<TradeFlowKitSavedView[]>([]);
  const [viewName, setViewName] = useState('');
  const [shareView, setShareView] = useState(false);
  const [viewPending, setViewPending] = useState(false);
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState('scheduled');
  const [attachmentRetry, setAttachmentRetry] = useState(0);
  const [attachmentList, setAttachmentList] = useState<
    { key: string; rows: TradeFlowKitJobAttachment[] } | { key: string; error: string } | null
  >(null);
  const jobFilesTitle = useRef<HTMLElement>(null);
  const jobSearch = useRef<HTMLInputElement>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState<string | null>(null);

  // Reads own their completions; a new intent or unmount retires older work.
  const mounted = useRef(true);
  const readSequence = useRef(0);
  const savedViewSequence = useRef(0);
  const writeSequence = useRef(0);
  const viewWriteSequence = useRef(0);
  const downloadSequence = useRef(0);
  const writeInFlight = useRef(false);
  const viewWriteInFlight = useRef(false);
  const scope = JSON.stringify([tenantKey, view, recordId, canWrite, canManage, search, status]);
  const jobFiltersActive = Boolean(search || status);
  const jobsCurrent = dataScope === scope;
  const readError = loadError?.scope === scope ? loadError.message : null;
  const operationError = readError ?? writeError;
  const savedViewScope = JSON.stringify([tenantKey, view, canWrite, canManage]);
  const currentSavedViewScope = useRef(savedViewScope);
  currentSavedViewScope.current = savedViewScope;
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const currentSelection = useRef(selectedJobId);
  currentSelection.current = selectedJobId;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; readSequence.current += 1; savedViewSequence.current += 1; downloadSequence.current += 1; };
  }, []);

  const load = useCallback(async () => {
    const sequence = ++readSequence.current;
    const current = () => mounted.current && currentScope.current === scope && sequence === readSequence.current;
    if (!current()) return;
    setLoading(true); setLoadError(null); setWriteError(null); setRevenueError(null); setConflict(false);
    setDataScope(null); setData(empty); setRevenue(emptyRevenue); setSettings(null); setSelectedJobIds(new Set()); setJobWorkflows(null);
    try {
      const operationsRead = Promise.all([
        exactDetail ? Promise.resolve(empty) : moduleShellApi.tradeflowkit.operations({ search: search || undefined, status: status || undefined }),
        recordId ? moduleShellApi.tradeflowkit.job(recordId) as Promise<{ job: TradeFlowKitJob; tasks?: TradeFlowKitTask[] }> : Promise.resolve(null),
      ]);
      // Revenue failure must not discard successfully loaded jobs and metrics.
      const revenueRead = view === 'dashboard'
        ? moduleShellApi.tradeflowkit.revenue().then(value => { if (current()) setRevenue(value); })
            .catch(reason => { if (current()) setRevenueError(message(reason)); })
        : Promise.resolve();
      // Workflow metadata is optional; a slow or unavailable template library
      // must not block the exact job, its tasks, files, or editor.
      if(exactDetail)void moduleShellApi.tradeflowkit.workflows().then(rows=>{
        if(current())setJobWorkflows({scope,rows:rows.filter(row=>row.entityType==='job')});
      }).catch(reason=>{if(current())setJobWorkflows({scope,rows:[],error:message(reason)});});
      const [operationsResult] = await Promise.allSettled([operationsRead, revenueRead]);
      if (!current()) return;
      if (operationsResult.status === 'rejected') throw operationsResult.reason;
      const [operations, exactBundle] = operationsResult.value;
      if(exactDetail&&(!exactBundle?.job||exactBundle.job.id!==recordId||!Number.isSafeInteger(exactBundle.job.version)||exactBundle.job.version<1||
        !Array.isArray(exactBundle.tasks)||exactBundle.tasks.some(task=>task.jobId!==recordId)))throw new Error('The requested job could not be verified. Return to Jobs or refresh this record.');
      const next = exactBundle
        ? {
            ...operations,
            jobs: [exactBundle.job, ...operations.jobs.filter(job => job.id !== exactBundle.job.id)],
            tasks: [
              ...(exactBundle.tasks ?? []),
              ...operations.tasks.filter(task => task.jobId !== exactBundle.job.id),
            ],
          }
        : operations;
      setData(next); setDataScope(scope);
      const nestedJobId = recordId || (typeof window === 'undefined' ? '' : window.location.pathname.match(/\/jobs\/([a-z0-9-]+)$/i)?.[1] || '');
      const nestedTaskId = typeof window === 'undefined' ? '' : window.location.pathname.match(/\/tasks\/([a-z0-9-]+)$/i)?.[1] || '';
      const taskJobId = next.tasks.find(task => task.id === nestedTaskId)?.jobId || '';
      setSelectedJobId(selected => {
        const candidate = nestedJobId || taskJobId || selected;
        if (nestedJobId) return next.jobs.some(job => job.id === nestedJobId) ? nestedJobId : '';
        return next.jobs.some(job => job.id === candidate) ? candidate : next.jobs[0]?.id || '';
      });
      if (canManage) {
        try {
          const nextSettings = await moduleShellApi.tradeflowkit.settings();
          if (current()) setSettings(nextSettings);
        } catch { if (current()) setSettings(next.settings); }
      } else setSettings(next.settings);
    } catch (requestError) { if (current()) setLoadError({ scope, message: message(requestError) }); }
    finally { if (current()) setLoading(false); }
  }, [canManage, exactDetail, recordId, scope, search, status, view]);

  useEffect(() => { void load(); return () => { readSequence.current += 1; }; }, [load]);

  const loadSavedViews = useCallback(async () => {
    const sequence = ++savedViewSequence.current;
    setSavedViewsError(null);
    const current = () => mounted.current && currentSavedViewScope.current === savedViewScope && sequence === savedViewSequence.current;
    if (!current()) return;
    try {
      const response = await moduleShellApi.tradeflowkit.savedViews('jobs');
      if (current()) setSavedViews(response.savedViews);
    } catch (requestError) {
      if (current()) setSavedViewsError(message(requestError));
    }
  }, [savedViewScope]);

  useEffect(() => {
    setSavedViews([]);
    if (view !== 'dashboard' && !exactDetail) void loadSavedViews();
    return () => { savedViewSequence.current += 1; };
  }, [loadSavedViews, view, exactDetail]);

  const selectedJob = dataScope === scope ? data.jobs.find(job => job.id === selectedJobId) ?? null : null;
  const attachmentKey = JSON.stringify([scope, selectedJob?.id, attachmentRetry]);
  const currentList = attachmentList?.key === attachmentKey ? attachmentList : null;
  const attachments = useMemo(() => currentList && 'rows' in currentList ? currentList.rows : [], [currentList]);
  const attachmentsLoading = view === 'jobs' && !!selectedJob && !currentList;
  const attachmentListError = currentList && 'error' in currentList ? currentList.error : null;
  const requestedFileMissing = highlightedAttachmentId && currentList && 'rows' in currentList
    && !attachments.some(item => item.id === highlightedAttachmentId);
  const taskDraftKey = JSON.stringify([tenantKey, selectedJob?.id]);
  const taskTitle = taskDraft?.key === taskDraftKey ? taskDraft.title : '';
  const taskPriority = taskDraft?.key === taskDraftKey ? taskDraft.priority : 'normal';
  const tasks = useMemo(() => data.tasks.filter(task => task.jobId === selectedJobId), [data.tasks, selectedJobId]);
  const workday = useMemo(() => buildTradeFlowKitWorkday(data, revenueError ? null : revenue), [data, revenue, revenueError]);
  const deepTaskId = typeof window === 'undefined' ? '' : window.location.pathname.match(/\/tasks\/([a-z0-9-]+)$/i)?.[1] || '';

  useEffect(() => {
    let cancelled = false;
    const current = () => !cancelled && mounted.current && currentScope.current === scope && currentSelection.current === selectedJobId;
    setAttachmentList(null);
    setAttachmentBusy(null);
    setAttachmentError(null);
    downloadSequence.current += 1;
    if (view !== 'jobs' || !selectedJob) return;
    void listJobAttachments(selectedJobId, tenantKey)
      .then(rows => {
        if (current()) setAttachmentList({ key: attachmentKey, rows });
      })
      .catch(reason => {
        if (current()) setAttachmentList({ key: attachmentKey, error: message(reason) });
      });
    return () => {
      cancelled = true;
    };
  }, [attachmentKey, scope, selectedJob, selectedJobId, tenantKey, view]);

  useEffect(() => {
    if (!highlightedAttachmentId || !attachments.some(item => item.id === highlightedAttachmentId)) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(`tradeflowkit-attachment-${highlightedAttachmentId}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [attachments, highlightedAttachmentId]);

  async function downloadAttachment(item: TradeFlowKitJobAttachment) {
    if (!selectedJobId) return;
    const selection = selectedJobId;
    const sequence = ++downloadSequence.current;
    const current = () => mounted.current && currentScope.current === scope && currentSelection.current === selection && sequence === downloadSequence.current;
    setAttachmentBusy(item.id);
    setAttachmentError(null);
    try {
      const response = await attachmentRequest(
        `/modules/tradeflowkit/jobs/${encodeURIComponent(selectedJobId)}/attachments/${encodeURIComponent(item.id)}/content`,
        tenantKey,
      );
      const blob = await response.blob();
      if (current()) saveAttachment(blob, item.originalName);
    } catch (reason) {
      if (current()) setAttachmentError(message(reason));
    } finally {
      if (current()) setAttachmentBusy(null);
    }
  }

  async function run(operation: () => Promise<unknown>, onSuccess?: () => void) {
    if (writeInFlight.current) return;
    writeInFlight.current = true;
    const sequence = ++writeSequence.current;
    const selection = selectedJobId;
    const read = readSequence.current;
    const current = () => mounted.current && currentScope.current === scope && currentSelection.current === selection && sequence === writeSequence.current && read === readSequence.current;
    setPending(true); setWriteError(null); setConflict(false);
    try {
      await operation();
      if (!current()) return;
      onSuccess?.();
      // A filter/navigation/manual refresh is a newer intent than this write.
      if (read === readSequence.current) await load();
    } catch (requestError: any) {
      if (!current()) return;
      if (requestError?.status === 409) setConflict(true);
      setWriteError(message(requestError));
    } finally {
      if (sequence === writeSequence.current) {
        writeInFlight.current = false;
        if (mounted.current) setPending(false);
      }
    }
  }

  function addTask(event: FormEvent) {
    event.preventDefault();
    if (!canWrite || !selectedJob || !taskTitle.trim()) return;
    void run(async () => {
      await moduleShellApi.tradeflowkit.createTask(selectedJob.id, { title: taskTitle, priority: taskPriority, sortOrder: tasks.length });
    }, () => setTaskDraft(current => current?.key === taskDraftKey && current.title === taskTitle && current.priority === taskPriority ? null : current));
  }

  function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (!settings) return;
    void run(async () => {
      await moduleShellApi.tradeflowkit.updateSettings({
        expectedVersion: settings.version,
        jobPrefix: settings.jobPrefix, quotePrefix: settings.quotePrefix, invoicePrefix: settings.invoicePrefix,
        defaultTaxRateBps: settings.defaultTaxRateBps,
        defaultHourlyRateCents: settings.defaultHourlyRateCents,
        paymentTermsDays: settings.paymentTermsDays, currency: settings.currency, timezone: settings.timezone,
      });
    });
  }

  async function saveCurrentView(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !viewName.trim()) return;
    if (viewWriteInFlight.current) return;
    viewWriteInFlight.current = true;
    const sequence = ++viewWriteSequence.current;
    const current = () => mounted.current && currentScope.current === scope && sequence === viewWriteSequence.current;
    setViewPending(true); setWriteError(null);
    try {
      await moduleShellApi.tradeflowkit.createSavedView({
        resource: 'jobs',
        name: viewName,
        filters: Object.fromEntries(Object.entries({ search, status }).filter(([, value]) => value)),
        sort: { field: 'updatedAt', direction: 'desc' },
        isShared: canManage && shareView,
      });
      if (!current()) return;
      setViewName(''); setShareView(false);
      await loadSavedViews();
    } catch (requestError) { if (current()) setWriteError(message(requestError)); }
    finally {
      if (sequence === viewWriteSequence.current) {
        viewWriteInFlight.current = false;
        if (mounted.current) setViewPending(false);
      }
    }
  }

  function applySavedView(view: TradeFlowKitSavedView) {
    setSearch(view.filters.search ?? '');
    setStatus(view.filters.status ?? '');
  }

  async function deleteSavedView(view: TradeFlowKitSavedView) {
    if (!canWrite || !view.owned || !window.confirm(`Delete saved view “${view.name}”?`)) return;
    if (viewWriteInFlight.current) return;
    viewWriteInFlight.current = true;
    const sequence = ++viewWriteSequence.current;
    const current = () => mounted.current && currentScope.current === scope && sequence === viewWriteSequence.current;
    setViewPending(true); setWriteError(null);
    try {
      await moduleShellApi.tradeflowkit.deleteSavedView(view.id);
      if (current()) await loadSavedViews();
    } catch (requestError) { if (current()) setWriteError(message(requestError)); }
    finally {
      if (sequence === viewWriteSequence.current) {
        viewWriteInFlight.current = false;
        if (mounted.current) setViewPending(false);
      }
    }
  }

  function toggleBulkJob(id: string) {
    setSelectedJobIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < 25) next.add(id);
      return next;
    });
  }

  function applyBulkStatus() {
    const records = data.jobs
      .filter(job => selectedJobIds.has(job.id))
      .map(job => ({ id: job.id, expectedVersion: job.version }));
    if (records.length === 0) return;
    if (!window.confirm(`Set ${records.length} selected job${records.length === 1 ? '' : 's'} to ${bulkStatus.replaceAll('_', ' ')}? The batch is all-or-nothing.`)) return;
    void run(() => moduleShellApi.tradeflowkit.bulkJobStatus(records, bulkStatus, `job-bulk-status:${crypto.randomUUID()}`));
  }

  const csvLinks = <>
    <a href="/api/modules/tradeflowkit/exports/customers.csv">Customers CSV</a>
    <a href="/api/modules/tradeflowkit/exports/invoices.csv">Invoices CSV</a>
    <a href="/api/modules/tradeflowkit/exports/payments.csv">Payments CSV</a>
  </>;
  const operationTotals = <div className="tfk-ops-metrics" aria-label="Operational analytics">
    <Metric label="Open leads" value={String(data.metrics.leads)} />
    <Metric label="Jobs" value={String(data.metrics.jobs)} />
    <Metric label="Tasks complete" value={`${data.metrics.completed_tasks}/${data.metrics.tasks}`} />
    <Metric label="Invoiced" value={money(data.metrics.invoiced_cents)} />
    <Metric label="Collected" value={money(data.metrics.collected_cents)} />
    <Metric label="Outstanding" value={money(data.metrics.outstanding_cents)} />
  </div>;
  const jobWorkSteps = <section className="tfk-job-work-steps" aria-labelledby="tradeflowkit-job-work-steps">
    <h4 id="tradeflowkit-job-work-steps">Work steps</h4>
    {canWrite && <form onSubmit={addTask} className="tfk-task-form"><input aria-label="New task title" required value={taskTitle} onChange={event => setTaskDraft({ key: taskDraftKey, title: event.target.value, priority: taskPriority })} placeholder="Add a job task" maxLength={200} /><select aria-label="Task priority" value={taskPriority} onChange={event => setTaskDraft({ key: taskDraftKey, title: taskTitle, priority: event.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select><button disabled={pending || !taskTitle.trim()}><Plus size={15} /> Add task</button></form>}
                {tasks.length === 0 ? <div className="tfk-task-empty"><ListChecks size={18} /> No tasks yet.{canWrite && ' Add the first work step above.'}</div> : <div className="tfk-task-list">{tasks.map(task => <TaskRow key={task.id} task={task} selected={task.id === deepTaskId} pending={pending} canWrite={canWrite} run={run} routePrefix={routePrefix} />)}</div>}
  </section>;

  const officeFirst=!!selectedJob&&['done','invoiced','paid'].includes(selectedJob.status);
  const exactRevenue=exactDetail&&selectedJob?<section id="tfk-job-billing" className="tfk-job-lane" aria-label="Office revenue workdesk">
    <div className="tfk-lane-title"><span>Office</span><h4>Quotes &amp; billing handoff</h4><small>Review recorded documents and the exact field completion before preparing an unsent draft.</small></div>
    <TradeFlowKitJobRevenueDesk key={JSON.stringify(['TradeFlowKitJobRevenueDesk',tenantKey,actorKey,selectedJob.id,selectedJob.version])} tenantKey={tenantKey} job={selectedJob} canWrite={canWrite} pending={pending} routePrefix={routePrefix}/>
  </section>:null;
  return (
    <section id="tradeflowkit-operations" className="tfk-panel tfk-ops" data-testid="tradeflowkit-operations" data-view={view} data-exact-job={exactDetail?"true":undefined} tabIndex={-1}>
      <style>{css}</style>
      {view !== 'dashboard' && <header className="tfk-ops-head">
        <div><span>Field operations</span><h2>{exactDetail ? 'Selected job and work steps' : view === 'jobs' ? 'Manage jobs and work steps' : 'Jobs, tasks, assignments, and cash position'}</h2><p>{exactDetail ? 'Manage this exact job. Return to Jobs for the full workspace.' : view === 'jobs' ? 'Choose the job you want to work on, then review or add its next steps.' : 'Keep current work, team ownership, delivery status, and cash position visible in one place.'}</p></div>
        <div className="tfk-ops-actions">{exactDetail && <a href={`${routePrefix}/jobs`}>Back to Jobs</a>}{view !== 'jobs' && csvLinks}<button type="button" onClick={() => void load()} disabled={loading || pending}><RefreshCw size={15} /> Refresh</button></div>
      </header>}

      {view === 'jobs' && !exactDetail && canWrite && <TradeFlowKitNewJob key={`${tenantKey}:${actorKey ?? ''}:${initialCustomerId ?? ''}`} tenantKey={tenantKey} routePrefix={routePrefix} initialCustomerId={initialCustomerId} />}

      {view === 'dashboard' && (
        <>
          <div className="tfk-workday-slot" aria-busy={loading}>
            {loading
              ? <div className="tfk-workday-loading" role="status"><Loader2 className="spin" size={18} /> Preparing today’s lead-to-cash brief…</div>
              : readError ? <div className="tfk-ops-alert" role="alert" data-testid="tradeflowkit-workday-error"><AlertTriangle size={17} /><span>Today’s priorities could not load. Refresh to try again, or open a section from the menu.</span><button type="button" onClick={() => void load()}>Try again</button></div>
              : dataScope !== scope ? null : <>
                {revenueError && <div className="tfk-ops-alert" role="alert" data-testid="tradeflowkit-revenue-unavailable"><AlertTriangle size={17} /><span>Invoice and quote priorities could not load. Delivery work is still available below.</span><button type="button" onClick={() => void load()}>Retry financial data</button></div>}
                <CoreSuiteWorkdayBrief
                  moduleId="tradeflowkit"
                  eyebrow="Today · lead to cash"
                  brief={workday}
                  hrefFor={href => `${routePrefix}${href}`}
                />
                </>}
          </div>
          <div className="tfk-ops-actions tfk-dashboard-refresh">
            <button type="button" onClick={() => void load()} disabled={loading || pending}><RefreshCw size={15} /> Refresh</button>
          </div>
          <section className="tfk-active-work" aria-label="Current work and dispatch"><div className="tfk-active-work-head"><span>Field operations</span><h3>My work &amp; dispatch</h3><small>Review assigned tasks, current blockers and the recorded schedule.</small></div><div className="tfk-active-work-grid">
            <TradeFlowKitMyWork key={tenantKey+':'+String(actorKey??'')} tenantKey={tenantKey} canWrite={canWrite} routePrefix={routePrefix} onSaved={()=>void load()}/>
            <TradeFlowKitDispatchDay key={tenantKey+':'+String(actorKey??'')} tenantKey={tenantKey} canWrite={canWrite} routePrefix={routePrefix} onSaved={()=>void load()}/>
          </div></section>
          {!loading && !readError && selectedJob && (
            <CoreSuiteSection title="Prepare proof of completed work" description="Review a connected field-proof package for your selected job.">
            <div style={{ margin: '14px 0 18px' }}>
              <OutcomeWorkflowAction
                workflowKey="tradeflowkit.job_to_snapproof"
                aggregateId={selectedJob.id}
                sourceVersion={selectedJob.version}
                sourceDeepLink={`/modules/tradeflowkit/jobs/${selectedJob.id}`}
                title="Start a field-proof package for the selected job"
                description={`Send “${selectedJob.title}” into SnapProofOS so the field team can capture before, during, and after proof without re-entering the customer and job.`}
                destinationLabel="SnapProofOS"
                actionLabel="Review field-proof package"
                confirmationText="Create the connected customer, field job, and draft closeout report in SnapProofOS. This does not contact the customer or share a report."
                disabled={!canWrite}
                disabledReason={!canWrite ? 'You need job edit access to start a field-proof package.' : undefined}
                previewItems={[
                  { label: 'Field job', detail: 'Customer, job title, schedule, address, and assignee when available' },
                  { label: 'Draft closeout report', detail: 'Ready for photos, findings, parts, labor, and manager review' },
                  { label: 'Link back to this job', detail: 'An approved PDF can later be attached back to this TradeFlowKit job' },
                ]}
                testId="tradeflowkit-start-field-proof"
              />
            </div>
            </CoreSuiteSection>
          )}
        </>
      )}

      {view === "dashboard" && !loading && !readError && dataScope === scope && <CoreSuiteSection title="Business totals" description={revenueError ? "Leads, jobs, and completed work. Financial totals are unavailable." : "Leads, completed work, invoicing, and collections."}><div className="tfk-ops-metrics" aria-label="Business totals"><Metric label="Open leads" value={String(data.metrics.leads)} /><Metric label="Jobs" value={String(data.metrics.jobs)} /><Metric label="Tasks complete" value={`${data.metrics.completed_tasks}/${data.metrics.tasks}`} />{!revenueError && <><Metric label="Invoiced" value={money(data.metrics.invoiced_cents)} /><Metric label="Collected" value={money(data.metrics.collected_cents)} /><Metric label="Outstanding" value={money(data.metrics.outstanding_cents)} /></>}</div></CoreSuiteSection>}
      {view==='jobs'&&!exactDetail&&<TradeFlowKitDispatchDay key={tenantKey+':'+String(actorKey??'')} tenantKey={tenantKey} canWrite={canWrite} routePrefix={routePrefix} onSaved={()=>void load()}/>}
      {view !== "dashboard" && view !== "jobs" && !loading && !readError && operationTotals}

      <section className="tfk-accounting-exports" data-testid="tradeflowkit-accounting-exports" aria-labelledby="tradeflowkit-accounting-exports-title">
        <div><Download size={18} /><div><strong id="tradeflowkit-accounting-exports-title">Accounting export</strong><span>Export active customers, invoice lines, and successful payments. Review account and tax mappings in your accounting test company before importing.</span></div></div>
        <nav aria-label="Accounting exports">
          <a data-testid="tradeflowkit-export-quickbooks-iif" href="/api/modules/tradeflowkit/exports/quickbooks.iif">QuickBooks IIF</a>
          <a href="/api/modules/tradeflowkit/exports/quickbooks/invoices.csv">QuickBooks invoice CSV</a>
          <a href="/api/modules/tradeflowkit/exports/xero/customers.csv">Xero customers</a>
          <a href="/api/modules/tradeflowkit/exports/xero/invoices.csv">Xero invoices</a>
          <a href="/api/modules/tradeflowkit/exports/xero/payments.csv">Xero payments</a>
        </nav>
      </section>

      {operationError && view !== 'dashboard' && <div className={`tfk-ops-alert ${conflict ? 'conflict' : ''}`} role="alert" data-testid={conflict ? 'tradeflowkit-conflict-state' : 'tradeflowkit-operations-error'}><AlertTriangle size={17} /><span>{operationError}</span>{(readError || conflict) && <button type="button" onClick={() => void load()}>{readError ? 'Retry loading jobs' : 'Refresh latest'}</button>}</div>}

      {!exactDetail&&<><div className="tfk-ops-toolbar">
        <label><Search size={15} /><span className="sr-only">Search jobs</span><input ref={jobSearch} type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search jobs" maxLength={100} /></label>
        <select aria-label="Filter job status" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">All job statuses</option><option value="lead">Lead</option><option value="quoted">Quoted</option><option value="scheduled">Scheduled</option><option value="in_progress">In progress</option><option value="done">Done</option><option value="invoiced">Invoiced</option><option value="paid">Paid</option><option value="canceled">Canceled</option>
        </select>
      </div>

      {savedViewsError && <div className="tfk-ops-alert" role="alert"><AlertTriangle size={17} /><span>Saved job views could not load: {savedViewsError}</span><button type="button" onClick={() => void loadSavedViews()}>Retry saved views</button></div>}
      <div className="tfk-saved-views" data-testid="tradeflowkit-saved-views">
        {canWrite ? <form onSubmit={saveCurrentView}>
          <Bookmark size={15} />
          <label><span className="sr-only">Saved view name</span><input aria-label="Saved view name" value={viewName} onChange={event => setViewName(event.target.value)} placeholder="Save these job filters as…" minLength={1} maxLength={120} required /></label>
          {canManage && <label className="tfk-share-view"><input type="checkbox" checked={shareView} onChange={event => setShareView(event.target.checked)} /> <Share2 size={13} /> Share with team</label>}
          <button disabled={viewPending || !viewName.trim()}><Save size={14} /> Save view</button>
        </form> : <span className="tfk-saved-empty" data-testid="tradeflowkit-operations-read-only">You can apply saved views, but this access level cannot create or delete them.</span>}
        {savedViews.length === 0
          ? <span className="tfk-saved-empty">No saved job views yet.</span>
          : <div className="tfk-saved-chips" aria-label="Saved job views">{savedViews.map(view => <div key={view.id} data-testid={`tradeflowkit-saved-view-${view.id}`}><button type="button" className="tfk-saved-apply" onClick={() => applySavedView(view)} disabled={viewPending}>{view.isShared && <Share2 size={12} />}{view.name}</button>{canWrite && view.owned && <button type="button" className="tfk-saved-delete" aria-label={`Delete saved view ${view.name}`} onClick={() => void deleteSavedView(view)} disabled={viewPending}><Trash2 size={12} /></button>}</div>)}</div>}
      </div>

      {canManage && jobsCurrent && data.jobs.length > 0 && <section className="tfk-bulk-bar" data-testid="tradeflowkit-job-bulk-actions" aria-label="Job batch actions">
        <div><CheckCircle2 size={16} /><span><strong>{selectedJobIds.size} selected</strong><small>Choose up to 25 visible jobs. Each selection must still be current.</small></span></div>
        <select aria-label="Bulk job status" value={bulkStatus} onChange={event => setBulkStatus(event.target.value)}>
          <option value="lead">Lead</option><option value="quoted">Quoted</option><option value="scheduled">Scheduled</option><option value="in_progress">In progress</option><option value="done">Done</option><option value="invoiced">Invoiced</option><option value="paid">Paid</option><option value="canceled">Canceled</option>
        </select>
        <button type="button" disabled={pending || selectedJobIds.size === 0} onClick={applyBulkStatus}>Apply status</button>
        {selectedJobIds.size > 0 && <button type="button" className="secondary" disabled={pending} onClick={() => setSelectedJobIds(new Set())}>Clear</button>}
      </section>}

      </>}
      {loading || (!jobsCurrent && !readError) ? <div className="tfk-ops-state" aria-busy="true" data-testid="tradeflowkit-operations-loading"><Loader2 className="spin" size={18} /> Loading operations…</div>
        : readError || !jobsCurrent ? null
        : data.jobs.length === 0 ? <div className="tfk-ops-state" data-testid="tradeflowkit-operations-empty"><Wrench size={20} aria-hidden="true" /><div>
            {jobFiltersActive ? <><strong>No jobs match these filters</strong><span>Clear the search and status to return to all jobs.</span>
              <button className="tfk-clear-job-filters" type="button" disabled={pending}
                onClick={() => { setSearch(''); setStatus(''); jobSearch.current?.focus(); }}>Clear job filters</button></>
              : <><strong>No jobs in this view</strong><span>Convert a lead or create a customer job in the revenue workflow.</span></>}
          </div></div>
          : <div className="tfk-ops-layout">
            {!exactDetail&&<aside aria-label="Jobs">
              {data.jobs.map(job => <div className="tfk-job-choice" key={job.id}>
                {canManage && <input type="checkbox" aria-label={`Select ${job.title} for batch status`} checked={selectedJobIds.has(job.id)} disabled={pending || (!selectedJobIds.has(job.id) && selectedJobIds.size >= 25)} onChange={() => toggleBulkJob(job.id)} />}
                <JobButton job={job} active={job.id === selectedJobId} onClick={() => setSelectedJobId(job.id)} settings={settings} />
              </div>)}
            </aside>}
            <div className="tfk-task-board">
              {selectedJob && <>
                <JobEditor key={selectedJob.id} job={selectedJob} settings={settings} pending={pending} canWrite={canWrite} activeTaskCount={tasks.length} run={run} routePrefix={routePrefix} />
                {exactDetail&&<nav className="tfk-job-stage-bar" aria-label="Exact job workdesk navigation"><div className="tfk-job-stage-facts"><strong>{selectedJob.status.replaceAll('_',' ')}</strong><small>{tasks.filter(t=>t.status==='completed').length} of {tasks.length} loaded work steps complete · revision {selectedJob.version}</small></div><div className="tfk-job-stage-links">
                  <a href={officeFirst?'#tfk-job-billing':'#tfk-job-field'} className="tfk-stage-primary">{officeFirst?'Review billing handoff':'Review field work'}</a>
                  <a href="#tradeflowkit-job-work-steps">Work steps</a><a href={officeFirst?'#tfk-job-field':'#tfk-job-billing'}>{officeFirst?'Field / dispatch':'Quotes & billing'}</a><a href="#tradeflowkit-job-attachments-title">Job files</a>
                </div></nav>}
                {officeFirst&&exactRevenue}
                {exactDetail&&<section id="tfk-job-field" className="tfk-job-lane" aria-label="Dispatch and field execution">
                  <div className="tfk-lane-title"><span>Field</span><h4>Dispatch &amp; execution</h4><small>Review the exact appointment, assignment and completed work. Recorded state is not an automatic confirmation.</small></div>
                <TradeFlowKitDispatchDesk key={JSON.stringify(['TradeFlowKitDispatchDesk',tenantKey,actorKey,selectedJob.id,selectedJob.version])} tenantKey={tenantKey} job={selectedJob} canWrite={canWrite} pending={pending} onSaved={()=>void load()}/>
                {exactDetail&&fieldBlockerReceipt?.jobId===selectedJob.id&&<section aria-label="Verified original appointment blocker receipt" style={{display:"grid",gap:6,padding:10,border:"1px solid var(--tfk-border,#8795a8)",borderRadius:8}}><strong>Original blocker recorded: {fieldBlockerReceipt.category.replaceAll("_"," ")}</strong><span>Native receipt {fieldBlockerReceipt.receiptId} · job revision {fieldBlockerReceipt.newVersion}</span><small>Historical witnessed blocker; review current job and internal notes before dispatching.</small></section>}{exactDetail&&actorKey&&<TradeFlowKitFieldStart key={JSON.stringify(['field-start',tenantKey,actorKey,selectedJob.id,selectedJob.version])} tenantKey={tenantKey} actorKey={actorKey} job={selectedJob} canWrite={canWrite} pending={pending} onSaved={receipt=>{if(receipt)setFieldBlockerReceipt(receipt);void load();}}/>}
                {canWrite&&<TradeFlowKitFieldWorksheet key={JSON.stringify(['field-worksheet',tenantKey,actorKey,selectedJob.id,selectedJob.version])} tenantKey={tenantKey} job={selectedJob} pending={pending}/>}
                {!highlightedAttachmentId&&jobWorkSteps}
                <TradeFlowKitCloseoutDesk key={JSON.stringify(['TradeFlowKitCloseoutDesk',tenantKey,actorKey,selectedJob.id,selectedJob.version])} tenantKey={tenantKey} job={selectedJob} canWrite={canWrite} pending={pending} onSaved={()=>void load()}/>
                </section>}
                {!officeFirst&&exactRevenue}
                {exactDetail&&<section className="tfk-job-work-steps" aria-label="Selected job workflow" data-testid="tradeflowkit-selected-job-workflow">
                  <h4>Workflow stage</h4>
                  {jobWorkflows?.scope!==scope?<p role="status">Loading workflow stages…</p>:jobWorkflows.error?<div role="status">{jobWorkflows.error} <button type="button" onClick={()=>void load()} disabled={pending}>Retry workflow stages</button></div>:
                   jobWorkflows.rows.flatMap(workflow=>workflow.stages).length>0?
                    <label>Workflow stage for {selectedJob.title}<select aria-label={`Workflow stage for ${selectedJob.title}`} value={selectedJob.workflowStageId??''}
                      disabled={!canWrite||pending||!!operationError} onChange={event=>{
                        const stage=event.target.value;
                        if(!canWrite||pending||!stage||stage===selectedJob.workflowStageId||!jobWorkflows.rows.some(workflow=>workflow.stages.some(row=>row.id===stage)))return;
                        void run(async()=>{const saved=await moduleShellApi.tradeflowkit.transitionJobWorkflow(selectedJob.id,stage,selectedJob.version);
                          if(saved.id!==selectedJob.id||saved.workflowStageId!==stage||saved.version!==selectedJob.version+1)throw new Error('The stage change could not be confirmed. Refresh this exact job before retrying.');});
                      }}><option value="">No workflow stage</option>
                      {selectedJob.workflowStageId&&!jobWorkflows.rows.some(workflow=>workflow.stages.some(row=>row.id===selectedJob.workflowStageId))&&<option value={selectedJob.workflowStageId} disabled>Current stage unavailable</option>}
                      {jobWorkflows.rows.flatMap(workflow=>workflow.stages.map(stage=><option key={stage.id} value={stage.id}>{workflow.name} · {stage.name}</option>))}
                    </select></label>:<p>No job workflow stages are currently available.</p>}
                  {!!operationError&&<button type="button" disabled={pending} onClick={()=>void load()}>Refresh exact job</button>}
                </section>}
                {!exactDetail&&!highlightedAttachmentId && jobWorkSteps}
                <section className="tfk-attachments" aria-labelledby="tradeflowkit-job-attachments-title" data-testid="tradeflowkit-job-attachments">
                  <div className="tfk-attachments-head">
                    <div><strong id="tradeflowkit-job-attachments-title" tabIndex={-1} ref={jobFilesTitle}>Job files</strong><span>Files shared from connected workflows and uploads stay attached to this job.</span></div>
                    {attachmentsLoading && <Loader2 className="spin" size={16} aria-label="Loading job files" />}
                  </div>
                  {attachmentListError && <div className="tfk-attachment-recovery">
                    <p className="tfk-attachment-error" role="alert">{attachmentListError}</p>
                    <button type="button" onClick={() => {
                      jobFilesTitle.current?.focus();
                      setAttachmentRetry(value => value + 1);
                    }}>Retry job files</button>
                  </div>}
                  {attachmentError && <div className="tfk-attachment-error" role="alert">{attachmentError}</div>}
                  {!attachmentsLoading && !attachmentListError && attachments.length === 0 && !requestedFileMissing && <p className="tfk-attachment-empty">No files are attached to this job yet.</p>}
                  {attachments.length > 0 && <div className="tfk-attachment-list">{attachments.map(item => {
                    const highlighted = item.id === highlightedAttachmentId;
                    const downloadable = item.scanStatus === 'clean';
                    return <article
                      key={item.id}
                      id={`tradeflowkit-attachment-${item.id}`}
                      className={`tfk-attachment ${highlighted ? 'highlighted' : ''}`}
                      data-highlighted={highlighted ? 'true' : undefined}
                      aria-current={highlighted ? 'true' : undefined}
                    >
                      <div><strong>{item.originalName}</strong><span>{Math.max(1, Math.ceil(item.sizeBytes / 1024)).toLocaleString()} KB · {item.detectedMimeType} · {downloadable ? 'Ready to download' : `Security check: ${item.scanStatus}`}</span></div>
                      <button type="button" disabled={!downloadable || attachmentBusy === item.id} onClick={() => void downloadAttachment(item)}><Download size={14} />{attachmentBusy === item.id ? 'Downloading…' : 'Download'}</button>
                    </article>;
                  })}</div>}
                  {requestedFileMissing && <p className="tfk-attachment-error" role="status">The requested file is not attached to this job or is no longer available.</p>}
                </section>
                {highlightedAttachmentId && jobWorkSteps}
              </>}
            </div>
          </div>}

      {view === 'jobs' && !exactDetail && !loading && !readError && dataScope === scope && (
        <CoreSuiteSection title="Job totals and exports" testId="tradeflowkit-job-totals-and-exports" description="Review operating totals or download CSV files.">
          {operationTotals}
          <nav className="tfk-ops-actions tfk-job-export-links" aria-label="Job CSV exports">{csvLinks}</nav>
        </CoreSuiteSection>
      )}
      {!exactDetail && canManage && settings && <form id="tradeflowkit-operating-settings" className="tfk-settings" onSubmit={saveSettings} data-testid="tradeflowkit-operating-settings"><div><Settings2 size={18} /><div><strong>Operating defaults</strong><span>Number prefixes, tax, labor rate, terms, currency, and timezone.</span></div></div><label>Job prefix<input value={settings.jobPrefix} onChange={event => setSettings({ ...settings, jobPrefix: event.target.value.toUpperCase() })} maxLength={12} /></label><label>Quote prefix<input value={settings.quotePrefix} onChange={event => setSettings({ ...settings, quotePrefix: event.target.value.toUpperCase() })} maxLength={12} /></label><label>Invoice prefix<input value={settings.invoicePrefix} onChange={event => setSettings({ ...settings, invoicePrefix: event.target.value.toUpperCase() })} maxLength={12} /></label><label>Default tax %<input type="number" min="0" max="100" step="0.01" value={settings.defaultTaxRateBps / 100} onChange={event => setSettings({ ...settings, defaultTaxRateBps: Math.round(Number(event.target.value) * 100) })} /></label><label>Payment terms days<input type="number" min="0" max="365" value={settings.paymentTermsDays} onChange={event => setSettings({ ...settings, paymentTermsDays: Number(event.target.value) })} /></label><label>Timezone<input value={settings.timezone} onChange={event => setSettings({ ...settings, timezone: event.target.value })} maxLength={80} /></label><button disabled={pending}>Save defaults</button></form>}
      {view === 'settings' && !canManage && <div className="tfk-ops-state" data-testid="tradeflowkit-settings-read-only">Operating defaults are available to workspace administrators.</div>}
    </section>
  );
}

function formatJobNumber(job: TradeFlowKitJob, settings: TradeFlowKitSettings | null) {
  return job.number ? `${settings?.jobPrefix ?? 'JOB'}-${String(job.number).padStart(5, '0')}` : 'Unnumbered job';
}

function Metric({ label, value }: { label: string; value: string }) { return <div><span>{label}</span><strong>{value}</strong></div>; }

function JobButton({ job, active, onClick, settings }: { job: TradeFlowKitJob; active: boolean; onClick: () => void; settings: TradeFlowKitSettings | null }) {
  return <button type="button" className={active ? 'active' : ''} onClick={onClick}><span>{formatJobNumber(job, settings)}</span><strong>{job.title}</strong><small>{job.status.replaceAll('_', ' ')} · {job.priority}</small></button>;
}

function JobEditor({ job, settings, pending, canWrite, activeTaskCount, run, routePrefix }: {
  job: TradeFlowKitJob; settings: TradeFlowKitSettings | null; pending: boolean; canWrite: boolean;
  activeTaskCount: number; run: (operation: () => Promise<unknown>, onSuccess?: () => void) => Promise<void>; routePrefix: string;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(job.title);
  const [description, setDescription] = useState(job.description ?? '');
  const [status, setStatus] = useState(job.status);
  const [priority, setPriority] = useState(job.priority);
  const [appointmentStart, setAppointmentStart] = useState(jobAppointmentLocal(job.scheduledStart));
  const [appointmentEnd, setAppointmentEnd] = useState(jobAppointmentLocal(job.scheduledEnd));
  const [appointmentError, setAppointmentError] = useState('');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    setTitle(job.title);
    setDescription(job.description ?? '');
    setStatus(job.status);
    setPriority(job.priority);
    setAppointmentStart(jobAppointmentLocal(job.scheduledStart));
    setAppointmentEnd(jobAppointmentLocal(job.scheduledEnd));
    setAppointmentError('');
  }, [job]);

  if (editing && canWrite) {
    return <form className="tfk-record-editor" data-testid={`tradeflowkit-job-editor-${job.id}`} onSubmit={event => {
      event.preventDefault();
      if (pending || !canWrite) return;
      let appointment;
      try { appointment = jobAppointmentUpdate(job, appointmentStart, appointmentEnd); }
      catch (cause) { setAppointmentError(message(cause)); return; }
      setAppointmentError('');
      void run(async () => {
        const updated = await moduleShellApi.tradeflowkit.updateJob(job.id, { expectedVersion: job.version, title, description, priority,
          ...(status !== job.status ? {status} : {}),
          ...(appointment.changed ? {scheduledStart:appointment.scheduledStart, scheduledEnd:appointment.scheduledEnd} : {}),
        });
        if (!exactJobAppointmentReceipt(job, appointment, updated) || updated.title !== title.trim() || updated.status !== status ||
          updated.priority !== priority || (updated.description ?? '') !== description.trim()) {
          throw new Error('The job update could not be confirmed. Your edits are still here.');
        }
      }, () => setEditing(false));
    }}>
      <div className="tfk-editor-grid">
        <label>Job title<input required minLength={2} maxLength={200} value={title} disabled={pending} onChange={event => setTitle(event.target.value)} /></label>
        <label>Status<select value={status} disabled={pending} onChange={event => setStatus(event.target.value)}><option value="lead">Lead</option><option value="quoted">Quoted</option><option value="scheduled">Scheduled</option><option value="in_progress">In progress</option><option value="done">Done</option><option value="invoiced">Invoiced</option><option value="paid">Paid</option><option value="canceled">Canceled</option></select></label>
        <label>Priority<select value={priority} disabled={pending} onChange={event => setPriority(event.target.value)}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></label>
      </div>
      <label>Description<textarea maxLength={4000} rows={3} value={description} disabled={pending} onChange={event => setDescription(event.target.value)} /></label>
      <fieldset disabled={pending} style={{minWidth:0, border:'1px solid #ccd8d1', borderRadius:8, padding:10, display:'grid', gap:8}}>
        <legend>Appointment ({zone})</legend>
        <label>Appointment start<input type="datetime-local" value={appointmentStart} onChange={event=>{setAppointmentStart(event.target.value);setAppointmentError('');}} /></label>
        <label>Appointment end<input type="datetime-local" value={appointmentEnd} onChange={event=>{setAppointmentEnd(event.target.value);setAppointmentError('');}} /></label>
        <button type="button" className="secondary" onClick={()=>{setAppointmentStart('');setAppointmentEnd('');setAppointmentError('');}}>Clear appointment</button>
        <small>Appointment edits do not send customer notifications.</small>
        {appointmentError && <p role="alert">{appointmentError}</p>}
      </fieldset>
      <div className="tfk-record-actions"><button type="button" className="secondary" disabled={pending} onClick={() => setEditing(false)}><X size={14} /> Cancel</button><button disabled={pending || title.trim().length < 2}><Save size={14} /> Save job</button></div>
    </form>;
  }

  return <div className="tfk-task-title" data-testid={`tradeflowkit-job-${job.id}`}><div><span>{formatJobNumber(job, settings)}</span><h3>{job.title}</h3><p>{job.status.replaceAll('_', ' ')} · {job.priority} priority</p><p>{job.scheduledStart ? `Appointment: ${new Date(job.scheduledStart).toLocaleString()} (${zone})${job.scheduledEnd ? ` – ${new Date(job.scheduledEnd).toLocaleString()}` : ''}` : 'No appointment scheduled'}</p>{job.description && <p className="tfk-record-description">{job.description}</p>}</div><div className="tfk-record-actions"><a href={`${routePrefix}/jobs/${job.id}`}>Open job</a>{canWrite && <button type="button" className="edit" disabled={pending} onClick={() => setEditing(true)}><Pencil size={14} /> Edit</button>}{canWrite && <button type="button" className="danger" disabled={pending} onClick={() => {
    if (window.confirm(`Archive this job? ${activeTaskCount ? 'Archive its active tasks first.' : 'It will leave the active workspace.'}`)) void run(() => moduleShellApi.tradeflowkit.archiveJob(job.id, job.version));
  }}><Archive size={14} /> Archive</button>}</div></div>;
}

function TaskRow({ task, selected, pending, canWrite, run, routePrefix }: {
  task: TradeFlowKitTask; selected: boolean; pending: boolean; canWrite: boolean;
  run: (operation: () => Promise<unknown>, onSuccess?: () => void) => Promise<void>; routePrefix: string;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? '');
  const [status, setStatus] = useState<TradeFlowKitTask['status']>(task.status);
  const [priority, setPriority] = useState<TradeFlowKitTask['priority']>(task.priority);
  const [dueAt, setDueAt] = useState(task.dueAt ? task.dueAt.slice(0, 10) : '');

  useEffect(() => {
    setTitle(task.title);
    setDescription(task.description ?? '');
    setStatus(task.status);
    setPriority(task.priority);
    setDueAt(task.dueAt ? task.dueAt.slice(0, 10) : '');
  }, [task]);

  const Icon = task.status === 'completed' ? CheckCircle2 : task.status === 'in_progress' ? Clock3 : Circle;
  const sourceFollowup=String((task as TradeFlowKitTask&{sourceId?:unknown}).sourceId??'').startsWith('tfk_quote_followup_v1:');
  if (editing && canWrite && !sourceFollowup) {
    return <form className={`tfk-record-editor ${selected ? 'selected' : ''}`} data-testid={`tradeflowkit-task-editor-${task.id}`} onSubmit={event => {
      event.preventDefault();
      if (pending) return;
      const originalDate = task.dueAt?.slice(0, 10) ?? '';
      const changedDate = dueAt !== originalDate;
      void run(async () => {
        const updated = await moduleShellApi.tradeflowkit.updateTask(task.id, {
          expectedVersion: task.version, title, description, status, priority,
          ...(changedDate ? { dueAt: dueAt || null } : {}),
        });
        const dueMatches = !changedDate || (dueAt ? updated?.dueAt?.slice(0, 10) === dueAt : updated?.dueAt === null);
        if (updated?.id !== task.id || updated.jobId !== task.jobId || updated.version !== task.version + 1 ||
          updated.title !== title.trim() || updated.status !== status || updated.priority !== priority || !dueMatches) {
          throw new Error('The task update could not be confirmed. Your edits are still here.');
        }
      }, () => setEditing(false));
    }}>
      <div className="tfk-editor-grid task">
        <label>Task title<input required minLength={2} maxLength={200} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label>Status<select value={status} onChange={event => setStatus(event.target.value as TradeFlowKitTask['status'])}><option value="todo">To do</option><option value="in_progress">In progress</option><option value="blocked">Blocked</option><option value="completed">Completed</option><option value="canceled">Canceled</option></select></label>
        <label>Priority<select value={priority} onChange={event => setPriority(event.target.value as TradeFlowKitTask['priority'])}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></label>
        <div className="tfk-task-date">
          <label>Due date<input type="date" disabled={pending} value={dueAt} onChange={event => setDueAt(event.target.value)} /></label>
          {dueAt && <button type="button" disabled={pending} onClick={() => setDueAt('')}>Clear due date</button>}
        </div>
      </div>
      <label>Description<textarea maxLength={4000} rows={2} value={description} onChange={event => setDescription(event.target.value)} /></label>
      <div className="tfk-record-actions"><button type="button" className="secondary" disabled={pending} onClick={() => setEditing(false)}><X size={14} /> Cancel</button><button disabled={pending || title.trim().length < 2}><Save size={14} /> Save task</button></div>
    </form>;
  }

  return <article className={`tfk-task tfk-task-${task.status} ${selected ? 'selected' : ''}`} id={`tradeflowkit-task-${task.id}`} data-testid={`tradeflowkit-task-${task.id}`}><Icon size={18} /><div><strong>{task.title}</strong><span>{task.priority} priority{task.dueAt ? ` · due ${new Date(task.dueAt).toLocaleDateString()}` : ''}</span>{task.description && <span>{task.description}</span>}</div><div className="tfk-record-actions"><a href={`${routePrefix}/tasks/${task.id}`}>{sourceFollowup?"Review native quote follow-up":"Open task"}</a>{canWrite && !sourceFollowup && <button type="button" className="edit" disabled={pending} onClick={() => setEditing(true)}><Pencil size={13} /> Edit</button>}{canWrite && !sourceFollowup && <button type="button" className="danger" disabled={pending} onClick={() => {
    if (window.confirm('Archive this task? It will leave the active job board.')) void run(() => moduleShellApi.tradeflowkit.archiveTask(task.id, task.version));
  }}><Archive size={13} /> Archive</button>}</div></article>;
}

const css = `
  .tfk-ops { margin-top:18px; padding:18px; display:grid; gap:15px; }
  .tfk-workday-slot { min-width:0; min-height:382px; }
  .tfk-workday-slot[aria-busy='false'] { min-height:0; }
  .tfk-workday-loading { min-height:382px; display:flex; align-items:center; justify-content:center; gap:8px; color:var(--tfk-muted-foreground); }
  .tfk-ops-head { display:flex; justify-content:space-between; gap:16px; align-items:flex-start; }
  .tfk-ops-head span { color:var(--tfk-primary-hover); font-size:11px; font-weight:900; letter-spacing:.08em; text-transform:uppercase; }
  .tfk-ops-head h2 { margin:4px 0; font-size:20px; color:#10231d; }
  .tfk-ops-head p { margin:0; color:#587067; font-size:13px; }
  .tfk-ops-head button,.tfk-task-form button,.tfk-settings button { border:0; border-radius:7px; background:var(--tfk-primary-hover); color:white; padding:9px 12px; font-weight:800; display:inline-flex; align-items:center; justify-content:center; gap:6px; cursor:pointer; }
  .tfk-ops-actions { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; }.tfk-ops-actions a { border:1px solid color-mix(in srgb, var(--tfk-primary) 25%, transparent); border-radius:7px; color:var(--tfk-primary-hover); padding:8px 9px; font-size:11px; font-weight:800; text-decoration:none; background:white; }
  .tfk-ops-metrics { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); gap:8px; }
  .tfk-ops-metrics div { border:1px solid color-mix(in srgb, var(--tfk-primary) 14%, transparent); background:var(--tfk-card); border-radius:8px; padding:10px; display:grid; gap:3px; }
  .tfk-ops-metrics span { color:var(--tfk-muted-foreground); font-size:10px; font-weight:800; text-transform:uppercase; }
  .tfk-ops-metrics strong { color:var(--tfk-foreground); font-size:15px; }
  .tfk-accounting-exports { border:1px solid rgba(3,105,161,.18); background:#f0f9ff; border-radius:8px; padding:11px; display:grid; gap:10px; }
  .tfk-accounting-exports>div { display:flex; gap:8px; align-items:flex-start; color:#0369a1; }.tfk-accounting-exports>div div { display:grid; gap:2px; }.tfk-accounting-exports>div span { color:#526b76; font-size:11px; line-height:1.45; }
  .tfk-accounting-exports nav { display:flex; flex-wrap:wrap; gap:6px; }.tfk-accounting-exports a { border:1px solid rgba(3,105,161,.23); border-radius:7px; background:white; color:#0369a1; padding:7px 9px; font-size:11px; font-weight:800; text-decoration:none; }
  .tfk-ops-alert { padding:10px 12px; border:1px solid rgba(220,38,38,.25); background:#fff1f2; color:#991b1b; border-radius:7px; display:flex; align-items:center; gap:8px; }
  .tfk-ops-alert span { flex:1; }.tfk-ops-alert button { border:1px solid currentColor; background:white; color:inherit; border-radius:5px; padding:6px 8px; }
  .tfk-ops-alert.conflict { background:#fff7ed; color:#9a3412; }
  .tfk-ops-toolbar { display:grid; grid-template-columns:minmax(220px,1fr) 180px; gap:8px; }
  .tfk-ops-toolbar label { position:relative; }.tfk-ops-toolbar svg { position:absolute; left:10px; top:10px; color:#789189; }
  .tfk-ops input,.tfk-ops select { box-sizing:border-box; width:100%; border:1px solid color-mix(in srgb, var(--tfk-primary) 20%, transparent); border-radius:7px; padding:9px 10px; background:white; color:#10231d; font:inherit; font-size:13px; }
  .tfk-ops-toolbar input { padding-left:33px; }
  .tfk-saved-views { border:1px solid color-mix(in srgb, var(--tfk-primary) 14%, transparent); background:var(--tfk-card); border-radius:8px; padding:9px; display:grid; gap:8px; }
  .tfk-saved-views form { display:grid; grid-template-columns:auto minmax(180px,1fr) auto auto; gap:8px; align-items:center; color:var(--tfk-primary-hover); }
  .tfk-saved-views form > label { position:static; }.tfk-saved-views form input { padding:8px 9px; }
  .tfk-saved-views form button { border:0; border-radius:7px; background:var(--tfk-primary-hover); color:white; padding:8px 10px; font-weight:800; display:inline-flex; align-items:center; justify-content:center; gap:5px; cursor:pointer; }
  .tfk-saved-views .tfk-share-view { color:#425e55; font-size:11px; font-weight:800; display:flex; align-items:center; gap:5px; white-space:nowrap; }.tfk-saved-views .tfk-share-view input { width:auto; }
  .tfk-saved-chips { display:flex; gap:6px; flex-wrap:wrap; }.tfk-saved-chips > div { display:inline-flex; border:1px solid color-mix(in srgb, var(--tfk-primary) 22%, transparent); border-radius:999px; overflow:hidden; background:white; }
  .tfk-saved-chips button { border:0; background:transparent; color:var(--tfk-primary-hover); padding:6px 9px; font-size:11px; font-weight:800; cursor:pointer; display:inline-flex; align-items:center; gap:4px; }.tfk-saved-chips .tfk-saved-delete { color:#b91c1c; padding-left:6px; border-left:1px solid color-mix(in srgb, var(--tfk-primary) 14%, transparent); }
  .tfk-saved-empty { color:var(--tfk-muted-foreground); font-size:12px; }
  .tfk-bulk-bar { border:1px solid rgba(3,105,161,.2); border-radius:8px; background:#f0f9ff; padding:9px; display:grid; grid-template-columns:minmax(190px,1fr) minmax(150px,190px) auto auto; gap:8px; align-items:center; }
  .tfk-bulk-bar>div { display:flex; gap:8px; align-items:center; color:#0369a1; }.tfk-bulk-bar>div span { display:grid; }.tfk-bulk-bar small { color:#526b76; font-size:10px; }
  .tfk-bulk-bar button { border:0; border-radius:7px; padding:9px 11px; background:#0369a1; color:white; font-weight:800; cursor:pointer; }.tfk-bulk-bar button.secondary { background:#64748b; }.tfk-bulk-bar button:disabled { opacity:.5; cursor:not-allowed; }
  .tfk-ops-layout { display:grid; grid-template-columns:minmax(210px,280px) minmax(0,1fr); gap:12px; min-height:280px; }
  .tfk-ops[data-exact-job="true"] .tfk-ops-layout { grid-template-columns:minmax(0,1fr); }
  .tfk-ops[data-exact-job="true"] [aria-label="Selected job workflow"] label { display:grid;gap:5px;min-width:0; }
  .tfk-ops[data-exact-job="true"] [aria-label="Selected job workflow"] select { max-width:100%;min-height:44px; }
  .tfk-ops-layout aside { display:grid; align-content:start; gap:6px; max-height:520px; overflow:auto; }
  .tfk-job-choice { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; gap:6px; }.tfk-job-choice>input { width:auto; margin:0 0 0 3px; }
  .tfk-ops-layout aside button { width:100%; text-align:left; border:1px solid color-mix(in srgb, var(--tfk-primary) 14%, transparent); border-radius:7px; background:white; padding:10px; display:grid; gap:3px; cursor:pointer; color:#10231d; }
  .tfk-ops-layout aside button.active { border-color:var(--tfk-primary); background:var(--tfk-primary-soft); box-shadow:inset 3px 0 var(--tfk-primary); }
  .tfk-ops-layout aside span,.tfk-task-title span { color:var(--tfk-primary-hover); font-size:10px; font-weight:900; text-transform:uppercase; }
  .tfk-ops-layout aside small { color:#6d847c; text-transform:capitalize; }
  .tfk-task-board { border:1px solid color-mix(in srgb, var(--tfk-primary) 14%, transparent); border-radius:9px; padding:14px; background:var(--tfk-card); }
  .tfk-task-title { display:flex; justify-content:space-between; gap:12px; align-items:start; }.tfk-task-title h3 { margin:3px 0; }.tfk-task-title p { margin:0; color:#587067; font-size:12px; text-transform:capitalize; }.tfk-task-title .tfk-record-description { margin-top:6px; max-width:620px; text-transform:none; }.tfk-task-title a { font-size:12px; color:#0369a1; }
  .tfk-attachment-recovery { display:grid; justify-items:start; gap:8px; }.tfk-attachment-recovery button { min-height:44px; border:1px solid #306b98; border-radius:6px; padding:8px 12px; background:#eff8ff; color:#124365; font-weight:800; cursor:pointer; }.tfk-attachment-recovery button:focus-visible { outline:2px solid #155c8b; outline-offset:2px; }
  .tfk-attachments { margin-top:13px; border:1px solid color-mix(in srgb, var(--tfk-primary) 16%, transparent); border-radius:8px; background:#f8fffc; padding:11px; display:grid; gap:8px; }.tfk-attachments-head { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; }.tfk-attachments-head>div { display:grid; gap:2px; }.tfk-attachments-head span,.tfk-attachment span { color:#587067; font-size:11px; }.tfk-attachment-list { display:grid; gap:6px; }.tfk-attachment { border:1px solid color-mix(in srgb, var(--tfk-primary) 14%, transparent); border-radius:7px; background:white; padding:9px; display:flex; align-items:center; justify-content:space-between; gap:10px; }.tfk-attachment>div { display:grid; gap:3px; min-width:0; }.tfk-attachment strong { overflow-wrap:anywhere; }.tfk-attachment.highlighted { border-color:#0284c7; background:#e0f2fe; box-shadow:0 0 0 3px rgba(2,132,199,.13),inset 3px 0 #0284c7; }.tfk-attachment button { border:0; border-radius:6px; padding:7px 9px; background:#0369a1; color:white; font-weight:800; display:inline-flex; align-items:center; gap:5px; cursor:pointer; }.tfk-attachment button:disabled { opacity:.5; cursor:not-allowed; }.tfk-attachment-empty,.tfk-attachment-error { margin:0; color:#587067; font-size:12px; }.tfk-attachment-error { color:#991b1b; }
  .tfk-job-work-steps h4 { margin:14px 0 3px; color:var(--tfk-foreground); font-size:14px; }
  .tfk-job-export-links { justify-content:flex-start; margin-top:10px; }
  .tfk-task-form { display:grid; grid-template-columns:minmax(0,1fr) 130px auto; gap:8px; margin-top:13px; }
  .tfk-task-list { display:grid; gap:7px; margin-top:12px; }.tfk-task { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:9px; align-items:center; background:white; border:1px solid color-mix(in srgb, var(--tfk-primary) 13%, transparent); border-radius:7px; padding:10px; }.tfk-task.selected,.tfk-record-editor.selected { border-color:var(--tfk-primary); box-shadow:inset 3px 0 var(--tfk-primary); background:var(--tfk-primary-soft); }.tfk-task > div { display:grid; gap:2px; }.tfk-task span { color:#6d847c; font-size:11px; }.tfk-task-completed strong { text-decoration:line-through; color:#6d847c; }.tfk-task-completed > svg { color:var(--tfk-primary); }
  .tfk-record-actions { display:flex; gap:6px; align-items:center; justify-content:flex-end; flex-wrap:wrap; }.tfk-record-actions a { color:#0369a1; font-size:11px; font-weight:800; }.tfk-record-actions button { border:0; border-radius:6px; padding:7px 9px; background:var(--tfk-primary-hover); color:white; font-weight:800; display:inline-flex; gap:5px; align-items:center; cursor:pointer; }.tfk-record-actions button.edit { background:#b7791f; }.tfk-record-actions button.danger { background:#dc2626; }.tfk-record-actions button.secondary { background:#64748b; }
  .tfk-task-date button { min-height:44px; padding:0 8px; border:0; background:transparent; color:var(--tfk-primary-hover); font-weight:800; cursor:pointer; text-decoration:underline; }
  .tfk-record-editor { border:1px solid color-mix(in srgb, var(--tfk-primary) 18%, transparent); border-radius:8px; background:white; padding:11px; display:grid; gap:9px; }.tfk-record-editor label { color:#587067; font-size:11px; font-weight:700; display:grid; gap:4px; }.tfk-record-editor textarea { box-sizing:border-box; width:100%; border:1px solid color-mix(in srgb, var(--tfk-primary) 20%, transparent); border-radius:7px; padding:9px 10px; background:white; color:#10231d; font:inherit; font-size:13px; resize:vertical; }.tfk-editor-grid { display:grid; grid-template-columns:minmax(200px,2fr) minmax(130px,1fr) minmax(120px,1fr); gap:8px; }.tfk-editor-grid.task { grid-template-columns:minmax(180px,2fr) repeat(3,minmax(115px,1fr)); }
  .tfk-task-empty,.tfk-ops-state { min-height:90px; display:flex; align-items:center; justify-content:center; gap:9px; color:#587067; border:1px dashed color-mix(in srgb, var(--tfk-primary) 20%, transparent); border-radius:7px; margin-top:12px; }.tfk-ops-state div { display:grid; gap:3px; }.tfk-ops-state span { font-size:12px; }
  .tfk-clear-job-filters { min-height:44px; justify-self:start; border:1px solid var(--tfk-primary-hover); border-radius:7px; background:var(--tfk-card); color:var(--tfk-primary-hover); padding:6px 10px; font-weight:800; cursor:pointer; }
  .tfk-clear-job-filters:focus-visible { outline:2px solid var(--tfk-primary-hover); outline-offset:2px; }
  .tfk-settings { border-top:1px solid color-mix(in srgb, var(--tfk-primary) 14%, transparent); padding-top:15px; display:grid; grid-template-columns:1.4fr repeat(3,minmax(100px,1fr)); gap:9px; align-items:end; }.tfk-settings > div { display:flex; gap:8px; align-items:start; }.tfk-settings > div div { display:grid; }.tfk-settings > div span,.tfk-settings label { color:#587067; font-size:11px; }.tfk-settings label { display:grid; gap:4px; }.tfk-settings button { grid-column:4; }
  .spin { animation:tfk-ops-spin 1s linear infinite; } @keyframes tfk-ops-spin { to { transform:rotate(360deg); } }
  .sr-only { position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0; }
  .tfk-ops[data-view="dashboard"] :is(.tfk-accounting-exports,.tfk-ops-toolbar,.tfk-saved-views,.tfk-bulk-bar,.tfk-ops-layout,.tfk-ops-state,.tfk-settings),
  .tfk-ops[data-view="analytics"] :is(.tfk-ops-toolbar,.tfk-saved-views,.tfk-bulk-bar,.tfk-ops-layout,.tfk-ops-state,.tfk-settings),
  .tfk-ops[data-view="jobs"] :is(.tfk-accounting-exports,.tfk-settings),
  .tfk-ops[data-view="settings"] :is(.tfk-ops-head,.tfk-ops-metrics,.tfk-accounting-exports,.tfk-ops-toolbar,.tfk-saved-views,.tfk-bulk-bar,.tfk-ops-layout,.tfk-ops-state) { display:none!important; }
  .tfk-ops[data-view="settings"] { padding:18px; }
  .tfk-active-work { display:grid;gap:10px;margin:14px 0;border:1px solid var(--tfk-border);border-radius:12px;background:var(--tfk-panel);padding:14px; }
  .tfk-active-work-head,.tfk-lane-title { display:grid;gap:4px; }
  .tfk-active-work-head>span,.tfk-lane-title>span { color:var(--tfk-primary);font-size:10px;font-weight:900;letter-spacing:.09em;text-transform:uppercase; }
  .tfk-active-work-head h3,.tfk-lane-title h4 { margin:0;color:var(--tfk-navy);font-size:17px;line-height:1.2; }
  .tfk-active-work-head small,.tfk-lane-title small,.tfk-job-stage-facts small { color:var(--tfk-muted-foreground);font-size:12px;line-height:1.45; }
  .tfk-active-work-grid { display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:start; }
  .tfk-active-work-grid>section>button,.tfk-job-lane>section>button{display:flex;align-items:center;gap:8px;width:100%;min-height:44px;text-align:left;padding:10px 12px;border:1px solid var(--tfk-border-strong);border-radius:8px;background:var(--tfk-panel);color:var(--tfk-foreground);font-weight:750;cursor:pointer;}
  .tfk-job-stage-bar { margin:12px 0;display:grid;gap:9px;border:1px solid var(--tfk-border-strong);border-left:4px solid var(--tfk-primary);border-radius:9px;padding:12px;background:var(--tfk-panel); }
  .tfk-job-stage-facts { display:flex;gap:8px;align-items:center;flex-wrap:wrap; }.tfk-job-stage-facts>strong { background:var(--tfk-primary-soft);color:var(--tfk-primary-hover);border-radius:6px;padding:5px 8px;text-transform:capitalize; }
  .tfk-job-stage-links { display:flex;gap:6px;flex-wrap:wrap; }.tfk-job-stage-links a { display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:8px 11px;border:1px solid var(--tfk-border);border-radius:7px;text-decoration:none;color:var(--tfk-navy);font-weight:750;font-size:12px; }.tfk-job-stage-links .tfk-stage-primary { background:var(--tfk-primary);color:var(--tfk-primary-foreground);border-color:var(--tfk-primary); }
  .tfk-job-lane { display:grid;gap:10px;margin:12px 0;border:1px solid var(--tfk-border);border-radius:10px;background:var(--tfk-panel);padding:13px;min-width:0;scroll-margin-top:16px; }.tfk-job-lane>section { min-width:0; }
  @media(max-width:700px){.tfk-active-work-grid{grid-template-columns:1fr}.tfk-job-stage-links{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.tfk-job-stage-links a{text-align:center}.tfk-job-lane{padding:10px}.tfk-job-stage-bar{padding:10px}}
  .tfk-dashboard-refresh { margin-block: 12px; }
  .tfk-dashboard-refresh button { display:inline-flex; align-items:center; gap:6px; min-height:44px; padding:8px 12px; cursor:pointer; }
  .tfk-ops[data-view="dashboard"] { border:0; padding:0; background:transparent; }
  @media(max-width:960px){.tfk-ops-metrics{grid-template-columns:repeat(3,1fr)}.tfk-settings{grid-template-columns:repeat(2,1fr)}.tfk-settings>div{grid-column:1/-1}.tfk-settings button{grid-column:auto}}
  @media(max-width:700px){.tfk-ops-head{display:grid}.tfk-ops-toolbar,.tfk-ops-layout,.tfk-bulk-bar{grid-template-columns:1fr}.tfk-saved-views form{grid-template-columns:auto minmax(0,1fr)}.tfk-saved-views form button{grid-column:1/-1}.tfk-ops-layout aside{display:flex;overflow:auto}.tfk-job-choice{min-width:220px}.tfk-ops-layout aside button{min-width:190px}.tfk-task-title{display:grid}.tfk-task-form,.tfk-editor-grid,.tfk-editor-grid.task{grid-template-columns:1fr}.tfk-task{grid-template-columns:auto minmax(0,1fr)}.tfk-task>.tfk-record-actions{grid-column:1/-1}.tfk-settings{grid-template-columns:1fr}.tfk-ops-metrics{grid-template-columns:repeat(2,1fr)}.tfk-workday-slot{min-height:0}.tfk-workday-loading{min-height:180px}}
`;
