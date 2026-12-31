'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import CoreSuiteSection from './CoreSuiteSection';
import TechDeckDispatchDesk from './TechDeckDispatchDesk';
import TechDeckWorkLog from './TechDeckWorkLog';
import TechDeckWorkEvidence from './TechDeckWorkEvidence';
import TechDeckResolutionReview from './TechDeckResolutionReview';
import TechDeckRecurrence from './TechDeckRecurrence';
import TechDeckPriorityReview from './TechDeckPriorityReview';
import TechDeckFollowupDesk from './TechDeckFollowupDesk';
import TechDeckTicketRunbooks from './TechDeckTicketRunbooks';
import {
  AlertTriangle,
  Archive,
  CalendarClock,
  CheckCircle2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  TicketCheck,
  UserCheck,
  UserMinus,
} from 'lucide-react';
import {
  moduleShellApi, getActiveTenantId,
  type TechDeckTicket,
  type TechDeckTicketPriority,
  type TechDeckTicketStatus,
} from '@/lib/auth';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';

interface TechDeckTicketQueueProps {
  tenantKey: string;
  currentUserId: string;
  canWriteTickets: boolean;
  canManageTickets: boolean;
  canDispatchTickets?:boolean;
  recordId?: string;
}

type AssignmentFilter = 'all' | 'mine' | 'unassigned';
type QueueFocus = 'all' | 'mine' | 'overdue' | 'critical' | 'unassigned' | 'waiting';

const QUEUE_FOCUS: Array<{ key: QueueFocus; label: string }> = [
  { key: 'all', label: 'All tickets' }, { key: 'mine', label: 'My active tickets' }, { key: 'overdue', label: 'Overdue' },
  { key: 'critical', label: 'Critical' }, { key: 'unassigned', label: 'Unassigned' },
  { key: 'waiting', label: 'Waiting on client' },
];

const PRIORITY_OPTIONS: Array<{ value: TechDeckTicketPriority; label: string }> = [
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

const STATUS_OPTIONS: Array<{ value: TechDeckTicketStatus; label: string }> = [
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'waiting_on_client', label: 'Waiting on client' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'closed', label: 'Closed' },
];

const initialForm = {
  title: '',
  description: '',
  priority: 'medium' as TechDeckTicketPriority,
  responseDeadline: '',
  resolutionDeadline: '',
  assignToMe: true,
};

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    if ('error' in error && typeof error.error === 'string') return error.error;
    if ('message' in error && typeof error.message === 'string') return error.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function toIso(value: string): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function formatDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Unknown time';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: parsed.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
    hour: 'numeric',
    minute: '2-digit',
  }).format(parsed);
}

function statusLabel(status: TechDeckTicketStatus): string {
  return STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
}

function priorityLabel(priority: TechDeckTicketPriority): string {
  return PRIORITY_OPTIONS.find((option) => option.value === priority)?.label ?? priority;
}

function routeTicketId(): string {
  if (typeof window === 'undefined') return '';
  return window.location.pathname.match(/\/(?:m\/)?tickets\/([a-z0-9-]+)\/?$/)?.[1] ?? '';
}

function activeTicket(ticket: TechDeckTicket): boolean {
  return ticket.status !== 'resolved' && ticket.status !== 'closed';
}

function ticketDeadline(ticket: TechDeckTicket, now: number): { label: string; value: string; overdue: boolean } | null {
  if (!activeTicket(ticket)) return null;
  const response = ticket.responseDeadline ? Date.parse(ticket.responseDeadline) : NaN;
  const resolution = ticket.resolutionDeadline ? Date.parse(ticket.resolutionDeadline) : NaN;
  if (!ticket.respondedAt && ticket.responseDeadline && Number.isFinite(response)) {
    return {
      label: 'Respond by',
      value: ticket.responseDeadline,
      overdue: response < now,
    };
  }

  if (ticket.resolutionDeadline && Number.isFinite(resolution)) {
    return {
      label: 'Resolve by',
      value: ticket.resolutionDeadline,
      overdue: resolution < now,
    };
  }

  return null;
}

export default function TechDeckTicketQueue({
  tenantKey,
  currentUserId,
  canWriteTickets,
  canManageTickets,
  canDispatchTickets=false,
  recordId,
}: TechDeckTicketQueueProps) {
  const [tickets, setTickets] = useState<TechDeckTicket[]>([]);
  const [workLogRequest,setWorkLogRequest]=useState<{ticketId:string;version:number;requestId:string;tenant:string;actor:string}>(),[workLogBlocked,setWorkLogBlocked]=useState(false);
  const [followupRequest,setFollowupRequest]=useState<{ticketId:string;version:number;requestId:string;tenant:string;actor:string}>(),[followupBlocked,setFollowupBlocked]=useState(false);
  const [runbookRequest,setRunbookRequest]=useState<{ticketId:string;version:number;requestId:string;tenant:string;actor:string}>(),[runbookBlocked,setRunbookBlocked]=useState(false);
  const [resolutionBlocked,setResolutionBlocked]=useState(false);
  const [dispatchRequest,setDispatchRequest]=useState<{ticketId:string;version:number;assignee:string|null;requestId:string;tenant:string;actor:string}>(),[dispatchBlocked,setDispatchBlocked]=useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ ticketId?: string; message: string } | null>(null);
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [search, setSearch] = useState('');
  const [serverSearch,setServerSearch]=useState('');
  const activeMutation=useRef(false);
  const renderedScope=useRef('');renderedScope.current=tenantKey+':'+currentUserId;
  useEffect(()=>{const t=window.setTimeout(()=>setServerSearch(search.trim().slice(0,100)),250);return()=>window.clearTimeout(t);},[search]);
  const [statusFilter, setStatusFilter] = useState<TechDeckTicketStatus | 'all'>('all');
  const [priorityFilter, setPriorityFilter] = useState<TechDeckTicketPriority | 'all'>('all');
  const [assignmentFilter, setAssignmentFilter] = useState<AssignmentFilter>('all');
  const [queueFocus, setQueueFocus] = useState<QueueFocus>('all');
  const [now, setNow] = useState(Date.now);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const composeRef=useRef<HTMLDetailsElement>(null);
  const queueRef=useRef<HTMLDivElement>(null);
  const workDesksRef=useRef<HTMLElement>(null);
  function focusDesk(target:HTMLElement|null){if(!target)return;target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'});}
  function openComposer(){if(composeRef.current)composeRef.current.open=true;titleInputRef.current?.focus();}
  const requestedTicketId = recordId ?? routeTicketId();

  useEffect(()=>{setTickets([]);setActionError(null);setForm(initialForm);setUpdatingId(null);setSubmitting(false);},[tenantKey,currentUserId]);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    Promise.all([
      moduleShellApi.techdeck.list({...(serverSearch?{search:serverSearch}:{}),...(statusFilter!=='all'?{status:statusFilter}:{}),...(priorityFilter!=='all'?{priority:priorityFilter}:{}),...(assignmentFilter!=='all'?{assignment:assignmentFilter}:{})}),
      requestedTicketId
        ? moduleShellApi.techdeck.get(requestedTicketId).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([response, requested]) => {
        if (cancelled||getActiveTenantId()!==tenantKey) return;
        const listed = Array.isArray(response?.tickets) ? response.tickets.filter(t=>t.tenantId===tenantKey) : [];
        const exact = requestedTicketId && requested?.id === requestedTicketId && requested.tenantId === tenantKey &&
          typeof requested.title === 'string' && Number.isSafeInteger(requested.version) && Number.isSafeInteger(requested.number)
          ? requested : null;
        // An exact deep link is independent of the list. A failed or wrong
        // detail must remove even a matching stale list row; other tickets
        // remain usable instead of failing the entire queue.
        const other = requestedTicketId ? listed.filter(ticket=>ticket.id!==requestedTicketId) : listed;
        setTickets(exact ? [exact, ...other] : other);
      })
      .catch((requestError) => {
        if (!cancelled && getActiveTenantId()===tenantKey) {
          if (requestedTicketId) setTickets(previous => previous.filter(ticket=>ticket.id!==requestedTicketId));
          setLoadError(errorMessage(requestError, 'Could not load the technician ticket queue.'));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [reloadVersion, requestedTicketId, tenantKey,currentUserId,serverSearch,statusFilter,priorityFilter,assignmentFilter]);

  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  const lanes = useMemo(() => {
    const active = tickets.filter(activeTicket);
    return {
      all: tickets,
      mine: active.filter(ticket=>ticket.assignedToUserId===currentUserId),
      overdue: active.filter(ticket => ticketDeadline(ticket, now)?.overdue)
        .sort((a, b) => Date.parse(ticketDeadline(a, now)!.value) - Date.parse(ticketDeadline(b, now)!.value) || a.number - b.number),
      critical: active.filter(ticket => ticket.priority === 'critical'),
      unassigned: active.filter(ticket => ticket.assignedToUserId === null),
      waiting: active.filter(ticket => ticket.status === 'waiting_on_client'),
    };
  }, [tickets, now,currentUserId]);

  const visibleTickets = useMemo(() => {
    const needle = search.trim().toLowerCase().replace(/^#(?=\d+$)/,'');
    return lanes[queueFocus].filter((ticket) => {
      if (statusFilter !== 'all' && ticket.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && ticket.priority !== priorityFilter) return false;
      if (assignmentFilter === 'mine' && ticket.assignedToUserId !== currentUserId) return false;
      if (assignmentFilter === 'unassigned' && ticket.assignedToUserId !== null) return false;
      if (!needle) return true;
      return [String(ticket.number), ticket.title, ticket.description]
        .some((value) => value?.toLowerCase().includes(needle));
    });
  }, [assignmentFilter, currentUserId, lanes, priorityFilter, queueFocus, search, statusFilter]);

  const metrics = useMemo(() => ({
    active: tickets.filter((ticket) => !['resolved', 'closed'].includes(ticket.status)).length,
    critical: tickets.filter((ticket) => ticket.priority === 'critical' && !['resolved', 'closed'].includes(ticket.status)).length,
    mine: tickets.filter((ticket) => ticket.assignedToUserId === currentUserId && !['resolved', 'closed'].includes(ticket.status)).length,
    overdue: lanes.overdue.length,
  }), [currentUserId, lanes.overdue.length, tickets]);
  const requestedTicket = requestedTicketId
    ? tickets.find((ticket) => ticket.id === requestedTicketId)
    : undefined;
  const trainingTicket = requestedTicketId
    ? requestedTicket && ['resolved', 'closed'].includes(requestedTicket.status) ? requestedTicket : undefined
    : tickets.find(ticket => ['resolved', 'closed'].includes(ticket.status));

  function clearFilters() {
    setSearch('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setAssignmentFilter('all');
    setQueueFocus('all');
  }

  async function createTicket(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWriteTickets || submitting || !form.title.trim() || activeMutation.current || getActiveTenantId()!==tenantKey) return;
    const scope=tenantKey+':'+currentUserId;
    activeMutation.current=true;

    const responseDeadline = toIso(form.responseDeadline);
    const resolutionDeadline = toIso(form.resolutionDeadline);
    if (responseDeadline && resolutionDeadline && new Date(responseDeadline) > new Date(resolutionDeadline)) {
      setActionError({ message: 'The response deadline must be before the resolution deadline.' });
      activeMutation.current=false;return;
    }

    setSubmitting(true);
    setActionError(null);
    try {
      const created = await moduleShellApi.techdeck.create({
        title: form.title,
        description: form.description,
        priority: form.priority,
        assignedToUserId: form.assignToMe ? currentUserId : null,
        responseDeadline,
        resolutionDeadline,
      });
      if(renderedScope.current!==scope||getActiveTenantId()!==tenantKey)return;
      if(created.tenantId!==tenantKey||!created.id||created.status!=='open')throw Error('Created ticket could not be verified. Refresh before trying again.');
      setTickets((current) => [created, ...current]);
      setForm(initialForm);setReloadVersion(v=>v+1);
    } catch (requestError) {
      if(renderedScope.current===scope&&getActiveTenantId()===tenantKey)setActionError({ message: errorMessage(requestError, 'Could not create the ticket. Refresh before retrying.') });
    } finally {
      activeMutation.current=false;if(renderedScope.current===scope)setSubmitting(false);
    }
  }

  async function exactMutation(ticket:TechDeckTicket,fields:Partial<Pick<TechDeckTicket,'status'|'priority'|'assignedToUserId'>>,archive=false){
    if(!canWriteTickets||archive&&!canManageTickets||activeMutation.current||resolutionBlocked||ticket.tenantId!==tenantKey||getActiveTenantId()!==tenantKey)return;
    if(!Number.isInteger(ticket.version)||ticket.version<1)return;
    const scope=tenantKey+':'+currentUserId;
    activeMutation.current=true;setUpdatingId(ticket.id);setActionError(null);
    try{
      const path='/api/modules/techdeck/tickets/'+encodeURIComponent(ticket.id)+(archive?'?expectedVersion='+ticket.version:'status'in fields?'/status':'');
      const response=await fetch(path,{method:archive?'DELETE':'PATCH',credentials:'include',cache:'no-store',redirect:'error',
        headers:{'X-Tenant-Id':tenantKey,'Content-Type':'application/json'},...(!archive?{body:JSON.stringify({...fields,expectedVersion:ticket.version})}:{})});
      const saved=await response.json();
      if(!response.ok)throw Error(typeof saved?.error==='string'?saved.error:'Ticket change could not be verified.');
      if(renderedScope.current!==scope||getActiveTenantId()!==tenantKey)return;
      if(archive){if(saved?.ok!==true)throw Error('Archive response was not verified. Refresh the queue.');setTickets(rows=>rows.filter(r=>r.id!==ticket.id));}
      else {
        if(saved?.tenantId!==tenantKey||saved?.id!==ticket.id||saved.version!==ticket.version+1||Object.entries(fields).some(([k,v])=>saved[k]!==v))throw Error('Exact saved ticket revision did not match. Refresh the queue.');
        setTickets(rows=>rows.map(r=>r.id===ticket.id&&r.version<=saved.version?saved:r));
      }
      // Re-read current server filters and SLA/assignment state, not stale queue data.
      setReloadVersion(v=>v+1);
    }catch(e){if(renderedScope.current===scope&&getActiveTenantId()===tenantKey){setActionError({ticketId:ticket.id,message:errorMessage(e,'Ticket change could not be verified. Refresh before retrying.')});setReloadVersion(v=>v+1);}}
    finally{activeMutation.current=false;if(renderedScope.current===scope)setUpdatingId(null);}
  }
  async function updateStatus(ticket:TechDeckTicket,status:TechDeckTicketStatus){
    if(ticket.status===status)return;
    if((status==='closed'||status==='resolved'||['resolved','closed'].includes(ticket.status))&&!window.confirm('Change ticket #'+ticket.number+' from '+ticket.status.replaceAll('_',' ')+' to '+status.replaceAll('_',' ')+'? Only record the actual work outcome.'))return;
    await exactMutation(ticket,{status});
  }
  async function updatePriority(ticket:TechDeckTicket,priority:TechDeckTicketPriority){
    if(ticket.priority!==priority)await exactMutation(ticket,{priority});
  }
  async function updateAssignment(ticket:TechDeckTicket){
    await exactMutation(ticket,{assignedToUserId:ticket.assignedToUserId===currentUserId?null:currentUserId});
  }
  async function archiveTicket(ticket:TechDeckTicket){
    if(!canManageTickets||!window.confirm('Archive TechDeck ticket #'+ticket.number+': '+ticket.title+'?'))return;
    await exactMutation(ticket,{},true);
  }

  return (
    <section id="techdeck-tickets" className="techdeck-panel techdeck-ticket-queue" data-testid="techdeck-ticket-queue">
      <style>{ticketQueueCss}</style>

      <div className="techdeck-ticket-heading">
        <div>
          <div className="techdeck-ticket-eyebrow">TECHDECK / TECHNICIAN WORKBENCH</div>
          <h2>Technician Ticket Queue</h2>
          <small>Queue counts reflect the current scoped result (up to 100). Search and filters query the organization, including older tickets.</small>
          <p>
            Work the exact ticket first: triage, confirm ownership, record the work, and review the resolution. Native follow-ups and runbooks remain attached to their current ticket.
          </p>
        </div>
        <div className="techdeck-ticket-metrics" aria-label="Ticket queue summary">
          <Metric label="Active" value={loading||loadError?'—':String(metrics.active)} />
          <Metric label="Critical" value={loading||loadError?'—':String(metrics.critical)} />
          <Metric label="Assigned to me" value={loading||loadError?'—':String(metrics.mine)} />
          <Metric label="Overdue" value={loading||loadError?'—':String(metrics.overdue)} />
        </div>
      </div>

      <div className="techdeck-workbench-shortcuts" role="group" aria-label="Technician workbench shortcuts">
        <button type="button" className="techdeck-workbench-primary" disabled={loading||!!loadError} onClick={()=>focusDesk(queueRef.current)}>Go to ticket list</button>
        {canWriteTickets&&<button type="button" onClick={openComposer}>Create technician ticket</button>}
        {(canWriteTickets||canDispatchTickets)&&<button type="button" onClick={()=>focusDesk(workDesksRef.current)}>Go to native work desks</button>}
        <button type="button" disabled={loading} onClick={()=>setReloadVersion(v=>v+1)}><RefreshCw size={16} aria-hidden="true"/> Refresh ticket queue</button>
      </div>
      {!canWriteTickets && (
        <div className="techdeck-ticket-read-only" role="status" data-testid="techdeck-ticket-read-only">
          <ShieldCheck size={17} aria-hidden="true" />
          <div><strong>Read-only ticket queue</strong><span>You can search and review service work. Ask an organization administrator to change your TechDeck access before opening, assigning, prioritizing, or updating tickets.</span></div>
        </div>
      )}

      {requestedTicketId && !loading && (
        <div className="techdeck-ticket-route-context" data-testid="techdeck-ticket-route-context" data-found={Boolean(requestedTicket)&&!loadError}>
          {requestedTicket&&!loadError
            ? <><CheckCircle2 size={17} aria-hidden="true" /><span>Opened ticket: <strong>#{requestedTicket.number} {requestedTicket.title}</strong></span>{!visibleTickets.some(ticket=>ticket.id===requestedTicket.id)&&<button type="button" onClick={clearFilters}>Show opened ticket</button>}</>
            : <><AlertTriangle size={17} aria-hidden="true" /><span>The requested ticket is not available for this organization. Other tickets below are separate records.</span><button type="button" onClick={() => setReloadVersion(v=>v+1)}>Retry exact ticket</button></>}
        </div>
      )}

      {loadError && (
        <div className="techdeck-ticket-error" role="alert" data-testid="techdeck-ticket-error">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>Ticket queue unavailable</strong>
            <span>{loadError}</span>
          </div>
          <button type="button" onClick={() => setReloadVersion((current) => current + 1)}>
            <RefreshCw size={15} aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {canWriteTickets && <details ref={composeRef} className="techdeck-ticket-compose">
        <summary><Plus size={17} aria-hidden="true" /> New ticket</summary>
        <form className="techdeck-ticket-form" onSubmit={createTicket} data-testid="techdeck-ticket-create-form">
        <div className="techdeck-ticket-form-title">
          <Plus size={17} aria-hidden="true" />
          <strong>Open a technician ticket</strong>
          <span>Describe the issue and choose its priority. Add response targets when needed.</span>
        </div>

        {actionError && !actionError.ticketId && (
          <div className="techdeck-ticket-inline-error" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            {actionError.message}
          </div>
        )}

        <label className="techdeck-ticket-form-wide">
          <span>Title *</span>
          <input
            ref={titleInputRef}
            required
            maxLength={180}
            value={form.title}
            onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
            placeholder="Workstation offline after security update"
            data-testid="techdeck-ticket-title"
          />
        </label>
        <label>
          <span>Priority</span>
          <select
            value={form.priority}
            onChange={(event) => setForm((current) => ({
              ...current,
              priority: event.target.value as TechDeckTicketPriority,
            }))}
          >
            {PRIORITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <CoreSuiteSection title="Response targets (optional)" description="Set deadlines for the initial response and resolution.">
        <label>
          <span>Response deadline</span>
          <input
            type="datetime-local"
            value={form.responseDeadline}
            onChange={(event) => setForm((current) => ({ ...current, responseDeadline: event.target.value }))}
          />
        </label>
        <label>
          <span>Resolution deadline</span>
          <input
            type="datetime-local"
            value={form.resolutionDeadline}
            onChange={(event) => setForm((current) => ({ ...current, resolutionDeadline: event.target.value }))}
          />
        </label>
        </CoreSuiteSection>
        <label className="techdeck-ticket-form-wide">
          <span>Description</span>
          <textarea
            maxLength={6000}
            rows={3}
            value={form.description}
            onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}
            placeholder="Symptoms, impact, troubleshooting already completed, and the next useful action."
          />
        </label>
        <label className="techdeck-ticket-self-assign">
          <input
            type="checkbox"
            checked={form.assignToMe}
            onChange={(event) => setForm((current) => ({ ...current, assignToMe: event.target.checked }))}
          />
          <span>Assign this ticket to me</span>
        </label>
        <div className="techdeck-ticket-form-action">
          <button type="submit" disabled={submitting || !form.title.trim()} data-testid="techdeck-ticket-create">
            <Plus size={16} aria-hidden="true" />
            {submitting ? 'Opening ticket…' : 'Open ticket'}
          </button>
        </div>
        </form>
      </details>}


      {!loading && !loadError && <div className="techdeck-queue-focus" aria-label="Ticket triage lanes" role="group">
        {QUEUE_FOCUS.map(({ key, label }) =>
          <button key={key} type="button" aria-pressed={queueFocus === key} onClick={() => {
            clearFilters();
            setQueueFocus(key);
          }}><span>{label}</span><strong>{lanes[key].length}</strong></button>)}
      </div>}

      {!loading && !loadError && tickets.length >= 100 && <p className="techdeck-queue-coverage">Triage counts cover the newest 100 queue records and any ticket opened by direct link.</p>}
      <div ref={queueRef} tabIndex={-1} className="techdeck-ticket-toolbar" aria-label="Ticket filters">
        <label className="techdeck-ticket-search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Search tickets</span>
          <input
            value={search}
            maxLength={100}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search all organization tickets by number, title, or description"
            data-testid="techdeck-ticket-search"
          />
        </label>
        <label>
          <span className="sr-only">Filter tickets by status</span>
          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as TechDeckTicketStatus | 'all')}
          >
            <option value="all">All statuses</option>
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label>
          <span className="sr-only">Filter tickets by priority</span>
          <select
            value={priorityFilter}
            onChange={(event) => setPriorityFilter(event.target.value as TechDeckTicketPriority | 'all')}
          >
            <option value="all">All priorities</option>
            {PRIORITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label>
          <span className="sr-only">Filter tickets by assignment</span>
          <select
            value={assignmentFilter}
            onChange={(event) => setAssignmentFilter(event.target.value as AssignmentFilter)}
          >
            <option value="all">All assignments</option>
            <option value="mine">Assigned to me</option>
            <option value="unassigned">Unassigned</option>
          </select>
        </label>
      </div>

      {loading ? (
        <div className="techdeck-ticket-list" aria-busy="true" data-testid="techdeck-ticket-loading">
          {[1, 2, 3].map((item) => (
            <div className="techdeck-ticket-skeleton" key={item} aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          ))}
          <span className="sr-only">Loading service tickets…</span>
        </div>
      ) : !loadError && visibleTickets.length === 0 ? (
        <div className="techdeck-ticket-empty" data-testid="techdeck-ticket-empty">
          <TicketCheck size={22} aria-hidden="true" />
          <div>
            <strong>{tickets.length === 0 ? 'No technician tickets yet' : 'No tickets match this view'}</strong>
            <span>
              {tickets.length === 0
                ? 'Open the first organization ticket and assign clear ownership.'
                : 'Clear the current search and filters to restore the full queue.'}
            </span>
          </div>
          {(canWriteTickets || tickets.length > 0) && <button
            type="button"
            onClick={() => {
              if (tickets.length === 0 && canWriteTickets) openComposer();
              else clearFilters();
            }}
          >
            {tickets.length === 0 ? 'Create first ticket' : 'Clear filters'}
          </button>}
        </div>
      ) : !loadError ? (
        <div className="techdeck-ticket-list" data-testid="techdeck-ticket-list">
          {visibleTickets.map((ticket) => {
            const deadline = ticketDeadline(ticket, now);
            const isMine = ticket.assignedToUserId === currentUserId;
            const assignmentOwnedByAnother = ticket.assignedToUserId !== null && !isMine;
            const canChangeAssignment = !assignmentOwnedByAnother || canManageTickets;
            const isUpdating = updatingId === ticket.id;
            return (
              <article className="techdeck-ticket-card" key={ticket.id} data-testid={`techdeck-ticket-${ticket.id}`} data-active={ticket.id === requestedTicketId} data-priority={ticket.priority} data-overdue={Boolean(deadline?.overdue)}>
                <div className="techdeck-ticket-card-main">
                  <div className="techdeck-ticket-card-flags">
                    <span className={`techdeck-ticket-priority techdeck-ticket-priority-${ticket.priority}`}>
                      {priorityLabel(ticket.priority)}
                    </span>
                    <span className={`techdeck-ticket-status-pill techdeck-ticket-status-${ticket.status}`}>
                      {statusLabel(ticket.status)}
                    </span>
                  </div>
                  <h3><span>#{ticket.number}</span> {ticket.title}</h3>
                  <p>{ticket.description || 'No diagnostic notes have been added.'}</p>
                  <div className="techdeck-ticket-context">
                    <span>
                      {isMine ? <UserCheck size={14} aria-hidden="true" /> : <UserMinus size={14} aria-hidden="true" />}
                      {isMine ? 'Assigned to you' : ticket.assignedToUserId ? 'Assigned to another technician' : 'Unassigned'}
                    </span>
                    <span>
                      <CalendarClock size={14} aria-hidden="true" />
                      Opened {formatDate(ticket.createdAt)}
                    </span>
                    {deadline ? (
                      <span className={deadline.overdue ? 'techdeck-ticket-overdue' : undefined}>
                        <CalendarClock size={14} aria-hidden="true" />
                        {deadline.overdue && 'Overdue · '}{deadline.label} {formatDate(deadline.value)}
                      </span>
                    ) : (
                      <span>
                        <CheckCircle2 size={14} aria-hidden="true" />
                        {ticket.status === 'resolved' || ticket.status === 'closed' ? 'No active deadline for completed ticket' : 'No active SLA deadline'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="techdeck-ticket-card-controls">
                  <label>
                    <span>Status</span>
                    <select
                      value={ticket.status}
                      disabled={!canWriteTickets || Boolean(updatingId)||resolutionBlocked}
                      onChange={(event) => updateStatus(ticket, event.target.value as TechDeckTicketStatus)}
                      data-testid={`techdeck-ticket-status-${ticket.id}`}
                    >
                      {STATUS_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Priority</span>
                    <select
                      value={ticket.priority}
                      disabled={!canWriteTickets || Boolean(updatingId)||resolutionBlocked}
                      onChange={(event) => updatePriority(ticket, event.target.value as TechDeckTicketPriority)}
                      data-testid={`techdeck-ticket-priority-${ticket.id}`}
                    >
                      {PRIORITY_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={!canWriteTickets || Boolean(updatingId) || !canChangeAssignment||resolutionBlocked}
                    onClick={() => updateAssignment(ticket)}
                    data-testid={`techdeck-ticket-assignment-${ticket.id}`}
                  >
                    {isMine ? <UserMinus size={15} aria-hidden="true" /> : <UserCheck size={15} aria-hidden="true" />}
                    {isUpdating
                      ? 'Updating…'
                      : isMine
                        ? 'Unassign me'
                        : !canWriteTickets
                          ? 'Read only'
                          : assignmentOwnedByAnother && !canManageTickets
                          ? 'Assigned'
                          : 'Assign to me'}
                  </button>
                  {canManageTickets && (
                    <button
                      type="button"
                      className="techdeck-ticket-archive"
                      disabled={Boolean(updatingId)||resolutionBlocked}
                      onClick={() => archiveTicket(ticket)}
                      data-testid={`techdeck-ticket-archive-${ticket.id}`}
                    >
                      <Archive size={15} aria-hidden="true" />
                      {isUpdating ? 'Working…' : 'Archive'}
                    </button>
                  )}
                </div>

                {(canDispatchTickets&&activeTicket(ticket)||canWriteTickets&&isMine&&activeTicket(ticket))&&<div className="techdeck-ticket-work-actions" role="group" aria-label={'Native work actions for ticket '+ticket.number}>
                  <strong>Next work actions</strong>
                {canDispatchTickets&&activeTicket(ticket)&&<button type="button" disabled={followupBlocked||workLogBlocked||runbookBlocked||dispatchBlocked||resolutionBlocked||Boolean(updatingId)} style={{minHeight:44}} onClick={()=>setDispatchRequest({ticketId:ticket.id,version:ticket.version,assignee:ticket.assignedToUserId,requestId:crypto.randomUUID(),tenant:tenantKey,actor:currentUserId})}>Review technician dispatch on #{ticket.number}</button>}
                {canWriteTickets&&isMine&&activeTicket(ticket)&&<button type="button" disabled={followupBlocked||workLogBlocked||runbookBlocked||dispatchBlocked||resolutionBlocked||Boolean(updatingId)} style={{minHeight:44}} onClick={()=>setRunbookRequest({ticketId:ticket.id,version:ticket.version,requestId:crypto.randomUUID(),tenant:tenantKey,actor:currentUserId})}>Use reviewed runbook on #{ticket.number}</button>}
                {canWriteTickets&&isMine&&activeTicket(ticket)&&<button type="button" disabled={followupBlocked||workLogBlocked||runbookBlocked||dispatchBlocked||resolutionBlocked||Boolean(updatingId)} style={{minHeight:44}} onClick={()=>setFollowupRequest({ticketId:ticket.id,version:ticket.version,requestId:crypto.randomUUID(),tenant:tenantKey,actor:currentUserId})}>Plan follow-up on #{ticket.number}</button>}
                {canWriteTickets&&isMine&&activeTicket(ticket)&&<button type='button' disabled={workLogBlocked||followupBlocked||runbookBlocked||dispatchBlocked||resolutionBlocked||Boolean(updatingId)} style={{minHeight:44}} onClick={()=>setWorkLogRequest({ticketId:ticket.id,version:ticket.version,requestId:crypto.randomUUID(),tenant:tenantKey,actor:currentUserId})}>Log actual work on #{ticket.number}</button>}
                </div>}
                {canWriteTickets&&(isMine||canDispatchTickets)&&<div className="techdeck-ticket-review-area" aria-label={'Evidence and review for ticket '+ticket.number}>
                {canWriteTickets&&isMine&&['open','in_progress','waiting_on_client'].includes(ticket.status)&&<TechDeckPriorityReview key={'priority-review:'+tenantKey+':'+currentUserId+':'+ticket.id+':'+ticket.version} tenant={tenantKey} actor={currentUserId} ticket={ticket} disabled={Boolean(updatingId)||resolutionBlocked} onSaved={()=>setReloadVersion(v=>v+1)}/>}
                {canWriteTickets&&(isMine||canDispatchTickets)&&<TechDeckWorkEvidence key={"work-evidence:"+tenantKey+":"+currentUserId+":"+ticket.id+":"+ticket.version} tenant={tenantKey} actor={currentUserId} ticket={ticket} disabled={resolutionBlocked||workLogBlocked||followupBlocked||runbookBlocked||dispatchBlocked||Boolean(updatingId)} onBlocked={setResolutionBlocked} onSaved={()=>setReloadVersion(v=>v+1)}/>}
                {canWriteTickets&&canDispatchTickets&&<TechDeckResolutionReview key={'resolution-review:'+tenantKey+':'+currentUserId+':'+ticket.id+':'+ticket.version} tenant={tenantKey} actor={currentUserId} ticket={ticket} disabled={resolutionBlocked||workLogBlocked||followupBlocked||runbookBlocked||dispatchBlocked||Boolean(updatingId)} onBlocked={setResolutionBlocked} onSaved={()=>setReloadVersion(v=>v+1)}/>}
                {canWriteTickets&&isMine&&ticket.status==='resolved'&&ticket.resolvedAt&&<TechDeckRecurrence key={tenantKey+':'+currentUserId+':'+ticket.id} tenant={tenantKey} actor={currentUserId} ticket={ticket} onSaved={()=>setReloadVersion(v=>v+1)}/>}
                </div>}
                {actionError?.ticketId === ticket.id && (
                  <div className="techdeck-ticket-inline-error" role="alert">
                    <AlertTriangle size={16} aria-hidden="true" />
                    {actionError.message}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : null}
      {(canWriteTickets||canDispatchTickets)&&<section ref={workDesksRef} tabIndex={-1} aria-label="Native technician work desks" className="techdeck-native-desks">
        <div><strong>Native work desks</strong><p>Use the action on a ticket to open its exact work record. These forms stay mounted while navigating this queue.</p></div>
      {canDispatchTickets&&<TechDeckDispatchDesk key={tenantKey+':'+currentUserId} tenant={tenantKey} actor={currentUserId} tickets={tickets} requested={dispatchRequest} onBlocked={setDispatchBlocked} onUpdated={t=>setTickets(old=>old.map(r=>r.id===t.id?t:r))}/>}
      {canWriteTickets&&<TechDeckFollowupDesk key={tenantKey+':'+currentUserId} tenant={tenantKey} actor={currentUserId} tickets={tickets} requested={followupRequest} onBlocked={setFollowupBlocked} handoffDisabled={workLogBlocked||runbookBlocked||dispatchBlocked||resolutionBlocked||Boolean(updatingId)} onResumeWork={t=>setWorkLogRequest({ticketId:t.id,version:t.version,requestId:crypto.randomUUID(),tenant:tenantKey,actor:currentUserId})} onUpdated={t=>setTickets(old=>old.map(r=>r.id===t.id?t:r))}/>}
      {canWriteTickets&&<TechDeckTicketRunbooks key={tenantKey+':'+currentUserId+':'+requestedTicketId} tenant={tenantKey} actor={currentUserId} tickets={tickets} requestedId={requestedTicketId} requested={runbookRequest} onBlocked={setRunbookBlocked} onUpdated={t=>setTickets(old=>old.map(r=>r.id===t.id?t:r))}/>}
      {canWriteTickets&&<TechDeckWorkLog key={tenantKey+':'+currentUserId} tenant={tenantKey} actor={currentUserId} tickets={tickets} requested={workLogRequest} onBlocked={setWorkLogBlocked}/>}
      </section>}
      {!loading && !loadError && trainingTicket && (
        <div style={{ margin: '14px 0 18px' }}>
          <OutcomeWorkflowAction
            workflowKey="support.resolved_to_faultlinelab"
            aggregateId={trainingTicket.id}
            sourceVersion={trainingTicket.version}
            sourceDeepLink={`/modules/techdeck/tickets/${trainingTicket.id}`}
            sourceModuleSlug="techdeck"
            sourceType="techdeck_ticket"
            sourceKind="ticket"
            payload={{ authorApproved: true, privacyReviewed: true }}
            title="Turn this resolution into team practice"
            description={`Use the lessons from ticket #${trainingTicket.number} to start a reusable troubleshooting exercise instead of letting the fix disappear into ticket history.`}
            destinationLabel="FaultlineLab"
            actionLabel="Preview training exercise"
            confirmationText="Create an unpublished FaultlineLab draft with common identifiers masked. I have reviewed the ticket for customer-sensitive information and confirm it is appropriate for a training draft; a trainer must still complete a full privacy and technical review before publishing."
            disabled={!canManageTickets}
            disabledReason={!canManageTickets ? 'An organization administrator must approve this training draft.' : undefined}
            previewItems={[
              { label: 'Masked troubleshooting scenario', detail: 'Common email, phone, identifier, and payment-number patterns are masked in the draft' },
              { label: 'Resolution-based review material', detail: 'The recorded outcome is retained for trainer validation' },
              { label: 'Unpublished authoring draft', detail: 'No learner sees it until an author completes privacy, accuracy, and publishing review' },
            ]}
            testId="techdeck-create-training-exercise"
          />
        </div>
      )}

    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

const ticketQueueCss = `
  .techdeck-queue-coverage { margin:0 0 10px;color:#c5dcef;font-size:.8rem; }
  .techdeck-queue-focus { display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:7px;margin:0 0 12px; }
  .techdeck-queue-focus button { display:flex;align-items:center;justify-content:space-between;gap:5px;text-align:left;min-height:46px;padding:7px 10px;color:#c5dcef;background:#173445;border:1px solid #79c5e449;border-radius:9px;font:inherit;cursor:pointer; }
  .techdeck-queue-focus button[aria-pressed=true] { background:#bdedff;color:#113041;border-color:#c2f0ff; }
  .techdeck-queue-focus button:focus-visible { outline:2px solid #b5e9ff;outline-offset:2px; }
  .techdeck-queue-focus strong { font-variant-numeric:tabular-nums;white-space:nowrap; }
  @media(max-width:700px) { .techdeck-queue-focus {grid-template-columns:repeat(2,minmax(0,1fr));} }

  .techdeck-ticket-compose > summary { display:flex;align-items:center;gap:7px;width:fit-content;max-width:100%;min-height:44px;padding:0 13px;cursor:pointer;color:#dff2ff;background:#15374b;border:1px solid #65b6d18a;border-radius:8px;font:inherit;font-weight:800;list-style:none; }
  .techdeck-ticket-compose > summary::-webkit-details-marker { display:none; }
  .techdeck-ticket-compose > summary:focus-visible { outline:2px solid #b5e9ff;outline-offset:2px; }
  .techdeck-ticket-compose[open] > summary { margin-bottom:8px; }
  .techdeck-ticket-queue { padding: 18px; display: grid; gap: 16px; }
  .techdeck-ticket-heading { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 16px; padding:clamp(14px,3vw,24px);border:1px solid #375065;border-top:3px solid #38bdf8;border-radius:12px;background:linear-gradient(100deg,#07101df7,#0b1827d9),url('/app-brand/techdeck-hero.webp') center/cover; }
  .techdeck-ticket-heading h2 { margin: 4px 0 0; color: #e5eefc; font-size: clamp(23px,3vw,34px); text-wrap: balance; }
  .techdeck-ticket-heading p { margin: 6px 0 0; max-width: 720px; color: #c4d3e7; font-size: 14px; line-height: 1.5; text-wrap: pretty; }
  .techdeck-ticket-eyebrow { color: #38bdf8; font-size: 11px; font-weight: 900; text-transform: uppercase; }
  .techdeck-ticket-metrics { display: grid; grid-template-columns: repeat(4, minmax(82px, auto)); gap: 8px; }
  .techdeck-ticket-metrics > div { border: 1px solid rgba(56,189,248,.2); border-radius: 7px; padding: 9px 11px; background: #080d16; display: grid; gap: 2px; }
  .techdeck-ticket-metrics span { color: #8fa3bd; font-size: 10px; text-transform: uppercase; font-weight: 800; }
  .techdeck-ticket-metrics strong { color: #e5eefc; font-size: clamp(20px,2vw,27px); font-variant-numeric: tabular-nums; }

  .techdeck-workbench-shortcuts,.techdeck-ticket-work-actions {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr));gap:8px;min-width:0}
  .techdeck-workbench-shortcuts button,.techdeck-ticket-work-actions button {display:flex;align-items:center;justify-content:center;gap:7px;min-height:46px;padding:9px 12px;background:#163247;color:#e0f2fe;border:1px solid #467089;border-radius:8px;font:inherit;font-weight:750;white-space:normal;overflow-wrap:anywhere;cursor:pointer}
  .techdeck-workbench-shortcuts .techdeck-workbench-primary {background:#7dd3fc;color:#081722;border-color:#bae6fd;font-weight:900}
  .techdeck-workbench-shortcuts button:disabled,.techdeck-ticket-work-actions button:disabled {opacity:.55;cursor:not-allowed}
  .techdeck-workbench-shortcuts button:focus-visible,.techdeck-ticket-work-actions button:focus-visible,.techdeck-ticket-toolbar:focus-visible,.techdeck-native-desks:focus-visible {outline:2px solid #bae6fd;outline-offset:3px}
  .techdeck-ticket-work-actions {grid-column:1/-1;padding:12px;border:1px solid #29475c;border-radius:9px;background:#0e1d2b}
  .techdeck-ticket-work-actions>strong {grid-column:1/-1;color:#bae6fd;font-size:13px}
  .techdeck-ticket-review-area {grid-column:1/-1;display:grid;gap:9px;min-width:0;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr))}
  .techdeck-ticket-review-area>* {min-width:0}
  .techdeck-native-desks {scroll-margin-top:12px;display:grid;gap:10px;min-width:0;padding:14px;border:1px solid #355369;border-radius:10px;background:#0b1723}
  .techdeck-native-desks>div>strong {color:#bae6fd;font-size:17px}
  .techdeck-native-desks>div>p {font-size:13px;color:#c4d3e7;margin:5px 0 0}
  .techdeck-ticket-toolbar {scroll-margin-top:12px}
  .techdeck-ticket-error { border: 1px solid rgba(239,68,68,.38); background: rgba(127,29,29,.2); color: #fecaca; border-radius: 7px; padding: 11px 12px; display: flex; gap: 10px; align-items: center; font-size: 13px; }
  .techdeck-ticket-read-only { border: 1px solid rgba(148,163,184,.32); background: #101826; color: #cbd5e1; border-radius: 7px; padding: 11px 12px; display: flex; gap: 10px; align-items: flex-start; font-size: 13px; }
  .techdeck-ticket-read-only > svg { color: #7dd3fc; flex: none; margin-top: 1px; }
  .techdeck-ticket-read-only > div { display: grid; gap: 3px; }
  .techdeck-ticket-read-only span { color: #8fa3bd; line-height: 1.45; }
  .techdeck-ticket-route-context { border: 1px solid rgba(148,163,184,.24); background: #101826; color: #cbd5e1; border-radius: 7px; padding: 10px 12px; display: flex; gap: 9px; align-items: center; font-size: 13px; }
  .techdeck-ticket-route-context { flex-wrap: wrap; }
.techdeck-ticket-route-context > button { min-height: 44px; padding: 6px 10px; border-radius: 7px; border: 1px solid #54778a; background: #142738; color: #d6edf7; font-size: 13px; cursor: pointer; }
.techdeck-ticket-route-context[data-found=true] { border-color: rgba(56,189,248,.45); color: #bae6fd; }
  .techdeck-ticket-error > div { flex: 1; display: grid; gap: 3px; }
  .techdeck-ticket-error span { color: #fca5a5; }
  .techdeck-ticket-error button, .techdeck-ticket-empty button { border: 1px solid rgba(56,189,248,.3); background: #101826; color: #e5eefc; border-radius: 6px; padding: 8px 10px; display: inline-flex; align-items: center; justify-content: center; gap: 7px; font: inherit; font-weight: 800; cursor: pointer; }
  .techdeck-ticket-form { border: 1px solid rgba(56,189,248,.26); background: #080d16; border-radius: 8px; padding: 14px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 11px; }
  .techdeck-ticket-form-title { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; color: #e5eefc; }
  .techdeck-ticket-form-title > svg { color: #38bdf8; }
  .techdeck-ticket-form-title span { color: #8fa3bd; font-size: 12px; margin-left: auto; }
  .techdeck-ticket-form label, .techdeck-ticket-toolbar label, .techdeck-ticket-card-controls label { display: grid; gap: 5px; min-width: 0; }
  .techdeck-ticket-form label > span, .techdeck-ticket-card-controls label > span { color: #8fa3bd; font-size: 11px; font-weight: 800; }
  .techdeck-ticket-form input, .techdeck-ticket-form select, .techdeck-ticket-form textarea, .techdeck-ticket-toolbar input, .techdeck-ticket-toolbar select, .techdeck-ticket-card-controls select { width: 100%; box-sizing: border-box; border: 1px solid rgba(148,163,184,.24); background: #101826; color: #e5eefc; border-radius: 6px; padding: 9px 10px; color-scheme: dark; font: inherit; font-size: 14px;min-height:44px; }
  .techdeck-ticket-form input:focus, .techdeck-ticket-form select:focus, .techdeck-ticket-form textarea:focus, .techdeck-ticket-toolbar input:focus, .techdeck-ticket-toolbar select:focus, .techdeck-ticket-card-controls select:focus, .techdeck-ticket-card-controls button:focus-visible, .techdeck-ticket-error button:focus-visible, .techdeck-ticket-empty button:focus-visible { outline: 2px solid rgba(56,189,248,.46); outline-offset: 1px; border-color: #38bdf8; }
  .techdeck-ticket-form textarea { resize: vertical; }
  .techdeck-ticket-form-wide { grid-column: span 2; }
  .techdeck-ticket-inline-error { grid-column: 1 / -1; border: 1px solid rgba(239,68,68,.32); background: rgba(127,29,29,.18); color: #fecaca; border-radius: 6px; padding: 9px 10px; display: flex; gap: 8px; align-items: center; font-size: 12px; }
  .techdeck-ticket-self-assign { display: flex !important; align-items: center; align-self: end; grid-template-columns: auto 1fr; min-height: 38px; }
  .techdeck-ticket-self-assign input { width: 16px; height: 16px; padding: 0; accent-color: #38bdf8; }
  .techdeck-ticket-self-assign span { color: #c4d3e7 !important; font-size: 12px !important; }
  .techdeck-ticket-form-action { display: flex; align-items: end; }
  .techdeck-ticket-form-action button { width: 100%; min-height:44px;border:0;border-radius:6px;background:#0284c7; color: #fff; display: inline-flex; align-items: center; justify-content: center; gap: 7px; font: inherit; font-weight: 800; cursor: pointer; }
  .techdeck-ticket-form-action button:disabled, .techdeck-ticket-card-controls button:disabled, .techdeck-ticket-card-controls select:disabled { opacity: .55; cursor: not-allowed; }
  .techdeck-ticket-toolbar { display: grid; grid-template-columns: minmax(240px, 1fr) repeat(3, minmax(145px, auto)); gap: 10px; }
  .techdeck-ticket-search { position: relative; }
  .techdeck-ticket-search > svg { position: absolute; top: 10px; left: 10px; color: #8fa3bd; z-index: 1; }
  .techdeck-ticket-search input { padding-left: 34px; }
  .techdeck-ticket-list { display: grid; gap: 9px; }
  .techdeck-ticket-card { border:1px solid #31475a;border-left:4px solid #426a80;border-radius:10px;background:#0b1421;padding:14px;display:grid;grid-template-columns:minmax(0,1fr) 260px; gap: 14px; align-items: start; }
  .techdeck-ticket-card[data-priority=critical] {border-left-color:#fb7185}
  .techdeck-ticket-card[data-priority=high] {border-left-color:#fb923c}
  .techdeck-ticket-card[data-overdue=true] {border-left-color:#f87171}
  .techdeck-ticket-card[data-active=true] { border-color: #38bdf8; box-shadow: 0 0 0 1px rgba(56,189,248,.5); background: rgba(14,165,233,.08); }
  .techdeck-ticket-card-main { min-width: 0; }
  .techdeck-ticket-card-flags { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .techdeck-ticket-priority, .techdeck-ticket-status-pill { display: inline-flex; width: fit-content; border-radius: 999px; padding: 3px 7px; font-size:11px;font-weight:850;text-transform:uppercase; }
  .techdeck-ticket-priority { color: #bae6fd; background: rgba(2,132,199,.2); }
  .techdeck-ticket-priority-critical { color: #fecaca; background: rgba(220,38,38,.22); }
  .techdeck-ticket-priority-high { color: #fed7aa; background: rgba(234,88,12,.22); }
  .techdeck-ticket-priority-low { color: #bbf7d0; background: rgba(22,163,74,.2); }
  .techdeck-ticket-status-pill { color: #cbd5e1; background: rgba(100,116,139,.22); }
  .techdeck-ticket-status-in_progress { color: #bae6fd; background: rgba(2,132,199,.2); }
  .techdeck-ticket-status-waiting_on_client { color: #fbbf24; background: rgba(202,138,4,.2); }
  .techdeck-ticket-status-resolved, .techdeck-ticket-status-closed { color: #bbf7d0; background: rgba(22,163,74,.2); }
  .techdeck-ticket-card h3 { margin: 8px 0 0; color: #e5eefc; font-size: 15px; line-height: 1.35; overflow-wrap: anywhere; text-wrap: balance; }
  .techdeck-ticket-card h3 span { color: #38bdf8; font-variant-numeric: tabular-nums; }
  .techdeck-ticket-card p { margin: 6px 0 0; color: #8fa3bd; font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; text-wrap: pretty; }
  .techdeck-ticket-context { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 8px 14px; color: #8fa3bd; font-size: 11px; }
  .techdeck-ticket-context span { display: inline-flex; align-items: center; gap: 5px; }
  .techdeck-ticket-context .techdeck-ticket-overdue { color: #fca5a5; font-weight: 800; }
  .techdeck-ticket-card-controls { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .techdeck-ticket-card-controls button { min-height:44px;border:1px solid rgba(56,189,248,.4); background: #101826; color: #c4d3e7; border-radius: 6px; padding: 7px 9px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font: inherit; font-size: 13px; font-weight: 800; cursor: pointer; }
  .techdeck-ticket-card-controls .techdeck-ticket-archive { color: #fca5a5; border-color: rgba(239,68,68,.28); }
  .techdeck-ticket-card > .techdeck-ticket-inline-error { grid-column: 1 / -1; }
  .techdeck-ticket-empty { border: 1px dashed rgba(56,189,248,.3); border-radius: 8px; min-height: 108px; padding: 16px; display: flex; align-items: center; justify-content: center; gap: 12px; color: #8fa3bd; font-size: 13px; }
  .techdeck-ticket-empty > svg { color: #38bdf8; }
  .techdeck-ticket-empty > div { flex: 1; display: grid; gap: 4px; }
  .techdeck-ticket-empty strong { color: #e5eefc; }
  .techdeck-ticket-empty span { display: block; }
  .techdeck-ticket-skeleton { border: 1px solid rgba(148,163,184,.14); border-radius: 8px; background: #0b111d; min-height: 92px; padding: 14px; display: grid; align-content: center; gap: 9px; }
  .techdeck-ticket-skeleton span { display: block; height: 10px; border-radius: 4px; background: #1d2939; }
  .techdeck-ticket-skeleton span:first-child { width: 24%; }
  .techdeck-ticket-skeleton span:nth-child(2) { width: 66%; }
  .techdeck-ticket-skeleton span:last-child { width: 42%; }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
  @media (max-width: 1000px) {
    .techdeck-ticket-heading { grid-template-columns: 1fr; }
    .techdeck-ticket-metrics { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .techdeck-ticket-toolbar { grid-template-columns: minmax(220px, 1fr) repeat(3, minmax(125px, auto)); }
    .techdeck-ticket-card { grid-template-columns: 1fr; }
    .techdeck-ticket-card-controls { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
  @media (max-width: 700px) {
    .techdeck-ticket-queue { padding: 14px; }
    .techdeck-ticket-form { grid-template-columns: 1fr; }
    .techdeck-ticket-form-wide { grid-column: auto; }
    .techdeck-ticket-form-title { align-items: flex-start; flex-wrap: wrap; }
    .techdeck-ticket-form-title span { width: 100%; margin-left: 25px; }
    .techdeck-ticket-toolbar { grid-template-columns: 1fr; }
    .techdeck-ticket-card-controls { grid-template-columns: 1fr 1fr; }
    .techdeck-ticket-empty { align-items: flex-start; flex-wrap: wrap; }
    .techdeck-ticket-empty > div { min-width: calc(100% - 42px); }
    .techdeck-ticket-empty button { width: 100%; }
  }
  @media (max-width: 480px) {
    .techdeck-ticket-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .techdeck-ticket-card-controls { grid-template-columns: repeat(2,minmax(0,1fr)); }
    .techdeck-ticket-form input,.techdeck-ticket-form select,.techdeck-ticket-form textarea,.techdeck-ticket-toolbar input,.techdeck-ticket-toolbar select,.techdeck-ticket-card-controls select {font-size:16px;}
    .techdeck-ticket-review-area {grid-template-columns:1fr}
  }
`;
