'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { usePathname } from 'next/navigation';
import {useAuth} from '@/components/AuthProvider';
import {
  Activity, AlertTriangle, Archive, ArrowLeft, ArrowRight, Building2, CheckCircle2, ClipboardList, MessageSquare, UserRound,
  Clock3, FileUp, Filter, Inbox, PackageCheck, Plus, RefreshCw, Search,
  Settings, ShieldAlert, Tag, UsersRound, Wrench,
} from 'lucide-react';
import {
  moduleShellApi, getActiveTenantId,
  type DirectoryContact,
  type DirectoryOrganization,
  type DirectorySite,
  type PulseDeskAssignee,
  type PulseDeskServiceConfiguration,
  type PulseDeskServiceDashboard,
  type PulseDeskServiceTicket,
  type PulseDeskServiceTicketDetail,
} from '@/lib/auth';
import { buildPulseDeskWorkday } from '@/lib/core-suite-workday';
import CoreSuiteWorkdayBrief from './CoreSuiteWorkdayBrief';
import CoreSuiteSection from './CoreSuiteSection';
import OutcomeWorkflowAction from './OutcomeWorkflowAction';
import PulseDeskCallIntakeReview from './PulseDeskCallIntakeReview';
import {PulseDeskBulkAssignment} from './PulseDeskBulkAssignment';
import {PulseDeskTicketRelationships} from './PulseDeskTicketRelationships';
import {PulseDeskAssignmentDesk} from './PulseDeskAssignmentDesk';
import {PulseDeskWorkTime} from './PulseDeskWorkTime';
import {PulseDeskKnowledgeOutcome} from './PulseDeskKnowledgeOutcome';
import {PulseDeskKnowledgeDesk} from './PulseDeskKnowledgeDesk';
import {PulseDeskFacilityWork} from './PulseDeskFacilityWork';
import {PulseDeskSupplyFollowThrough} from './PulseDeskSupplyFollowThrough';
import {PulseDeskAssetLocation} from './PulseDeskAssetLocation';
import {PulseDeskInternalHandoff} from './PulseDeskInternalHandoff';
import {PulseDeskLinkedFacilityIntake} from './PulseDeskLinkedFacilityIntake';
import {PulseDeskVendorFollowThrough} from './PulseDeskVendorFollowThrough';
import {PulseDeskEscalationClearance} from './PulseDeskEscalationClearance';
import {PulseDeskAssignedDecision} from './PulseDeskAssignedDecision';
import {PulseDeskResolutionReview} from './PulseDeskResolutionReview';
import PulseDeskPendingCallIntakes from './PulseDeskPendingCallIntakes';

const PHI_WARNING = 'Operational information only. Do not enter patient names, MRNs, dates of birth, diagnoses, insurance details, treatment information, or clinical notes.';
function focusDeskPanel(id: string) {
  const panel=document.getElementById(id);
  if(!panel)return;
  panel.focus({preventScroll:true});
  panel.scrollIntoView({block:'start',behavior:'auto'});
}
const EMPTY_QUEUE_FILTERS = { search: '', status: '', priority: '', workScope: '' };
const QUEUE_SORTS = ['createdAt', 'updatedAt', 'priority', 'status', 'number'];
const DEFAULT_QUEUE_SORT = { field: 'updatedAt', direction: 'desc' };
const EMPTY_QUEUE_VIEW = { id: '', filters: EMPTY_QUEUE_FILTERS, sort: DEFAULT_QUEUE_SORT };
export type PulseDeskServiceView = 'dashboard' | 'tickets' | 'operations' | 'knowledge' | 'admin';

function recallQueueView(view: Record<string, unknown>, configuration: PulseDeskServiceConfiguration | null) {
  if (!view.filters || typeof view.filters !== 'object' || Array.isArray(view.filters)) return null;
  const filters = { ...EMPTY_QUEUE_FILTERS };
  for (const [key, value] of Object.entries(view.filters)) {
    if (key !== 'search' && key !== 'status' && key !== 'priority' && key !== 'workScope') return null;
    if (typeof value !== 'string') return null;
    if (key === 'search' && (value.length > 100 || /[\r\n]/.test(value))) return null;
    if (key === 'status' && !configuration?.defaults.statuses.includes(value)) return null;
    if (key === 'priority' && !configuration?.defaults.priorities.includes(value)) return null;
    if (key === 'workScope' && !['mine-open','unassigned-open'].includes(value)) return null;
    filters[key] = value;
  }
  if (!view.sort || typeof view.sort !== 'object' || Array.isArray(view.sort)) return null;
  const { field, direction } = view.sort as Record<string, unknown>;
  if (typeof field !== 'string' || !QUEUE_SORTS.includes(field) || (direction !== 'asc' && direction !== 'desc')) return null;
  return { id: String(view.id), filters, sort: { field, direction } };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const candidate = error as { message?: unknown; error?: unknown; code?: unknown };
    if (typeof candidate.error === 'string') return `${candidate.error}${candidate.code ? ` (${String(candidate.code)})` : ''}`;
    if (typeof candidate.message === 'string') return candidate.message;
  }
  return fallback;
}

let idempotencySequence = 0;
function idempotencyKey(prefix: string): string {
  idempotencySequence += 1;
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${idempotencySequence}`;
  return `pulsedesk:${prefix}:${id}`;
}

function formatDate(value: unknown): string {
  if (!value) return '—';
  const date = new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : '—';
}

async function base64File(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 32_768));
  }
  return btoa(binary);
}

export default function PulseDeskServiceDeskWorkspace({ tenantKey, canWriteModule, canManageModule, view, requestHref, routeHref, showWorkday = true }: { tenantKey: string; canWriteModule: boolean; canManageModule: boolean; view: PulseDeskServiceView; requestHref: (id: string) => string; routeHref: (path: string) => string; showWorkday?: boolean }) {
  const pathname = usePathname();
  const {user:currentUser,captureIdentity}=useAuth();
  const ownIdentity=useMemo(()=>captureIdentity(currentUser),[captureIdentity,currentUser]);
  const deepLinkIntent = useRef('');
  const [dashboard, setDashboard] = useState<PulseDeskServiceDashboard | null>(null);
  const [configuration, setConfiguration] = useState<PulseDeskServiceConfiguration | null>(null);
  const [tickets, setTickets] = useState<PulseDeskServiceTicket[]>([]);
  const [intakeReviewId,setIntakeReviewId]=useState(''),[intakeRevision,setIntakeRevision]=useState(0);
  const [ticketTotal, setTicketTotal] = useState(0);
  const [detail, setDetail] = useState<PulseDeskServiceTicketDetail | null>(null);
  const [assets, setAssets] = useState<Array<Record<string, any>>>([]);
  const [supplyRequests, setSupplyRequests] = useState<Array<Record<string, any>>>([]);
  const [facilityRequests, setFacilityRequests] = useState<Array<Record<string, any>>>([]);
  const [knowledge, setKnowledge] = useState<Array<Record<string, any>>>([]);
  const [savedViews, setSavedViews] = useState<Array<Record<string, any>>>([]);
  const [assignees, setAssignees] = useState<PulseDeskAssignee[]>([]);
  const [clients, setClients] = useState<DirectoryOrganization[]>([]);
  const [sites, setSites] = useState<DirectorySite[]>([]);
  const [contacts, setContacts] = useState<DirectoryContact[]>([]);
  const [vendors, setVendors] = useState<DirectoryOrganization[]>([]);
  const [preferences, setPreferences] = useState<Record<string, any> | null>(null);
  const [attachments, setAttachments] = useState<Array<Record<string, unknown>>>([]);
  const [attachmentsLoading, setAttachmentsLoading] = useState(false);
  const [attachmentFailures, setAttachmentFailures] = useState<string[]>([]);
  const attachmentRead = useRef(0);
  const detailResponseScope = useRef('');
  const requestedDetailFocus=useRef<{id:string;scope:string}|null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [requestedAssetId, setRequestedAssetId] = useState('');
  const [assetIssueDeepLink, setAssetIssueDeepLink] = useState(false);
  const [equipmentPrep,setEquipmentPrep]=useState<{tenantId:string;id:string;version:number;organization:string;site:string;department:string;location:string}|null>(null);
  const [equipmentPrepNotice,setEquipmentPrepNotice]=useState('');

  const [queueState, setQueueState] = useState({ tenantKey, ...EMPTY_QUEUE_VIEW });
  const activeQueueView = queueState.tenantKey === tenantKey && view === 'tickets' ? queueState : EMPTY_QUEUE_VIEW;
  const { filters, sort } = activeQueueView;
  const nextQueueFocus = useRef<{ tenantKey: string; id: string } | null>(null);
  const loadedQueueScope = useRef('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const pendingCreate=useRef<{id:string;payload:string;tenant:string}|null>(null);
  const [createReference,setCreateReference]=useState<string|null>(null);
  const createStorageKey='pulsedesk:request-create:'+tenantKey+':'+(currentUser?.id??'no-user');
  useEffect(()=>{pendingCreate.current=null;try{const saved=sessionStorage.getItem(createStorageKey);setCreateReference(saved&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(saved)?saved:null);}catch{setCreateReference(null);}},[createStorageKey]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [readError, setReadError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const lifetime = useRef({ mounted: true, reads: 0, detail: 0, write: 0, writing: false, selectedId: '' });
  const scope = JSON.stringify([tenantKey,currentUser?.id,pathname,view,filters,sort,canWriteModule,canManageModule]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  useEffect(() => {
    lifetime.current.mounted = true;
    return () => {
      lifetime.current.mounted = false;
      deepLinkIntent.current = '';
      lifetime.current.reads += 1;
      lifetime.current.detail += 1;
      lifetime.current.write += 1;
    };
  }, []);

  const query = useMemo(() => {
    const params = new URLSearchParams({ limit: '100', sort: sort.field, direction: sort.direction });
    if (filters.search) params.set('search', filters.search);
    if (filters.status) params.set('status', filters.status);
    if (filters.priority) params.set('priority', filters.priority);
    if (filters.workScope) params.set('workScope',filters.workScope);
    return params.toString();
  }, [filters, sort]);

  function changeQueueFilter(key: keyof typeof EMPTY_QUEUE_FILTERS, value: string) {
    nextQueueFocus.current = null;
    setQueueState({ tenantKey, id: '', filters: { ...filters, [key]: value }, sort: DEFAULT_QUEUE_SORT });
  }

  function applyQueueView(next: typeof EMPTY_QUEUE_VIEW) {
    if (JSON.stringify([next.filters, next.sort]) !== JSON.stringify([filters, sort])) {
      nextQueueFocus.current = { tenantKey, id: next.id };
    }
    setQueueState({ tenantKey, ...next });
  }

  function restoreQueueFocus(id: string, button: HTMLButtonElement | null) {
    const intent = nextQueueFocus.current;
    if (!button || intent?.tenantKey !== tenantKey || intent.id !== id) return;
    nextQueueFocus.current = null;
    if (!document.activeElement || document.activeElement === document.body) button.focus();
  }

  const loadAttachments = useCallback(async (next: PulseDeskServiceTicketDetail, selection: number) => {
    const request = ++attachmentRead.current;
    const isCurrent = () => lifetime.current.mounted && currentScope.current === scope
      && lifetime.current.detail === selection && attachmentRead.current === request;
    setAttachmentsLoading(true);
    setAttachmentFailures([]);
    const groups = next.capabilities.canViewInternal ? ['requester', 'internal'] as const : ['requester'] as const;
    const results = await Promise.allSettled(groups.map(async group => {
      const files = await moduleShellApi.pulsedesk.listTicketAttachments(next.ticket.id, group);
      return files.map(file => ({ ...file, visibility: group }));
    }));
    if (!isCurrent()) return;
    setAttachments(results.flatMap(result => result.status === 'fulfilled' ? result.value : []));
    setAttachmentFailures(results.flatMap((result, index) => result.status === 'rejected'
      ? [groups[index] === 'internal' ? 'Internal' : 'Requester-visible'] : []));
    setAttachmentsLoading(false);
  }, [scope]);

  const loadTicket = useCallback(async (id: string) => {
    const request = ++lifetime.current.detail;
    const isCurrent = () => lifetime.current.mounted && currentScope.current === scope && ownIdentity() && lifetime.current.detail === request;
    lifetime.current.selectedId = id;
    setDetail(null); setAttachments([]); setAttachmentsLoading(false); setAttachmentFailures([]);
    setDetailLoading(true); setDetailError('');
    try {
      const next = await moduleShellApi.pulsedesk.getServiceTicket(id);
      if (!isCurrent()) return;
      if(next.ticket.id!==id||(next.ticket as PulseDeskServiceTicket&{tenantId?:string}).tenantId!==tenantKey||getActiveTenantId()!==tenantKey)throw Error('Exact current request could not be verified.');
      detailResponseScope.current = scope;
      setDetail(next);
      void loadAttachments(next, request);
    } catch (nextError) { if (isCurrent()) setDetailError(errorMessage(nextError, 'Could not load the selected ticket.')); }
    finally { if (isCurrent()) setDetailLoading(false); }
  }, [loadAttachments, scope,tenantKey,ownIdentity]);

  function openFromDesk(id:string) {
    requestedDetailFocus.current={id,scope};
    return loadTicket(id);
  }
  useEffect(()=>{
    const wanted=requestedDetailFocus.current;
    if(!wanted)return;
    if(wanted.scope!==scope){requestedDetailFocus.current=null;return;}
    if(detailLoading)return;
    if(detail?.ticket.id===wanted.id&&detailResponseScope.current===scope&&lifetime.current.selectedId===wanted.id){
      requestedDetailFocus.current=null;
      if(window.matchMedia('(max-width: 1100px)').matches)focusDeskPanel('pds-selected-ticket');
    }else if(detailError){requestedDetailFocus.current=null;}
  },[detail,detailLoading,detailError,scope]);

  const loadAll = useCallback(async () => {
    const request = ++lifetime.current.reads;
    const isCurrent = () => lifetime.current.mounted && currentScope.current === scope && lifetime.current.reads === request;
    setLoading(true); setReadError('');
    setTickets([]); setTicketTotal(0); setDashboard(null); setConfiguration(null);
    setAssets([]); setClients([]); setSites([]); setContacts([]); setVendors([]);
    setSavedViews([]); setAssignees([]); setSupplyRequests([]); setFacilityRequests([]);
    setKnowledge([]); setPreferences(null);
    try {
      const tasks: Array<Promise<void>> = [];
      const apply = <T,>(request: Promise<T>, update: (value: T) => void) => request.then(value => { if (isCurrent()) update(value); });
      if (view === 'dashboard') {
        tasks.push(apply(moduleShellApi.pulsedesk.getServiceDeskDashboard(), setDashboard));
        tasks.push(apply(moduleShellApi.pulsedesk.listServiceTickets(query), ticketData => {
          setTickets(ticketData.tickets); setTicketTotal(ticketData.pagination.total);
        }));
      }
      if (view === 'tickets' || view === 'operations') {
        tasks.push(apply(moduleShellApi.pulsedesk.listServiceTickets(query), ticketData => {
          setTickets(ticketData.tickets); setTicketTotal(ticketData.pagination.total);
          setSelected(current => new Set([...current].filter(id => ticketData.tickets.some(ticket => ticket.id === id))));
          // A filtered, paginated queue cannot invalidate an exact ticket read.
          // Scope changes retire selection separately; refreshed detail owns its result.
        }));
        tasks.push(apply(moduleShellApi.pulsedesk.getServiceConfiguration(), setConfiguration));
        tasks.push(apply(moduleShellApi.pulsedesk.listServiceAssets(), value => setAssets(value.assets)));
        tasks.push(apply(moduleShellApi.pulsedesk.listServiceClients(), value => setClients(value.organizations.filter(row => row.type !== 'vendor'))));
        tasks.push(apply(moduleShellApi.pulsedesk.listServiceFacilities(), value => setSites(value.sites)));
      }
      if (view === 'tickets') {
        tasks.push(apply(moduleShellApi.pulsedesk.listSavedViews(), value => setSavedViews(value.savedViews)));
        tasks.push(apply(moduleShellApi.pulsedesk.listAssignees().catch(() => ({ assignees: [], capabilities: { canManageWorkflow: false } })), value => setAssignees(value.assignees)));
        tasks.push(apply(moduleShellApi.pulsedesk.listServiceContacts(), value => setContacts(value.contacts)));
        tasks.push(apply(moduleShellApi.pulsedesk.listServiceClients('vendor'), value => setVendors(value.organizations)));
      }
      if (view === 'operations') {
        if(canManageModule)tasks.push(apply(moduleShellApi.pulsedesk.listAssignees().catch(() => ({ assignees: [], capabilities: { canManageWorkflow: false } })), value => setAssignees(value.assignees)));
        tasks.push(apply(moduleShellApi.pulsedesk.listSupplyRequests(), value => setSupplyRequests(value.supplyRequests)));
        tasks.push(apply(moduleShellApi.pulsedesk.listFacilityRequests(), value => setFacilityRequests(value.facilityRequests)));
      }
      if (view === 'knowledge') tasks.push(apply(moduleShellApi.pulsedesk.listKnowledge(), value => setKnowledge(value.articles)));
      if (view === 'admin') {
        tasks.push(apply(moduleShellApi.pulsedesk.getServiceConfiguration(), setConfiguration));
        tasks.push(apply(moduleShellApi.pulsedesk.getNotificationPreferences(), setPreferences));
      }
      const results = await Promise.allSettled(tasks);
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
    } catch (nextError) { if (isCurrent()) setReadError(errorMessage(nextError, 'Could not load the PulseDesk service desk.')); }
    finally { if (isCurrent()) { loadedQueueScope.current = scope; setLoading(false); } }
  }, [query, scope, view]);

  useEffect(() => {
    lifetime.current.detail += 1; lifetime.current.selectedId = '';
    setDetail(null); setAttachments([]); setAttachmentsLoading(false); setAttachmentFailures([]);
    setDetailLoading(false); setDetailError('');
    setSelected(new Set()); setError(''); setNotice('');
    void loadAll();
  }, [loadAll]);
  useEffect(() => {
    const intent = JSON.stringify([tenantKey, pathname, view, canWriteModule, canManageModule]);
    if (deepLinkIntent.current === intent) return;
    deepLinkIntent.current = intent;
    setEquipmentPrep(null);setEquipmentPrepNotice('');
    const path = pathname;
    const ticketMatch = path.match(/\/(?:tickets|requests)\/([a-z0-9-]+)\/?$/);
    const assetIssueMatch = path.match(/\/assets\/([a-z0-9-]+)\/report-issue\/?$/);
    if (/\/(tickets|requests|submit)(\/|$)/.test(path) || assetIssueMatch) {
      setRequestedAssetId(assetIssueMatch?.[1] ?? '');
      setAssetIssueDeepLink(Boolean(assetIssueMatch));
      if (ticketMatch?.[1] && ticketMatch[1] !== 'new') void loadTicket(ticketMatch[1]);
    }
  }, [canManageModule, canWriteModule, loadTicket, pathname, tenantKey, view]);

  async function mutate(label: string, operation: () => Promise<unknown>, options: { detailId?: string; reset?: HTMLFormElement; openCreated?:true } = {}) {
    if (!canWriteModule) {
      setError('This access level can review PulseDesk records but cannot change them.');
      return;
    }
    if (lifetime.current.writing||!ownIdentity()||getActiveTenantId()!==tenantKey) return;
    lifetime.current.writing = true;
    const write = ++lifetime.current.write;
    const selection = lifetime.current.detail;
    const reads = lifetime.current.reads;
    const ownsWrite = () => lifetime.current.mounted && lifetime.current.write === write;
    const isCurrent = () => ownsWrite() && currentScope.current === scope&&ownIdentity()&&getActiveTenantId()===tenantKey;
    const sameSelection = () => lifetime.current.detail === selection;
    setBusy(label); setError(''); setNotice('');
    try {
      const result=await operation();
      if (!isCurrent() || !sameSelection()) return;
      options.reset?.reset();
      setNotice(`${label} completed.`);
      if (lifetime.current.reads === reads) await loadAll();
      if(isCurrent()&&sameSelection()&&options.openCreated&&typeof result==='object'&&result&&'id'in result&&typeof result.id==='string')await openFromDesk(result.id);
      else if (isCurrent() && sameSelection() && options.detailId && lifetime.current.selectedId === options.detailId) await loadTicket(options.detailId);
    } catch (nextError) { if (isCurrent() && sameSelection()){setError(errorMessage(nextError, `${label} failed. Refresh current record before retrying.`));if(options.detailId&&lifetime.current.selectedId===options.detailId)await loadTicket(options.detailId);} }
    finally {
      if (ownsWrite()) { lifetime.current.writing = false; setBusy(''); }
    }
  }

  const exactIssueAsset=assets.find(a=>a.id===requestedAssetId&&a.tenantId===tenantKey&&a.status!=='retired'&&Number.isSafeInteger(a.version)&&a.version>0);
  function prepareEquipmentIssue(form:HTMLFormElement|null){
    const a=exactIssueAsset;if(!form||!a||!canWriteModule||loading||busy)return;
    const source={tenantId:tenantKey,id:String(a.id),version:Number(a.version),organization:String(a.directoryOrganizationId??''),site:String(a.directorySiteId??''),department:String(a.departmentId??''),location:String(a.locationLabel??'')};
    const values={directoryOrganizationId:source.organization,directorySiteId:source.site,departmentId:source.department,locationLabel:source.location};
    const fields=Object.entries(values).map(([name,value])=>({field:form.elements.namedItem(name),value}));
    if(fields.some(({field,value})=>!(field instanceof HTMLInputElement||field instanceof HTMLSelectElement)||(!!field.value&&field.value!==value)||(field instanceof HTMLSelectElement&&value&&!Array.from(field.options).some(o=>o.value===value)))){setEquipmentPrepNotice('Existing typed routing or unavailable directory choices conflict. Review and clear those fields first; nothing was overwritten.');return;}
    for(const {field,value} of fields)if(field instanceof HTMLInputElement||field instanceof HTMLSelectElement)field.value=value;
    const summary=form.elements.namedItem('summary');if(summary instanceof HTMLInputElement&&!summary.value.trim())summary.value=('Equipment issue: '+String(a.assetTag)+' | '+String(a.name)).slice(0,160);
    setEquipmentPrep(source);setEquipmentPrepNotice('Recorded equipment identity and location are ready. Add actual issue details, review, and create the native request.');
    const context=form.elements.namedItem('description');if(context instanceof HTMLTextAreaElement)context.focus();
  }
  function equipmentPrepCurrent(){
    const p=equipmentPrep,a=exactIssueAsset;
    return !p||!!a&&p.tenantId===tenantKey&&p.id===a.id&&p.version===a.version&&p.organization===String(a.directoryOrganizationId??'')&&p.site===String(a.directorySiteId??'')&&p.department===String(a.departmentId??'')&&p.location===String(a.locationLabel??'');
  }
  async function createTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if(lifetime.current.writing||!canWriteModule||!ownIdentity()||getActiveTenantId()!==tenantKey)return;
    const form = event.currentTarget; const data = new FormData(form);
    if(assetIssueDeepLink&&!exactIssueAsset){setEquipmentPrepNotice('The linked equipment could not be verified. Review the loaded asset or explicitly continue without it.');return;}
    if(equipmentPrep&&(!equipmentPrepCurrent()||data.get('assetId')!==equipmentPrep.id||String(data.get('directoryOrganizationId')??'')!==equipmentPrep.organization||String(data.get('directorySiteId')??'')!==equipmentPrep.site||String(data.get('departmentId')??'')!==equipmentPrep.department||String(data.get('locationLabel')??'')!==equipmentPrep.location)){setEquipmentPrepNotice('Exact equipment details changed. Refresh and review current equipment before saving this request.');return;}
    const input={
      summary: data.get('summary'), description: data.get('description'), category: data.get('category'),
      priority: data.get('priority'), ticketTypeKey: data.get('ticketTypeKey'), locationLabel: data.get('locationLabel'),
      directoryOrganizationId: data.get('directoryOrganizationId') || null, directorySiteId: data.get('directorySiteId') || null,
      requesterContactId: data.get('requesterContactId') || null, departmentId: data.get('departmentId') || null,
      assetId: data.get('assetId') || null, ...(equipmentPrep?{expectedAssetVersion:equipmentPrep.version}:{}), queueId: data.get('queueId') || null, teamId: data.get('teamId') || null,
      slaPolicyId: data.get('slaPolicyId') || null,
      isPatientImpacting: data.get('isPatientImpacting') === 'on', phiAcknowledged: data.get('phiAcknowledged') === 'on',
    };
    const payload=JSON.stringify(input),prior=pendingCreate.current;
    if(createReference&&!prior){setError('Check the original request receipt before creating another ticket.');return;}
    if(prior&&(prior.tenant!==tenantKey||prior.payload!==payload)){setError('The earlier creation is unconfirmed. Check its receipt before editing or creating a different request.');return;}
    const commandId=prior?.id??crypto.randomUUID();pendingCreate.current={id:commandId,payload,tenant:tenantKey};setCreateReference(commandId);try{sessionStorage.setItem(createStorageKey,commandId);}catch{/* in-memory reference still retained */}
    await mutate('Ticket creation',async()=>{
     let saved:PulseDeskServiceTicket&{tenantId?:string;createRequestId?:string;replayed?:boolean};
     try{saved=await moduleShellApi.pulsedesk.createServiceTicket({...input,requestId:commandId}) as typeof saved;}
     catch(e){const status=typeof e==='object'&&e&&'status'in e?Number(e.status):0;
      if(status===400&&currentScope.current===scope&&getActiveTenantId()===tenantKey){pendingCreate.current=null;setCreateReference(null);try{sessionStorage.removeItem(createStorageKey);}catch{}}
      throw e;
     }
     if(saved.tenantId!==tenantKey||saved.createRequestId!==commandId||!saved.id||!Number.isInteger(saved.version)||saved.version<1)throw Error('Exact original creation receipt not verified. Check the original request before retrying.');
     if(!saved.replayed&&(saved.version!==1||saved.status!=='new'||saved.summary!==String(input.summary??'').trim().replace(/\s+/g,' ')))throw Error('Exact created ticket could not be verified. Check the original request receipt.');
     if(!saved.replayed&&equipmentPrep&&((saved as PulseDeskServiceTicket&{tenantId?:string}).tenantId!==tenantKey||!saved.id||saved.version!==1||saved.status!=='new'||saved.assetId!==equipmentPrep.id||saved.directoryOrganizationId!==(equipmentPrep.organization||null)||saved.directorySiteId!==(equipmentPrep.site||null)||saved.departmentId!==(equipmentPrep.department||null)||saved.locationLabel!==(equipmentPrep.location||null)))throw Error('Exact saved equipment issue could not be confirmed. Refresh the current ticket queue before submitting again.');
    if(currentScope.current===scope&&ownIdentity()&&getActiveTenantId()===tenantKey){setEquipmentPrep(null);setEquipmentPrepNotice('');pendingCreate.current=null;setCreateReference(null);try{sessionStorage.removeItem(createStorageKey);}catch{}}return saved;}, { reset: form,openCreated:true });
  }


  async function recoverCreated(){
    if(!createReference||lifetime.current.writing||!ownIdentity()||getActiveTenantId()!==tenantKey)return;
    const ref=createReference;
    await mutate('Original ticket lookup',async()=>{
      const r=await fetch('/api/modules/pulsedesk/tickets/creation/'+encodeURIComponent(ref),{credentials:'include',cache:'no-store',redirect:'error',headers:{'X-Tenant-Id':tenantKey}});
      if(!r.ok){if(r.status===404)throw Error('No current original receipt was found. Retry only the identical prepared request, or explicitly clear the reference after checking the queue.');throw Error('Original request receipt unavailable.');}
      const v=await r.json();if(v.createRequestId!==ref||!v.ticket?.id||v.ticket.tenantId!==tenantKey)throw Error('Exact original creation receipt did not match.');
      if(currentScope.current===scope&&ownIdentity()&&getActiveTenantId()===tenantKey){pendingCreate.current=null;setCreateReference(null);try{sessionStorage.removeItem(createStorageKey);}catch{}}
      return v.ticket;
    },{openCreated:true});
  }
  function clearUnconfirmedCreation(){
    if(!createReference||busy||!window.confirm('Clear the local reference only after checking the ticket queue? This does not delete any ticket and a new submission could be a duplicate.'))return;
    pendingCreate.current=null;setCreateReference(null);try{sessionStorage.removeItem(createStorageKey);}catch{}setNotice('Local reference cleared only; no ticket changed.');
  }

  async function updateTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!detail) return; const form = event.currentTarget; const data = new FormData(form);
    await mutate('Ticket update', () => moduleShellApi.pulsedesk.updateServiceTicket(detail.ticket.id, {
      expectedVersion: detail.ticket.version,
      summary: data.get('summary'), description: data.get('description'), priority: data.get('priority'),
      category: data.get('category'), ticketTypeKey: data.get('ticketTypeKey'), locationLabel: data.get('locationLabel'),
      phiAcknowledged: true,
    }), { detailId: detail.ticket.id });
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>, visibility: 'requester' | 'internal') {
    event.preventDefault(); if (!detail) return; const form = event.currentTarget; const data = new FormData(form); const body = String(data.get('body') ?? '');
    await mutate(visibility === 'internal' ? 'Internal note' : 'Requester reply', () => visibility === 'internal'
      ? moduleShellApi.pulsedesk.addTicketInternalNote(detail.ticket.id, body, idempotencyKey('note'))
      : moduleShellApi.pulsedesk.addTicketReply(detail.ticket.id, body, idempotencyKey('reply')), { detailId: detail.ticket.id, reset: form });
  }

  async function transition(action: string) {
    if (!detail) return;
    const prior=detail.ticket;
    if(['resolve','close','reopen','archive'].includes(action)&&!window.confirm(action[0].toUpperCase()+action.slice(1)+' '+prior.humanId+'? Record only the actual operational outcome.'))return;
    await mutate('Ticket '+action, async()=>{
      const saved=await moduleShellApi.pulsedesk.transitionServiceTicket(prior.id,action,prior.version);
      const expected=action==='reopen'?'triage':action==='resolve'?'resolved':action==='close'?'closed':action==='archive'?prior.status:action;
      if(saved.id!==prior.id||(saved as PulseDeskServiceTicket&{tenantId?:string}).tenantId!==tenantKey||saved.version!==prior.version+1||saved.status!==expected||action==='archive'&&!saved.archivedAt||action==='reopen'&&(saved.resolvedAt||saved.closedAt))
        throw new Error('Exact ticket change could not be verified. Refresh before another action.');
      return saved;
    }, { detailId: prior.id });
  }

  async function uploadAttachment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!detail) return; const form = event.currentTarget; const data = new FormData(form); const file = data.get('file');
    if (!(file instanceof File) || !file.size) { setError('Choose a file to upload.'); return; }
    await mutate('Attachment upload', async () => moduleShellApi.pulsedesk.uploadTicketAttachment(detail.ticket.id, { originalName: file.name, declaredMimeType: file.type, contentBase64: await base64File(file), visibility: data.get('visibility') === 'internal' ? 'internal' : 'requester' }), { detailId: detail.ticket.id, reset: form });
  }

  async function createAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    await mutate('Asset creation', () => moduleShellApi.pulsedesk.createServiceAsset({
      assetTag: data.get('assetTag'), name: data.get('name'), equipmentType: data.get('equipmentType'), status: data.get('status'),
      directoryOrganizationId: data.get('directoryOrganizationId') || null, directorySiteId: data.get('directorySiteId') || null,
      departmentId: data.get('departmentId') || null,
    }), { reset: form });
  }

  async function createSupply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    await mutate('Supply request', () => moduleShellApi.pulsedesk.createSupplyRequest({ itemName: data.get('itemName'), quantity: Number(data.get('quantity')), urgency: data.get('urgency'), departmentId: data.get('departmentId') || null, ticketId: data.get('ticketId') || null }), { reset: form });
  }

  async function createFacility(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    await mutate('Facility request', () => moduleShellApi.pulsedesk.createFacilityRequest({ title: data.get('title'), requestType: data.get('requestType'), priority: data.get('priority'), locationLabel: data.get('locationLabel'), directorySiteId: data.get('directorySiteId') || null, departmentId: data.get('departmentId') || null, ticketId: data.get('ticketId') || null }), { reset: form });
  }

  async function createKnowledge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    await mutate('Knowledge article', () => moduleShellApi.pulsedesk.createKnowledge({ title: data.get('title'), body: data.get('body'), summary: data.get('summary'), visibility: data.get('visibility'), status: data.get('status') }), { reset: form });
  }

  async function createQueue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    await mutate('Queue creation', () => moduleShellApi.pulsedesk.createServiceQueue({ name: String(data.get('name')), description: String(data.get('description') ?? '') }), { reset: form });
  }

  async function createSla(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    await mutate('SLA policy creation', () => moduleShellApi.pulsedesk.createSlaPolicy({ name: data.get('name'), responseMinutes: Number(data.get('responseMinutes')), resolutionMinutes: Number(data.get('resolutionMinutes')), atRiskPercent: Number(data.get('atRiskPercent')), defaultPolicy: data.get('defaultPolicy') === 'on' }), { reset: form });
  }

  async function createSavedView(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    await mutate('Saved view', () => moduleShellApi.pulsedesk.createSavedView({ name: data.get('name'), filters: Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), sort, shared: data.get('shared') === 'on' }), { reset: form });
  }

  async function bulkAction(action: 'archive' | 'status', toStatus?: string) {
    const rows = tickets.filter(ticket => selected.has(ticket.id)).map(ticket => ({ id: ticket.id, expectedVersion: ticket.version }));
    if (!rows.length) { setError('Select at least one ticket.'); return; }
    // The queue and the selected ticket are independent reads. A successful
    // bulk change must not leave an obsolete selected ticket/version open.
    const detailId = rows.some(row => row.id === lifetime.current.selectedId) ? lifetime.current.selectedId : undefined;
    setSelected(new Set());
    await mutate(`Bulk ${action}`, () => moduleShellApi.pulsedesk.bulkServiceTickets({ action, tickets: rows, ...(toStatus ? { toStatus } : {}) }), { detailId });
  }

  function refreshWorkspace() {
    if (!ownIdentity() || getActiveTenantId() !== tenantKey || lifetime.current.writing) return;
    const id = view === 'tickets' ? lifetime.current.selectedId : '';
    // A queue refresh is not a current read of the selected request, which
    // can have changed during a call handoff, assignment, or other shift.
    void loadAll();
    if (id) void loadTicket(id);
  }

  if (loading) return <div className="pds-loading pulsedesk-route-state" role="status" aria-busy="true" data-testid="pulsedesk-service-desk-loading"><RefreshCw className="pds-spin" size={18} /> Loading this PulseDesk route…<style>{css}</style></div>;

  return (
    <section className="pds" data-testid="pulsedesk-service-desk-workspace">
      <style>{css}</style>
      <div className="pds-warning" data-testid="pulsedesk-service-desk-phi-warning"><ShieldAlert size={18} /><div><strong>No patient data / no unnecessary PHI.</strong><span>{PHI_WARNING}</span></div></div>
      <div className="pds-toolbar">
        <h2 className="pds-route-label">{view === 'dashboard' ? (showWorkday ? 'Today’s work' : 'Operational performance') : view === 'tickets' ? 'Request workspace' : view.replaceAll('_', ' ')}</h2>
        <button type="button" className="pds-secondary" onClick={refreshWorkspace} disabled={loading || detailLoading || Boolean(busy)}><RefreshCw size={14} /> Refresh</button>
      </div>
      {[error, readError, detailError].filter(Boolean).map((message, index) => <div key={index} className="pds-error" role="alert" data-testid="pulsedesk-service-error"><AlertTriangle size={16} />{message}</div>)}
      {view === 'tickets' && detailError && lifetime.current.selectedId && <button type="button" className="pds-secondary" onClick={() => { if (ownIdentity() && getActiveTenantId() === tenantKey) void openFromDesk(lifetime.current.selectedId); }} disabled={detailLoading || Boolean(busy)}>Retry selected request</button>}
      {notice && <div className="pds-success" role="status"><CheckCircle2 size={16} />{notice}</div>}
      {!canWriteModule && <div className="pds-warning" role="status" data-testid="pulsedesk-service-read-only"><ShieldAlert size={16} /><div><strong>Read-only access</strong><span>You can review operational work, but this access level cannot create or change records.</span></div></div>}

      {view === 'dashboard' && !loading && dashboard && <Dashboard dashboard={dashboard} tickets={tickets} requestHref={requestHref} routeHref={routeHref} canManage={canManageModule} showWorkday={showWorkday} />}

      {view === 'tickets' && <section className="pds-desk-banner" aria-label="Request desk navigation">
        <img src="/app-brand/pulsedesk-thumbnail.webp" alt="" width={72} height={72}/><div><small>PulseDesk · Service operations</small><h3>One request, one clear next action.</h3><p>Open the queue, review a request, then record the work that actually happened.</p></div>
        <nav className="pds-desk-nav" aria-label="Request desk panels"><button type="button" onClick={()=>focusDeskPanel('pds-ticket-queue')}><Inbox size={16}/> Request queue</button>{canWriteModule&&<button type="button" className="pds-secondary" onClick={()=>focusDeskPanel('pds-create-request')}><Plus size={16}/> New request</button>}{detail&&detailResponseScope.current===scope&&!detailLoading&&<button type="button" className="pds-secondary" onClick={()=>focusDeskPanel('pds-selected-ticket')}>Selected request <ArrowRight size={16}/></button>}</nav>
      </section>}
      {view === 'tickets' && <div className="pds-ticket-layout">
        <div className="pds-stack">
          {canWriteModule&&<PulseDeskPendingCallIntakes key={tenantKey} tenantKey={tenantKey} busy={Boolean(busy)} revision={intakeRevision}
            onOpen={id=>{setIntakeReviewId(id);void openFromDesk(id);}}/>}
          <section id="pds-ticket-queue" tabIndex={-1} className="pds-card">
            <Heading icon={Inbox} title={`Ticket queue (${ticketTotal})`} subtitle="Find, filter, sort, save views, and update operational work from one queue." />
            <div className="pds-actions" role="group" aria-label="Technician work queues">
              <button type="button" className="pds-secondary" aria-pressed={filters.workScope==='mine-open'} onClick={()=>changeQueueFilter('workScope',filters.workScope==='mine-open'?'':'mine-open')}>My open assigned requests</button>
              <button type="button" className="pds-secondary" aria-pressed={filters.workScope==='unassigned-open'} onClick={()=>changeQueueFilter('workScope',filters.workScope==='unassigned-open'?'':'unassigned-open')}>Unassigned open requests</button>
            </div>
            {filters.workScope&&<p className="pds-route-context">{filters.workScope==='mine-open'?'Open requests assigned to your signed-in account.':'Open requests without an assigned operator.'} Resolved, closed and archived requests are excluded.</p>}
            <div className="pds-filters"><Search size={15} /><input aria-label="Search requests" maxLength={100} value={filters.search} onChange={event => changeQueueFilter('search', event.target.value)} placeholder="Search summary or location" /><select aria-label="Filter requests by status" value={filters.status} onChange={event => changeQueueFilter('status', event.target.value)}><option value="">All statuses</option>{configuration?.defaults.statuses.map(value => <option key={value}>{value}</option>)}</select><select aria-label="Filter requests by priority" value={filters.priority} onChange={event => changeQueueFilter('priority', event.target.value)}><option value="">All priorities</option>{configuration?.defaults.priorities.map(value => <option key={value}>{value}</option>)}</select></div>
            {canManageModule && <div className="pds-bulk"><button type="button" className="pds-secondary" onClick={() => void bulkAction('status', 'triage')}><Filter size={13} /> Move selected to triage</button><button type="button" className="pds-danger" onClick={() => void bulkAction('archive')}><Archive size={13} /> Archive selected</button></div>}
            {canWriteModule&&canManageModule&&<PulseDeskBulkAssignment key={tenantKey+':bulk-route'} tenantKey={tenantKey} tickets={tickets} selected={selected} configuration={configuration} assignees={assignees} busy={Boolean(busy)} onSaved={()=>{setSelected(new Set());void loadAll();if(detail&&lifetime.current.selectedId===detail.ticket.id)void loadTicket(detail.ticket.id);}}/>}
            <div className="pds-list">{tickets.length ? tickets.map(ticket => <article key={ticket.id} className={`pds-ticket${detail?.ticket.id === ticket.id ? ' selected' : ''}`}>
              {canManageModule && <input type="checkbox" checked={selected.has(ticket.id)} onChange={() => setSelected(current => { const next = new Set(current); next.has(ticket.id) ? next.delete(ticket.id) : next.add(ticket.id); return next; })} aria-label={`Select ${ticket.humanId}`} />}
              <button type="button" aria-current={detail?.ticket.id===ticket.id?'true':undefined} onClick={() => void openFromDesk(ticket.id)}><span><strong>{ticket.humanId}</strong> {ticket.summary}</span><span className="pds-ticket-badges"><StateBadge kind="status" value={ticket.status}/><StateBadge kind="priority" value={ticket.priority}/><StateBadge kind="sla" value={ticket.sla.state}/></span></button>
            </article>) : <Empty text="No tickets match the current filters." />}</div>
            {canWriteModule && <form className="pds-inline" onSubmit={createSavedView}><input name="name" required maxLength={100} aria-label="Saved view name" placeholder="Save current filters as…" /><label className="pds-check"><input type="checkbox" name="shared" disabled={!canManageModule} /> Shared</label><button type="submit">Save view</button></form>}
            {loadedQueueScope.current === scope && <div className="pds-actions" role="group" aria-label="Saved request views">
              <button ref={button => restoreQueueFocus('', button)} type="button" className="pds-secondary" aria-pressed={!activeQueueView.id && !Object.values(filters).some(Boolean)} onClick={() => applyQueueView(EMPTY_QUEUE_VIEW)}>All requests</button>
              {savedViews.map(view => {
                const matching = recallQueueView(view, configuration);
                const id = String(view.id);
                const active = activeQueueView.id === id;
                return matching
                  ? <button ref={active ? button => restoreQueueFocus(id, button) : undefined} type="button" className={active ? undefined : 'pds-secondary'} key={id} aria-pressed={active} onClick={() => applyQueueView(matching)}>{String(view.name)}{view.shared === true ? ' · Team' : ''}</button>
                  : <small key={id}>{String(view.name)} (uses filters unavailable here)</small>;
              })}
            </div>}
          </section>
          {canWriteModule ? <form id="pds-create-request" tabIndex={-1} className="pds-card pds-form" onSubmit={createTicket} data-testid="pulsedesk-service-ticket-create">
            <Heading icon={Plus} title="New operational request" subtitle="Describe the need. We add the request number, configured response targets, and activity history when you save." />
            <label>What needs attention?
            <input name="summary" minLength={5} maxLength={160} required aria-label="Operational request summary" placeholder="Short operational summary" />
            </label>
            <label>Useful context (optional)
            <textarea name="description" maxLength={10000} aria-label="Operational request context" placeholder="Operational context only (optional)" />
            </label>
            <div className="pds-grid-3">
              <select name="ticketTypeKey" aria-label="Request type" defaultValue="service_request"><option value="service_request">Service request</option><option value="incident">Incident</option><option value="problem">Problem</option><option value="maintenance">Maintenance</option><option value="supply">Supply</option><option value="facility">Facility</option></select>
              <select name="category" aria-label="Request category" defaultValue="other">{(configuration?.defaults.categories ?? ['other']).map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select>
              <select name="priority" aria-label="Request priority" defaultValue="normal">{(configuration?.defaults.priorities ?? ['normal']).map(value => <option key={value} value={value}>{value}</option>)}</select>
            </div>
            <CoreSuiteSection title="Location, routing, and response targets" description="Optional details for the team handling this request." defaultOpen={assetIssueDeepLink}>
            <div className="pds-grid-3"><select name="directoryOrganizationId" aria-label="Service client" defaultValue=""><option value="">No service client</option>{clients.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="directorySiteId" aria-label="Facility" defaultValue=""><option value="">No facility</option>{sites.map(row => <option key={row.id} value={row.id}>{row.organization?.name ? `${row.organization.name} · ` : ''}{row.name}</option>)}</select><select name="requesterContactId" aria-label="Requester contact" defaultValue=""><option value="">No requester contact</option>{contacts.map(row => <option key={row.id} value={row.id}>{row.firstName} {row.lastName}</option>)}</select></div>
            {assetIssueDeepLink && <div className="pds-route-context" role="status">Reporting an issue for the selected equipment. Confirm the equipment and enter only PHI-minimized operational details.</div>}
            {assetIssueDeepLink&&!exactIssueAsset&&<section className="pds-form"><p role="status">The linked equipment is not currently verified. No equipment issue can be created from this link until it is loaded.</p><button type="button" className="pds-secondary" disabled={Boolean(busy)||loading} onClick={()=>{setRequestedAssetId('');setAssetIssueDeepLink(false);setEquipmentPrep(null);setEquipmentPrepNotice('');}}>Continue without linked equipment</button></section>}
            {exactIssueAsset&&<section className="pds-form" aria-label="Prepare exact equipment issue"><strong>{exactIssueAsset.assetTag} | {exactIssueAsset.name}</strong><small>Recorded location: {exactIssueAsset.locationLabel||'Not recorded'} | version {exactIssueAsset.version}</small><button type="button" className="pds-secondary" disabled={Boolean(busy)||loading||!!equipmentPrep} onClick={event=>prepareEquipmentIssue(event.currentTarget.form)}>Use recorded equipment routing</button></section>}{equipmentPrep&&<button type="button" className="pds-secondary" disabled={Boolean(busy)} onClick={()=>{setEquipmentPrep(null);setEquipmentPrepNotice('Verified routing pin cleared. Review any manually retained details before creating an ordinary request.');}}>Clear verified equipment routing</button>}
            {equipmentPrepNotice&&<p role="status">{equipmentPrepNotice}</p>}
            {equipmentPrep&&!equipmentPrepCurrent()&&<p role="alert">The equipment source changed. Clear the verified routing and review current details.</p>}

            <div className="pds-grid-3"><input name="locationLabel" maxLength={120} aria-label="Operational location" placeholder="Operational location" /><select name="departmentId" aria-label="Department" defaultValue=""><option value="">No department</option>{configuration?.departments.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="assetId" aria-label="Operational equipment" value={requestedAssetId} aria-disabled={!!equipmentPrep} onChange={event => {if(!equipmentPrep)setRequestedAssetId(event.target.value);}}><option value="">No equipment</option>{assets.map(row => <option key={String(row.id)} value={String(row.id)}>{String(row.assetTag)} · {String(row.name)}</option>)}</select></div>
            <div className="pds-grid-3"><select name="queueId" aria-label="Service queue" defaultValue=""><option value="">Unqueued</option>{configuration?.queues.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="teamId" aria-label="Assigned team" defaultValue=""><option value="">No team</option>{configuration?.teams.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="slaPolicyId" aria-label="SLA policy" defaultValue=""><option value="">Default/no SLA</option>{configuration?.slaPolicies.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></div>
            </CoreSuiteSection>
            <label className="pds-check"><input type="checkbox" name="isPatientImpacting" /> Patient-care operations impacted (no patient details)</label>
            <label className="pds-ack"><input type="checkbox" name="phiAcknowledged" required /> I confirm this contains operational information only and no patient data or unnecessary PHI.</label>
            {createReference&&<section aria-label="Recover original request" className="pds-warning"><div><strong>Earlier creation needs confirmation</strong><span>Check the original saved request before sending a different ticket.</span></div><button type="button" disabled={Boolean(busy)} onClick={()=>void recoverCreated()}>Check original receipt</button><button type="button" disabled={Boolean(busy)} onClick={clearUnconfirmedCreation}>Clear reference after checking queue</button></section>}
            <button disabled={Boolean(busy)||!!createReference&&!pendingCreate.current||assetIssueDeepLink&&!exactIssueAsset||!!equipmentPrep&&!equipmentPrepCurrent()}><Plus size={14} /> Create ticket</button>
          </form> : <section className="pds-card"><Empty text="Ask a PulseDesk user or manager to create an operational ticket." /></section>}

        </div>
        <TicketDetail tickets={tickets} onOpenRelated={id=>void openFromDesk(id)} tenantKey={tenantKey} facilityHref={routeHref('/operations')} routedIntakeId={intakeReviewId} onRefreshIntake={()=>{setIntakeRevision(n=>n+1);if(detail&&lifetime.current.selectedId===detail.ticket.id){void loadAll();void loadTicket(detail.ticket.id);}}} detailLoading={detailLoading} detail={detailResponseScope.current === scope ? detail : null} busy={busy} attachments={attachments} attachmentsLoading={attachmentsLoading} attachmentFailures={attachmentFailures} onRetryAttachments={() => detail && detailResponseScope.current === scope && void loadAttachments(detail, lifetime.current.detail)} configuration={configuration} assignees={assignees} vendors={vendors} canWrite={canWriteModule} canManage={canManageModule} onUpdate={event => void updateTicket(event)} onReply={(event, visibility) => void sendMessage(event, visibility)} onTransition={action => void transition(action)} onEvaluate={() => detail && void mutate('SLA evaluation', () => moduleShellApi.pulsedesk.evaluateServiceTicketSla(detail.ticket.id), { detailId: detail.ticket.id })} onUpload={event => void uploadAttachment(event)} onVendor={event => {
          event.preventDefault(); if (!detail) return; const form = event.currentTarget; const data = new FormData(form); void mutate('Vendor coordination', () => moduleShellApi.pulsedesk.addVendorEngagement(detail.ticket.id, { vendorOrganizationId: data.get('vendorOrganizationId'), status: data.get('status'), referenceCode: data.get('referenceCode') }), { detailId: detail.ticket.id, reset: form });
        }} />
      </div>}

      {view === 'operations' && <div className="pds-ops-grid">
        <OperationCard icon={Activity} title="Operational equipment" count={assets.length} form={canWriteModule ? <form className="pds-form" onSubmit={createAsset}><input name="assetTag" required aria-label="Asset tag" placeholder="Asset tag" /><input name="name" required aria-label="Equipment name" placeholder="Equipment name" /><input name="equipmentType" required aria-label="Equipment type" defaultValue="operational_equipment" /><select name="status" aria-label="Equipment status"><option>active</option><option>maintenance</option><option>out_of_service</option><option>retired</option></select><select name="directoryOrganizationId" aria-label="Equipment service client" defaultValue=""><option value="">No service client</option>{clients.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="directorySiteId" aria-label="Equipment facility" defaultValue=""><option value="">No facility</option>{sites.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="departmentId" aria-label="Equipment department" defaultValue=""><option value="">No department</option>{configuration?.departments.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><button type="submit"><Plus size={13} /> Add equipment</button></form> : null} rows={assets.map(row => ({ id: String(row.id), title: `${row.assetTag} · ${row.name}`, meta: `${row.equipmentType} · ${row.status}` }))} followthrough={canWriteModule?<PulseDeskAssetLocation key={tenantKey+':asset-location'} tenantKey={tenantKey} records={assets} canManage={canManageModule} busy={Boolean(busy)||loading} issueHref={id=>routeHref('/assets/'+encodeURIComponent(id)+'/report-issue')} onSaved={()=>void loadAll()}/>:undefined} />
        <OperationCard icon={PackageCheck} title="Supply requests" count={supplyRequests.length} form={canWriteModule ? <form className="pds-form" onSubmit={createSupply}><input name="itemName" required aria-label="Supply item" placeholder="Supply item" /><input name="quantity" type="number" min={1} max={100000} defaultValue={1} aria-label="Supply quantity" /><select name="urgency" aria-label="Supply urgency"><option>normal</option><option>high</option><option>critical</option><option>low</option></select><select name="departmentId" aria-label="Supply department" defaultValue=""><option value="">No department</option>{configuration?.departments.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="ticketId" aria-label="Linked supply request ticket" defaultValue=""><option value="">No linked ticket</option>{tickets.map(row => <option key={row.id} value={row.id}>{row.humanId} · {row.summary}</option>)}</select><button type="submit"><Plus size={13} /> Request supply</button></form> : null} rows={supplyRequests.map(row => ({ id: String(row.id), title: `${row.quantity} × ${row.itemName}`, meta: `${row.status} · ${row.urgency}` }))} followthrough={canManageModule&&canWriteModule?<PulseDeskSupplyFollowThrough key={tenantKey+':supply-follow-through'} tenantKey={tenantKey} records={supplyRequests} busy={Boolean(busy)||loading} onSaved={()=>void loadAll()}/>:undefined} />
        <OperationCard icon={Wrench} title="Facility requests" count={facilityRequests.length} form={canWriteModule ? <form className="pds-form" onSubmit={createFacility}><input name="title" required aria-label="Facility need" placeholder="Facility need" /><input name="requestType" required aria-label="Facility request type" defaultValue="maintenance" /><input name="locationLabel" aria-label="Facility request location" placeholder="Location" /><select name="priority" aria-label="Facility request priority"><option>normal</option><option>high</option><option>critical</option><option>low</option></select><select name="directorySiteId" aria-label="Facility site" defaultValue=""><option value="">No facility</option>{sites.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="departmentId" aria-label="Facility department" defaultValue=""><option value="">No department</option>{configuration?.departments.filter(row => row.active).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><select name="ticketId" aria-label="Linked facility request ticket" defaultValue=""><option value="">No linked ticket</option>{tickets.map(row => <option key={row.id} value={row.id}>{row.humanId} · {row.summary}</option>)}</select><button type="submit"><Plus size={13} /> Create facility request</button></form> : null} rows={facilityRequests.map(row => ({ id: String(row.id), title: String(row.title), meta: `${row.requestType} · ${row.status}` }))} followthrough={canWriteModule?<PulseDeskFacilityWork key={tenantKey+':facility-work'} tenantKey={tenantKey} records={facilityRequests} assignees={assignees} busy={Boolean(busy)} onSaved={()=>void loadAll()}/>:undefined} />
      </div>}

      {view === 'knowledge' && <div className="pds-two"><PulseDeskKnowledgeDesk key={tenantKey+':knowledge-desk'} tenantKey={tenantKey} articles={knowledge} canManage={canManageModule && canWriteModule} busy={Boolean(busy)||loading} onSaved={()=>void loadAll()}/>{canManageModule && <form className="pds-card pds-form" onSubmit={createKnowledge}><Heading icon={Plus} title="Author knowledge" subtitle={PHI_WARNING} /><input name="title" required aria-label="Knowledge article title" placeholder="Article title" /><input name="summary" aria-label="Knowledge article summary" placeholder="Summary" /><textarea name="body" required aria-label="Operational procedure" placeholder="Operational procedure in plain text" /><select name="visibility" aria-label="Knowledge visibility"><option value="internal">Internal</option><option value="requester">Requester-visible</option></select><select name="status" aria-label="Knowledge status"><option value="draft">Draft</option><option value="published">Published</option></select><button type="submit">Save article</button></form>}</div>}

      {view === 'admin' && <div className="pds-two">
        <section className="pds-card"><Heading icon={Settings} title="Workflow configuration" subtitle="Manage queues, teams, lifecycle labels, SLA policies, and notification preferences." /><ConfigRows configuration={configuration} />
          {canWriteModule && preferences && <label className="pds-toggle"><input type="checkbox" checked={preferences.inAppEnabled !== false} onChange={event => void mutate('Notification preference update', async () => setPreferences(await moduleShellApi.pulsedesk.saveNotificationPreferences({ expectedVersion: preferences.version, inAppEnabled: event.target.checked, emailEnabled: Boolean(preferences.emailEnabled), eventPreferences: preferences.eventPreferences ?? {} })))} /> In-app ticket notifications</label>}
        </section>
        {canManageModule ? <section className="pds-stack"><form className="pds-card pds-form" onSubmit={createQueue}><Heading icon={UsersRound} title="Add queue" subtitle="Route incoming operational work to the right team." /><input name="name" required aria-label="Queue name" placeholder="Queue name" /><textarea name="description" aria-label="Queue purpose" placeholder="Queue purpose" /><button type="submit">Add queue</button></form><form className="pds-card pds-form" onSubmit={createSla}><Heading icon={Clock3} title="Add SLA policy" subtitle="Set elapsed-time response and resolution targets for your teams." /><input name="name" required aria-label="SLA policy name" placeholder="Policy name" /><div className="pds-grid-3"><input name="responseMinutes" aria-label="Response minutes" type="number" min={1} defaultValue={60} /><input name="resolutionMinutes" aria-label="Resolution minutes" type="number" min={1} defaultValue={480} /><input name="atRiskPercent" aria-label="At risk percent" type="number" min={1} max={99} defaultValue={80} /></div><label className="pds-check"><input type="checkbox" name="defaultPolicy" /> Workspace default</label><button type="submit">Add policy</button></form></section> : <section className="pds-card"><Empty text="Ask a workspace manager for access to these settings." /></section>}
      </div>}
    </section>
  );
}

function Heading({ icon: Icon, title, subtitle }: { icon: React.ElementType; title: string; subtitle: string }) { return <header className="pds-heading"><Icon size={18} /><div><h3>{title}</h3><p>{subtitle}</p></div></header>; }
function Empty({ text }: { text: string }) { return <div className="pds-empty">{text}</div>; }
function Dashboard({ dashboard, tickets, requestHref, routeHref, canManage, showWorkday }: { dashboard: PulseDeskServiceDashboard; tickets: PulseDeskServiceTicket[]; requestHref: (id: string) => string; routeHref: (path: string) => string; canManage: boolean; showWorkday: boolean }) {
  const workday = buildPulseDeskWorkday(dashboard, tickets, canManage);
  const metrics = [['Open tickets', dashboard.metrics.openTickets], ['At risk', dashboard.metrics.atRisk], ['Overdue', dashboard.metrics.overdue], ['Operational equipment', dashboard.metrics.operationalAssets], ['Pending supplies', dashboard.metrics.pendingSupplyRequests], ['Facility requests', dashboard.metrics.openFacilityRequests], ['Time logged', `${dashboard.metrics.timeMinutes} min`]];
  const hrefFor = (href: string) => href.startsWith('/requests/') ? requestHref(href.slice('/requests/'.length)) : routeHref(href);
  const trainingTicket = tickets.find(ticket => ['resolved', 'closed'].includes(ticket.status));
  return <div className="pds-stack">
    {showWorkday && <CoreSuiteWorkdayBrief moduleId="pulsedesk" eyebrow="Today · operational pressure" brief={workday} hrefFor={hrefFor} />}
    {trainingTicket && <CoreSuiteSection title="Reuse a resolved issue for training" description="Review an unpublished practice exercise for your team."><OutcomeWorkflowAction
      workflowKey="support.resolved_to_faultlinelab"
      aggregateId={trainingTicket.id}
      sourceVersion={trainingTicket.version}
      sourceDeepLink={`/modules/pulsedesk/tickets/${trainingTicket.id}`}
      sourceModuleSlug="pulsedesk"
      sourceType="pulsedesk_request"
      sourceKind="ticket"
      payload={{ authorApproved: true, privacyReviewed: true }}
      title="Turn a resolved operations issue into team practice"
      description={`Reuse the lesson from ${trainingTicket.humanId} without copying the request into a separate training tool.`}
      destinationLabel="FaultlineLab"
      actionLabel="Preview training exercise"
      confirmationText="Create an unpublished training draft with common identifiers masked. I have reviewed this operations request and confirm it contains no patient or clinical information; a trainer must complete a full privacy and accuracy review before publication."
      disabled={!canManage}
      disabledReason={!canManage ? 'A PulseDesk workspace manager must approve this training draft.' : undefined}
      previewItems={[
        { label: 'Operations training scenario', detail: 'The request and resolution become a draft learner briefing' },
        { label: 'Privacy review checkpoint', detail: 'The draft remains unpublished until a trainer checks for any private data the basic masking cannot identify' },
      ]}
      testId="pulsedesk-create-training-exercise"
    /></CoreSuiteSection>}
    <CoreSuiteSection title="Operational totals and recent work" description="Response pressure, equipment, supplies, and request history." defaultOpen={!showWorkday}>
    <div className="pds-metrics">{metrics.map(([label, value]) => <article key={label}><span>{label}</span><strong>{value}</strong></article>)}</div>
    <section className="pds-card"><Heading icon={Activity} title="Current operational work" subtitle={`Updated ${formatDate(dashboard.generatedAt)}.`} />{tickets.slice(0, 8).map(ticket => <a className="pds-row-button" key={ticket.id} href={requestHref(ticket.id)}><span><strong>{ticket.humanId}</strong> {ticket.summary}</span><small>{ticket.status} · {ticket.priority} · SLA {ticket.sla.state}</small></a>)}</section>
    </CoreSuiteSection>
  </div>;
}

function StateBadge({kind,value}:{kind:'status'|'priority'|'sla';value:string}){
 const tone=kind==='sla'?(value==='overdue'?'danger':value==='at_risk'?'warning':value==='met'?'success':'info'):kind==='priority'?(value==='critical'?'danger':value==='high'?'warning':'neutral'):['resolved','closed'].includes(value)?'success':value.startsWith('waiting_')?'warning':value==='escalated'?'danger':'info';
 return <span className={`pds-state-badge ${tone}`} aria-label={`${kind==='sla'?'SLA':kind}: ${value.replaceAll('_',' ')}`}><span aria-hidden="true"/>{kind==='sla'?'SLA ':''}{value.replaceAll('_',' ')}</span>;
}
function TicketDetail({ tickets,onOpenRelated,tenantKey,facilityHref,routedIntakeId,onRefreshIntake,detailLoading, detail, busy, attachments, attachmentsLoading, attachmentFailures, onRetryAttachments, configuration, assignees, vendors, canWrite, canManage, onUpdate, onReply, onTransition, onEvaluate, onUpload, onVendor }: {
  tickets:PulseDeskServiceTicket[];onOpenRelated:(id:string)=>void;tenantKey:string;facilityHref:string;routedIntakeId:string;onRefreshIntake:()=>void;detailLoading: boolean; detail: PulseDeskServiceTicketDetail | null; busy: string; attachments: Array<Record<string, unknown>>;
  attachmentsLoading: boolean; attachmentFailures: string[]; onRetryAttachments: () => void; configuration: PulseDeskServiceConfiguration | null; assignees: PulseDeskAssignee[]; vendors: DirectoryOrganization[];
  canWrite: boolean; canManage: boolean;
  onUpdate: (event: FormEvent<HTMLFormElement>) => void; onReply: (event: FormEvent<HTMLFormElement>, visibility: 'requester' | 'internal') => void; onTransition: (action: string) => void; onEvaluate: () => void; onUpload: (event: FormEvent<HTMLFormElement>) => void; onVendor: (event: FormEvent<HTMLFormElement>) => void;
}) {
  if (detailLoading) return <aside className="pds-card pds-detail" role="status" aria-busy="true">Loading selected ticket.</aside>;
  if (!detail) return <aside className="pds-card pds-detail"><Empty text="Select a ticket to view its details, history, and next actions." /></aside>;
  const {ticket}=detail;
  const internal=canWrite&&detail.capabilities.canViewInternal&&!ticket.archivedAt;
  const assignedName=assignees.find(person=>person.id===ticket.assignedToUserId)?.name;
  return <aside id="pds-selected-ticket" tabIndex={-1} className="pds-card pds-detail" data-testid="pulsedesk-ticket-workspace">
    <div className="pds-selected-head"><button type="button" className="pds-secondary" onClick={()=>focusDeskPanel('pds-ticket-queue')}><ArrowLeft size={15}/> Return to queue</button><small>{ticket.humanId} · v{ticket.version}</small></div>
    <Heading icon={Inbox} title={`${ticket.humanId} · ${ticket.summary}`} subtitle={ticket.archivedAt?'Archived request':'Operational request details'}/>
    <section className="pds-status-grid" aria-label="Current request status"><article><span><Activity size={14}/> Work stage</span><StateBadge kind="status" value={ticket.status}/></article><article><span><AlertTriangle size={14}/> Priority</span><StateBadge kind="priority" value={ticket.priority}/></article><article><span><Clock3 size={14}/> SLA status</span><StateBadge kind="sla" value={ticket.sla.state}/></article><article><span><UserRound size={14}/> Assignment</span><strong>{ticket.assignedToUserId?(assignedName||'Assigned operator'):'Unassigned'}</strong></article></section>
    <p className="pds-description">{ticket.description||'No additional operational description.'}</p><div className="pds-chips"><span>Created {formatDate(ticket.createdAt)}</span><span>Response due {formatDate(ticket.responseDueAt)}</span><span>Resolution due {formatDate(ticket.resolutionDueAt)}</span></div>
    <nav className="pds-detail-nav" aria-label="Selected request work sections">{internal&&<><button type="button" onClick={()=>focusDeskPanel('pds-next-action')}><Activity size={16}/> Next action</button><button type="button" className="pds-secondary" onClick={()=>focusDeskPanel('pds-shift-handoff')}><ClipboardList size={16}/> Shift handoff</button></>}<button type="button" className="pds-secondary" onClick={()=>focusDeskPanel('pds-conversation')}><MessageSquare size={16}/> Conversation</button><button type="button" className="pds-secondary" onClick={()=>focusDeskPanel('pds-evidence')}><FileUp size={16}/> History & evidence</button></nav>
    {canWrite && detail.capabilities.canViewInternal && ticket.status==='new' && (routedIntakeId===ticket.id||ticket.locationLabel==='CallCommand intake') && <PulseDeskCallIntakeReview key={tenantKey+':call-intake:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} configuration={configuration} canWrite={canWrite} busy={Boolean(busy)} routedIntent={routedIntakeId===ticket.id} onSaved={onRefreshIntake}/>}
    {internal&&<section id="pds-next-action" tabIndex={-1} className="pds-focus-section"><h4>Next operational action</h4><p className="pds-muted">Choose the actual stage. Review the assignment and resolution controls immediately below.</p>    {canWrite && detail.capabilities.canViewInternal && !ticket.archivedAt&&<PulseDeskWorkStatus key={tenantKey+':work-status:'+ticket.id+':'+ticket.version} ticket={ticket} busy={Boolean(busy)} onTransition={onTransition}/>}
</section>}
    {canWrite&&canManage&&detail.capabilities.canManage&&!ticket.archivedAt&&!['resolved','closed'].includes(ticket.status)&&<PulseDeskAssignmentDesk tenantKey={tenantKey} key={tenantKey+':routing:'+ticket.id+':'+ticket.version} ticket={ticket} history={detail.assignments??[]} configuration={configuration} assignees={assignees} busy={Boolean(busy)} onSaved={onRefreshIntake}/>}
    {canManage&&detail.capabilities.canManage&&!ticket.archivedAt&&<PulseDeskEscalationClearance key={tenantKey+':escalation-clearance:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} busy={Boolean(busy)} onSaved={onRefreshIntake}/>}
    {canWrite&&detail.capabilities.canViewInternal&&!ticket.archivedAt&&<PulseDeskAssignedDecision key={tenantKey+':assigned-decision:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} busy={Boolean(busy)} onSaved={onRefreshIntake}/>}
    {canWrite&&detail.capabilities.canViewInternal&&!ticket.archivedAt&&<PulseDeskResolutionReview key={tenantKey+':resolution-review:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} busy={Boolean(busy)} onSaved={onRefreshIntake}/>}
    {canWrite && detail.capabilities.canViewInternal && <div className="pds-actions"><button type="button" className="pds-secondary" onClick={onEvaluate}>Evaluate SLA</button>{ticket.status !== 'resolved' && ticket.status !== 'closed' && <button type="button" onClick={() => onTransition('resolve')}>Resolve</button>}{ticket.status === 'resolved' && <button type="button" onClick={() => onTransition('close')}>Close</button>}{(ticket.status === 'resolved' || ticket.status === 'closed') && <button type="button" onClick={() => onTransition('reopen')}>Reopen</button>}{canManage && detail.capabilities.canManage && !ticket.archivedAt && <button type="button" className="pds-danger" onClick={() => onTransition('archive')}>Archive</button>}</div>}
    {internal&&<section id="pds-shift-handoff" tabIndex={-1} className="pds-focus-section"><h4>Shift handoff</h4><PulseDeskInternalHandoff key={tenantKey+':internal-handoff:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} busy={Boolean(busy)} onSaved={onRefreshIntake}/></section>}
    {canWrite && detail.capabilities.canViewInternal && <form key={`${ticket.id}-${ticket.version}`} className="pds-form" onSubmit={onUpdate}><h4>Edit operational ticket</h4><input name="summary" aria-label="Updated request summary" required minLength={5} maxLength={160} defaultValue={ticket.summary} /><textarea name="description" aria-label="Updated operational context" maxLength={10000} defaultValue={ticket.description} /><div className="pds-grid-3"><select name="priority" aria-label="Updated priority" defaultValue={ticket.priority}>{configuration?.defaults.priorities.map(value => <option key={value}>{value}</option>)}</select><select name="category" aria-label="Updated category" defaultValue={ticket.category}>{configuration?.defaults.categories.map(value => <option key={value}>{value}</option>)}</select><select name="ticketTypeKey" aria-label="Updated request type" defaultValue={ticket.ticketTypeKey}>{configuration?.defaults.types.map(value => <option key={value}>{value}</option>)}</select></div><input name="locationLabel" aria-label="Updated operational location" maxLength={120} defaultValue={ticket.locationLabel ?? ''} placeholder="Operational location" /><label className="pds-ack">{PHI_WARNING}</label><button disabled={Boolean(busy)}>Save ticket changes</button></form>}
    <section id="pds-conversation" tabIndex={-1} className="pds-focus-section"><h4>Conversation and internal work</h4>{detail.messages.length ? detail.messages.map(message => <article key={message.id} className={`pds-message ${message.visibility}`}><strong>{message.visibility === 'internal' ? 'Internal note' : 'Requester-visible reply'}</strong><p>{message.body}</p><small>{formatDate(message.createdAt)}</small></article>) : <Empty text="No replies or internal notes yet." />}</section>
    {canWrite && <form className="pds-form" onSubmit={event => onReply(event, 'requester')}><textarea name="body" required aria-label="Requester-visible operational reply" placeholder="Requester-visible operational reply" /><label className="pds-ack">{PHI_WARNING}</label><button type="submit">Add requester-visible reply</button></form>}
    {canWrite && detail.capabilities.canViewInternal && <><form className="pds-form" onSubmit={event => onReply(event, 'internal')}><textarea name="body" required aria-label="Internal service-team note" placeholder="Internal service-team note" /><label className="pds-ack">Internal notes are never returned to requester/viewer roles. {PHI_WARNING}</label><button type="submit">Add internal note</button></form></>}
    {canWrite&&detail.capabilities.canViewInternal&&!ticket.archivedAt&&!['resolved','closed'].includes(ticket.status)&&<PulseDeskLinkedFacilityIntake key={tenantKey+':facility-intake:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} busy={Boolean(busy)} operationsHref={facilityHref}/>}
    {canWrite&&detail.capabilities.canViewInternal&&!ticket.archivedAt&&!['resolved','closed'].includes(ticket.status)&&<PulseDeskKnowledgeOutcome key={tenantKey+':knowledge-outcome:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} busy={Boolean(busy)} onSaved={onRefreshIntake}/>}
    {canWrite&&detail.capabilities.canViewInternal&&!ticket.archivedAt&&<PulseDeskTicketRelationships key={tenantKey+':ticket-relations:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} tickets={tickets} busy={Boolean(busy)} onSaved={onRefreshIntake} onOpen={onOpenRelated}/>}

    {canWrite&&detail.capabilities.canViewInternal&&!ticket.archivedAt&&<PulseDeskWorkTime key={tenantKey+':work-time:'+ticket.id+':'+ticket.version} tenantKey={tenantKey} ticket={ticket} entries={detail.timeEntries??[]} busy={Boolean(busy)} onSaved={onRefreshIntake}/>}
    <section id="pds-evidence" tabIndex={-1} className="pds-focus-section"><h4>Activity timeline</h4>{detail.events.map(event => <article className="pds-timeline" key={event.id}><Tag size={13} /><span>{event.eventType.replaceAll('_', ' ')}</span><small>{formatDate(event.createdAt)}</small></article>)}</section>
    <section aria-label="Ticket attachments"><h4>Attachments</h4>{attachmentsLoading && <p role="status">Checking attachments…</p>}{attachmentFailures.length > 0 && <div className="pds-warning"><div><strong role="status">{attachmentFailures.join(' and ')} attachments unavailable.</strong><span>You can keep working on this ticket.</span></div><button type="button" onClick={onRetryAttachments}>Retry attachments</button></div>}{canWrite && <form className="pds-inline" onSubmit={onUpload}><input name="file" aria-label="Attachment file" type="file" required /><select name="visibility" aria-label="Attachment visibility"><option value="requester">Requester-visible</option>{detail.capabilities.canViewInternal && <option value="internal">Internal</option>}</select><button type="submit"><FileUp size={13} /> Upload</button></form>}{attachments.length ? attachments.map(file => <div className="pds-row" key={String(file.id)}><strong>{String(file.original_name ?? file.originalName ?? 'Attachment')}</strong><small>{String(file.visibility)} · {String(file.scan_status ?? file.scanStatus ?? 'scan pending')}</small></div>) : !attachmentsLoading && attachmentFailures.length === 0 && <Empty text="No attachments." />}</section>
    {canWrite&&detail.capabilities.canViewInternal&&<PulseDeskVendorFollowThrough key={tenantKey+':vendor-followthrough:'+ticket.id} tenantKey={tenantKey} ticket={ticket} records={detail.vendorEngagements??[]} vendors={vendors} busy={Boolean(busy)} onSaved={onRefreshIntake}/>}
    {canWrite && detail.capabilities.canViewInternal && <form className="pds-form" onSubmit={onVendor}><h4>Vendor coordination</h4><select name="vendorOrganizationId" aria-label="Vendor organization" required defaultValue=""><option value="" disabled>Select a shared Directory vendor</option>{vendors.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><div className="pds-grid-3"><select name="status" aria-label="Vendor engagement status"><option>requested</option><option>acknowledged</option><option>scheduled</option><option>waiting</option><option>completed</option><option>cancelled</option></select><input name="referenceCode" aria-label="Vendor reference" placeholder="Vendor reference" /></div><button type="submit">Add vendor engagement</button></form>}
  </aside>;
}

function OperationCard({ icon, title, count, form, rows, followthrough }: { icon: React.ElementType; title: string; count: number; form: React.ReactNode; rows: Array<{ id: string; title: string; meta: string }>; followthrough?:React.ReactNode }) { return <section className="pds-card"><Heading icon={icon} title={`${title} (${count})`} subtitle={PHI_WARNING} />{form}{followthrough??<div className="pds-list">{rows.length ? rows.slice(0, 20).map(row => <article className="pds-row" key={row.id}><strong>{row.title}</strong><small>{row.meta}</small></article>) : <Empty text={`No ${title.toLowerCase()} yet.`} />}</div>}</section>; }
const operationalActions:Record<string,readonly string[]>={
 new:['triage','in_progress'],triage:['in_progress','waiting_department','waiting_vendor','escalated'],
 assigned:['triage','in_progress','waiting_department','waiting_vendor','escalated'],
 waiting_department:['triage','in_progress','escalated'],waiting_vendor:['triage','in_progress','escalated'],
 in_progress:['waiting_department','waiting_vendor','escalated'],escalated:['in_progress','waiting_department','waiting_vendor'],
};
const workLabels:Record<string,string>={triage:'Return to triage',in_progress:'Start or resume work',waiting_department:'Waiting on department',waiting_vendor:'Waiting on vendor',escalated:'Escalate for follow-up'};
function PulseDeskWorkStatus({ticket,busy,onTransition}:{ticket:PulseDeskServiceTicket;busy:boolean;onTransition:(action:string)=>void}){
 const [next,setNext]=useState(''),[review,setReview]=useState(false);
 const options=operationalActions[ticket.status]??[];
 if(!options.length)return null;
 return <section aria-label="Operational next action" style={{display:'grid',gap:8}}>
  <h4>Move work to its next stage</h4>
  <p>Record the current operational stage without resolving the ticket. This does not assign a technician, contact a vendor, or send a message.</p>
  <label>Next operational status <select value={next} disabled={busy||review} onChange={event=>setNext(event.target.value)}>
   <option value="">Choose the next work stage</option>{options.map(action=><option key={action} value={action}>{workLabels[action]}</option>)}
  </select></label>
  {!review?<button type="button" disabled={busy||!options.includes(next)} onClick={()=>setReview(true)}>Review work status change</button>:
   <div role="group" aria-label="Review exact ticket work status">
    <p>{ticket.humanId}: {ticket.status.replaceAll('_',' ')} to {next.replaceAll('_',' ')}. The current assignment and SLA policy are unchanged.</p>
    <button type="button" disabled={busy||!options.includes(next)} onClick={()=>{setReview(false);setNext('');onTransition(next);}}>Confirm work status</button>
    <button type="button" className="pds-secondary" disabled={busy} onClick={()=>setReview(false)}>Cancel work status review</button>
   </div>}
 </section>;
}
function ConfigRows({ configuration }: { configuration: PulseDeskServiceConfiguration | null }) { if (!configuration) return <Empty text="Configuration unavailable." />; return <div className="pds-config"><div><strong>Queues</strong><span>{configuration.queues.map(row => row.name).join(', ') || 'None'}</span></div><div><strong>Teams</strong><span>{configuration.teams.map(row => row.name).join(', ') || 'None'}</span></div><div><strong>SLA policies</strong><span>{configuration.slaPolicies.map(row => `${row.name} (${row.responseMinutes}/${row.resolutionMinutes} min)`).join(', ') || 'None'}</span></div><div><strong>Lifecycle</strong><span>{configuration.defaults.statuses.join(' → ')}</span></div></div>; }

const css = `
.pds-desk-banner{display:grid;grid-template-columns:72px minmax(0,1fr);gap:12px;align-items:center;background:#edf6fa;border:1px solid #bbdce9;border-radius:12px;padding:14px}.pds-desk-banner img{width:72px;height:72px;border-radius:10px;object-fit:cover}.pds-desk-banner h3{font-size:19px;line-height:1.25;margin:3px 0}.pds-desk-banner small{color:#25576d;font-weight:700}.pds-desk-banner p{color:#39566a;font-size:13px;line-height:1.45;margin:0}.pds-desk-nav{grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap}.pds-desk-nav button,.pds-detail-nav button,.pds-selected-head button{min-height:44px}.pds-selected-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;color:#51697c}.pds-status-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.pds-status-grid article{min-width:0;overflow-wrap:anywhere;display:grid;gap:6px;align-content:start;padding:10px;border:1px solid #d5e2e8;border-radius:10px;background:#f8fbfc}.pds-status-grid article>span:first-child{font-size:12px;color:#51697c;display:flex;align-items:center;gap:5px}.pds-status-grid strong{font-size:14px}.pds-state-badge{display:inline-flex;align-items:center;gap:5px;width:fit-content;max-width:100%;border-radius:6px;padding:3px 7px;font-size:12px;font-weight:700;text-transform:capitalize;white-space:normal}.pds-state-badge>span{width:7px;height:7px;border-radius:50%;background:currentColor;flex-shrink:0}.pds-state-badge.info{background:#e3f1fa;color:#16577b}.pds-state-badge.warning{background:#fff1d0;color:#795105}.pds-state-badge.danger{background:#fde8e5;color:#9e281e}.pds-state-badge.success{background:#e5f6eb;color:#23613b}.pds-state-badge.neutral{background:#ebf0f3;color:#445b6c}.pds-ticket-badges{display:flex;flex-wrap:wrap;gap:5px}.pds-ticket>button{min-width:0;min-height:52px;overflow-wrap:anywhere}.pds-detail-nav{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.pds-detail-nav button{justify-content:flex-start;white-space:normal;text-align:left;min-width:0}.pds-detail-nav svg{flex-shrink:0}.pds-focus-section{display:grid;gap:8px;min-width:0;scroll-margin-top:16px}.pds-focus-section:focus,.pds-card[tabindex]:focus{outline:2px solid #0b719d;outline-offset:2px}.pds-muted{color:#51697c;font-size:13px;line-height:1.45;margin:0}.pds-handoff-guide{display:grid;gap:6px;padding:9px;background:#edf6fa;border-radius:8px;font-size:12px;color:#24556d}.pds-handoff-guide strong{font-size:14px}.pds-handoff-status{border-left:3px solid #0782b3;padding:10px;background:#eef7fb;border-radius:7px;overflow-wrap:anywhere}.pds-handoff-status.warning{border-color:#b77913;background:#fff6e0}.pds-handoff-status.success{border-color:#27814f;background:#edf9f0}.pds-handoff-status p{margin:6px 0}.pds-handoff-section{min-width:0;overflow-wrap:anywhere}.pds-handoff-section summary{min-height:44px;display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:750;color:#17445c}.pds-handoff-section summary svg{flex-shrink:0}.pds-handoff-section summary::after{content:'+';margin-left:auto;font-size:18px}.pds-handoff-section[open] summary::after{content:'−'}.pds-handoff-section button{min-height:44px;white-space:normal}.pds-handoff-section textarea{width:100%;box-sizing:border-box}.pds-handoff-section label{min-width:0}.pds-handoff-section select{width:100%}
@media(max-width:700px){.pds-desk-banner{grid-template-columns:56px minmax(0,1fr);padding:10px}.pds-desk-banner img{width:56px;height:56px}.pds-desk-banner h3{font-size:16px}.pds-desk-nav button{flex:1 1 auto}.pds-detail{min-width:0}.pds-status-grid article{padding:8px}.pds-detail-nav button{font-size:13px}}

.pds{display:grid;gap:14px;color:#102033}.pds *{box-sizing:border-box}.pds button,.pds input,.pds select,.pds textarea{font:inherit}.pds button{border:0;border-radius:7px;background:#0277a8;color:#fff;padding:9px 12px;font-weight:750;cursor:pointer;display:inline-flex;gap:6px;align-items:center;justify-content:center}.pds button:disabled{opacity:.55;cursor:not-allowed}.pds-secondary{background:#e8f3f8!important;color:#17445c!important}.pds-danger{background:#b42318!important}.pds-warning,.pds-error,.pds-success{display:flex;gap:10px;align-items:flex-start;border-radius:9px;padding:12px}.pds-warning{background:#fff7df;border:1px solid #f0c96d;color:#664700}.pds-warning div{display:grid;gap:3px}.pds-warning span{font-size:12px}.pds-error{background:#fff0ee;border:1px solid #f4a7a0;color:#8f1d14}.pds-success{background:#ebf9ef;border:1px solid #9ed8ad;color:#176b31}.pds-toolbar,.pds-tabs,.pds-actions,.pds-bulk,.pds-filters,.pds-inline,.pds-chips{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.pds-toolbar{justify-content:space-between}.pds-tabs button{background:#edf5f9;color:#245069;text-transform:capitalize}.pds-tabs button[aria-selected=true]{background:#075985;color:#fff}.pds-card{background:#fff;border:1px solid rgba(34,86,120,.16);border-radius:10px;padding:15px;box-shadow:0 8px 22px rgba(25,73,102,.05)}.pds-heading{display:flex;gap:10px;align-items:flex-start;margin-bottom:12px}.pds-heading h3{margin:0;font-size:16px}.pds-heading p{margin:3px 0 0;color:#5b7087;font-size:12px;line-height:1.45}.pds-stack{display:grid;gap:14px}.pds-form{display:grid;gap:9px}.pds input,.pds select,.pds textarea{border:1px solid #bed0da;border-radius:7px;padding:9px 10px;background:#fff;color:#102033;min-width:0}.pds textarea{min-height:72px;resize:vertical}.pds-grid-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.pds-check,.pds-ack,.pds-toggle{font-size:12px;color:#4c6479;display:flex;gap:7px;align-items:flex-start}.pds-check input,.pds-ack input,.pds-toggle input{width:auto}.pds-ack{background:#f9f3df;border-radius:6px;padding:8px;color:#6b5008}.pds-route-context{background:#e8f6fb;border:1px solid #8ec8df;border-radius:7px;color:#17445c;font-size:12px;line-height:1.45;padding:9px 10px}.pds-ticket-layout{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(360px,.8fr);gap:14px;align-items:start}.pds-list{display:grid;gap:7px;margin-top:10px}.pds-ticket{display:flex;align-items:center;gap:7px;border:1px solid #d4e0e6;border-radius:8px;padding:5px}.pds-ticket.selected{border-color:#0ea5e9;background:#f0faff}.pds-ticket>button{background:transparent;color:#17384c;display:grid;text-align:left;justify-content:stretch;flex:1}.pds-ticket small,.pds-row small,.pds-row-button small{color:#6a8092}.pds-filters input{flex:1}.pds-detail{position:sticky;top:12px;max-height:calc(100vh - 30px);overflow:auto;display:grid;gap:13px}.pds-detail h4{margin:10px 0 6px}.pds-description{white-space:pre-wrap;color:#39566a}.pds-chips span{font-size:11px;background:#edf5f8;border-radius:999px;padding:5px 8px;color:#31586e}.pds-message{border-left:3px solid #0ea5e9;background:#f3faff;padding:9px;border-radius:0 7px 7px 0;margin:6px 0}.pds-message.internal{border-color:#d97706;background:#fff8e8}.pds-message p{white-space:pre-wrap;margin:5px 0}.pds-message small{color:#6b7e8d}.pds-timeline{display:grid;grid-template-columns:auto 1fr auto;gap:7px;align-items:center;padding:6px 0;border-bottom:1px solid #edf1f3;font-size:12px}.pds-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}.pds-metrics article{background:#fff;border:1px solid #d5e2e8;border-radius:9px;padding:13px;display:grid;gap:5px}.pds-metrics span{font-size:12px;color:#587084}.pds-metrics strong{font-size:22px}.pds-row-button{display:grid!important;width:100%;background:#f5f9fb!important;color:#17384c!important;text-align:left!important;justify-content:stretch!important;margin-top:6px}.pds-row{display:grid;gap:3px;border-bottom:1px solid #edf1f3;padding:8px 0}.pds-row p{margin:2px 0;color:#51697c}.pds-ops-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.pds-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start}.pds-empty{padding:18px;text-align:center;color:#6d8192;background:#f6f9fa;border-radius:8px}.pds-config{display:grid;gap:8px}.pds-config div{display:grid;gap:3px;padding:8px;border-bottom:1px solid #edf1f3}.pds-config span{font-size:12px;color:#5a7285}.pds-loading{display:flex;gap:9px;align-items:center;padding:18px;color:#45677c}.pds-spin{animation:pds-spin 1s linear infinite}@keyframes pds-spin{to{transform:rotate(360deg)}}
@media(max-width:1100px){.pds-ticket-layout,.pds-ops-grid{grid-template-columns:1fr}.pds-detail{position:static;max-height:none}.pds-metrics{grid-template-columns:repeat(2,1fr)}}@media(max-width:700px){.pds-grid-3,.pds-two,.pds-metrics{grid-template-columns:1fr}.pds-toolbar{align-items:stretch}.pds-tabs{display:grid;grid-template-columns:repeat(2,1fr)}.pds-inline>*{width:100%}}
`;
