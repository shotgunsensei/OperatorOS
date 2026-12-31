'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import TechDeckDocumentEditor from './TechDeckDocumentEditor';
import {exactOpenedDocument,replaceRequestedDocument,readClientDirectory} from './techdeck-exact-document';
import TechDeckScriptOpsSource from './TechDeckScriptOpsSource';
import TechDeckScriptOpsGuide, { isScriptOpsRunbookDetail } from './TechDeckScriptOpsGuide';
import { AlertTriangle, BarChart3, CheckCircle2, Clock3, Download, FileCheck2, GitBranch, Network, Plus, RefreshCw, ServerCog, ShieldCheck } from 'lucide-react';
import {
  directoryApi,
  moduleShellApi,
  type DirectoryOrganization,
  type TechDeckAsset,
  type TechDeckAssetHealth,
  type TechDeckAssetType,
  type TechDeckDocument,
  type TechDeckEvidence,
  type TechDeckReport,
  type TechDeckWorkspaceResponse,
} from '@/lib/auth';

export type TechDeckOperationsArea = 'inventory' | 'network' | 'lifecycle' | 'documentation' | 'runbooks' | 'evidence' | 'reports' | 'time';

interface Props { tenantKey: string; canWrite: boolean; canApprove: boolean; area: TechDeckOperationsArea; recordId?: string; resolutionHrefFor?: (path: string) => string }

const assetTypes: TechDeckAssetType[] = ['server', 'workstation', 'firewall', 'switch', 'access_point', 'vlan', 'subnet', 'ip_address', 'public_ip', 'application', 'domain', 'license', 'certificate', 'credential_reference', 'other'];
const healthOptions: TechDeckAssetHealth[] = ['unknown', 'healthy', 'warning', 'critical', 'offline'];
const blankItem = { name: '', type: 'server' as TechDeckAssetType, hostname: '', ipAddress: '', cidr: '', vlanNumber: '', directoryOrganizationId: '' };
const blankDocument = { title: '', pageType: 'documentation', content: '', summary: '', directoryOrganizationId: '' };
const documentPath = (row: Pick<TechDeckDocument, 'id' | 'pageType'>) => `${row.pageType === 'runbook' ? '/runbooks/' : '/documentation/'}${encodeURIComponent(row.id)}`;
const blankEvidence = { title: '', evidenceType: 'observation', summary: '', configurationItemId: '' };
type RequestedRecord = { kind: 'configuration' | 'document' | 'evidence' | 'report'; id: string };
type RequestedRecordValue = TechDeckAsset | TechDeckDocument | TechDeckEvidence | TechDeckReport;

function routeRecord(): RequestedRecord | null {
  if (typeof window === 'undefined') return null;
  const path = window.location.pathname;
  const matchers: Array<[RequestedRecord['kind'], RegExp]> = [
    ['configuration', /\/(?:assets|inventory)\/([a-z0-9-]+)\/?$/],
    ['document', /\/(?:documents|documentation|runbooks|kb|knowledge-base)\/([a-z0-9-]+)\/?$/],
    ['evidence', /\/evidence\/(?!upload(?:\/|$))([a-z0-9-]+)\/?$/],
    ['report', /\/reports\/([a-z0-9-]+)\/?$/],
  ];
  for (const [kind, pattern] of matchers) {
    const match = path.match(pattern);
    if (match) return { kind, id: match[1] };
  }
  return null;
}

function message(error: unknown): string {
  if (error && typeof error === 'object') {
    if ('error' in error && typeof error.error === 'string') return error.error;
    if ('message' in error && typeof error.message === 'string') return error.message;
  }
  return 'The TechDeck operation could not be completed.';
}

function requestedRecordFor(area: TechDeckOperationsArea, recordId?: string): RequestedRecord | null {
  if (!recordId) return routeRecord();
  if (['inventory', 'network', 'lifecycle'].includes(area)) return { kind: 'configuration', id: recordId };
  if (['documentation', 'runbooks'].includes(area)) return { kind: 'document', id: recordId };
  if (area === 'evidence') return { kind: 'evidence', id: recordId };
  if (area === 'reports') return { kind: 'report', id: recordId };
  return null;
}

function getRequestedRecord(record: RequestedRecord): Promise<RequestedRecordValue> {
  if (record.kind === 'configuration') return moduleShellApi.techdeck.getConfigurationItem(record.id);
  if (record.kind === 'document') return moduleShellApi.techdeck.getDocument(record.id);
  if (record.kind === 'evidence') return moduleShellApi.techdeck.getEvidence(record.id);
  return moduleShellApi.techdeck.getReport(record.id);
}

// An exact detail response is the authority for an opened record. Never
// substitute a list summary when that detail is refused, stale or mismatched.
function replaceExactRecord<T extends { id: string }>(rows: T[], id: string, detail: T | null): T[] {
  const rest = rows.filter(row => row.id !== id);
  return detail ? [detail, ...rest] : rest;
}
function openedAsset(value: RequestedRecordValue | null, id: string, tenant: string): TechDeckAsset | null {
  if (!value || value.id !== id || !('tenantId' in value) || value.tenantId !== tenant || !('name' in value) ||
      !('type' in value) || !('health' in value) || !('version' in value) || typeof value.name !== 'string' ||
      typeof value.type !== 'string' || typeof value.health !== 'string' || !Number.isSafeInteger(value.version)) return null;
  return value as TechDeckAsset;
}
function openedEvidence(value: RequestedRecordValue | null, id: string): TechDeckEvidence | null {
  if (!value || value.id !== id || !('evidenceType' in value) || !('title' in value) ||
      typeof value.evidenceType !== 'string' || typeof value.title !== 'string' ||
      !('createdAt' in value) || typeof value.createdAt !== 'string') return null;
  return value as TechDeckEvidence;
}
function openedReport(value: RequestedRecordValue | null, id: string): TechDeckReport | null {
  if (!value || value.id !== id || !('reportType' in value) || !('snapshot' in value) ||
      !('name' in value) || typeof value.name !== 'string' || typeof value.reportType !== 'string' ||
      !value.snapshot || typeof value.snapshot !== 'object' || Array.isArray(value.snapshot)) return null;
  return value as TechDeckReport;
}

function localWorkMinute(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

function initialTimeEntry() {
  const instant = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  return { minutes: '30', workedAt: localWorkMinute(instant), initialInstant: instant.toISOString(), configurationItemId: '', notes: '', billable: false };
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function TechDeckOperations({ tenantKey, canWrite, canApprove, area, recordId, resolutionHrefFor }: Props) {
  const [data, setData] = useState<TechDeckWorkspaceResponse | null>(null);
  const [organizations, setOrganizations] = useState<DirectoryOrganization[]>([]);
  const [directoryReady,setDirectoryReady]=useState(false);
  const loadSequence=useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [item, setItem] = useState({ ...blankItem });
  const [relationship, setRelationship] = useState({ sourceAssetId: '', targetAssetId: '', relationshipType: 'depends_on' });
  const [document, setDocument] = useState(() => ({ ...blankDocument, pageType: area === 'runbooks' ? 'runbook' : 'documentation' }));
  const [savedDocument, setSavedDocument] = useState<Pick<TechDeckDocument, 'id' | 'title' | 'pageType'> | null>(null);
  const [evidence, setEvidence] = useState({ ...blankEvidence });
  const [report, setReport] = useState({ name: 'Managed infrastructure inventory', reportType: 'asset_inventory' });
  const [time, setTime] = useState(initialTimeEntry);
  const [exactRunbookDetail, setExactRunbookDetail] = useState<TechDeckDocument | null>(null);
  const [requestedRecord, setRequestedRecord] = useState<RequestedRecord | null>(null);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const sequence=++loadSequence.current;
    setLoading(true); setError(null); setExactRunbookDetail(null);
    setData(null);setOrganizations([]);setDirectoryReady(false);
    const requested = requestedRecordFor(area, recordId);
    setRequestedRecord(requested);
    if (requested?.kind === 'report') setSelectedReportId(requested.id);
    try {
      const [workspace, directory, exact] = await Promise.all([
        moduleShellApi.techdeck.getWorkspace(),
        ['inventory', 'documentation', 'runbooks'].includes(area)
          ? readClientDirectory(()=>directoryApi.organizations.list('techdeck'))
          : Promise.resolve({ organizations: [],ready:true }),
        requested
          ? getRequestedRecord(requested)
            .then((value) => ({ value, unavailable: false }))
            .catch(() => ({ value: null, unavailable: true }))
          : Promise.resolve({ value: null, unavailable: false }),
      ]);
      if(sequence!==loadSequence.current)return;
      const merged = { ...workspace };
      let unavailable=exact.unavailable;
      if (requested?.kind === 'configuration') {
        const detail = openedAsset(exact.value, requested.id, tenantKey);
        unavailable = !detail;
        merged.configurationItems = replaceExactRecord(workspace.configurationItems, requested.id, detail);
        if (!detail) {
          merged.alerts = workspace.alerts.filter(row => row.id !== requested.id);
          merged.lifecycleDue = workspace.lifecycleDue.filter(row => row.id !== requested.id);
          merged.incomplete = workspace.incomplete.filter(row => row.id !== requested.id);
        }
      } else if (requested?.kind === 'document') {
        // A workspace summary is not proof of access to the requested exact document.
        const exactDocument=exactOpenedDocument(area,requested.id,exact.value)?exact.value:null;
        unavailable=!exactDocument;
        if (isScriptOpsRunbookDetail(area, recordId, exactDocument)) setExactRunbookDetail(exactDocument);
        merged.documents=replaceRequestedDocument(workspace.documents,requested.id,exactDocument);
      } else if (requested?.kind === 'evidence') {
        const detail = openedEvidence(exact.value, requested.id);
        unavailable = !detail;
        merged.evidence = replaceExactRecord(workspace.evidence, requested.id, detail);
      } else if (requested?.kind === 'report') {
        const detail = openedReport(exact.value, requested.id);
        unavailable = !detail;
        merged.reports = replaceExactRecord(workspace.reports, requested.id, detail);
      }
      setData(merged); setOrganizations(directory.organizations);setDirectoryReady(directory.ready);
      if (unavailable) {
        setError('The requested TechDeck record is not available in this organization. It may have been removed, or your role may not allow access.');
      }
    } catch (err) { if(sequence===loadSequence.current)setError(message(err)); }
    finally { if(sequence===loadSequence.current)setLoading(false); }
  }, [area, recordId,tenantKey]);

  useEffect(() => { void load(); return ()=>{loadSequence.current++;}; }, [load]);

  const networkItems = useMemo(() => data?.configurationItems.filter(row => ['network', 'network_device', 'firewall', 'switch', 'access_point', 'vlan', 'subnet', 'ip_address', 'public_ip', 'dns_record', 'dhcp_scope'].includes(row.type)) ?? [], [data]);
  const runbooks = useMemo(() => data?.documents.filter(row => row.pageType === 'runbook') ?? [], [data]);
  const docs = useMemo(() => data?.documents.filter(row => row.pageType !== 'runbook') ?? [], [data]);
  const selectedReport = useMemo(() => {
    if (!data?.reports.length) return null;
    return selectedReportId ? data.reports.find(row => row.id === selectedReportId) ?? null : data.reports[0];
  }, [data, selectedReportId]);
  const organizationName = (id: string | null) => organizations.find(row => row.id === id)?.name ?? (id ? 'Linked client' : 'Unassigned');
  const requestedRecordState = useMemo(() => {
    if (!requestedRecord || !data) return null;
    if (requestedRecord.kind === 'configuration') {
      const row = data.configurationItems.find(candidate => candidate.id === requestedRecord.id);
      return { kind: 'managed asset', found: Boolean(row), label: row?.name };
    }
    if (requestedRecord.kind === 'document') {
      const row = data.documents.find(candidate => candidate.id === requestedRecord.id);
      return { kind: 'document', found: Boolean(row), label: row?.title };
    }
    if (requestedRecord.kind === 'evidence') {
      const row = data.evidence.find(candidate => candidate.id === requestedRecord.id);
      return { kind: 'evidence record', found: Boolean(row), label: row?.title };
    }
    const row = data.reports.find(candidate => candidate.id === requestedRecord.id);
    return { kind: 'report snapshot', found: Boolean(row), label: row?.name };
  }, [data, requestedRecord]);

  async function action<T>(key: string, work: () => Promise<T>, reset?: () => void): Promise<T | null> {
    if (!canWrite) return null;
    setBusy(key); setError(null);
    try { const result = await work(); reset?.(); await load(); return result; }
    catch (err) { setError(message(err)); return null; }
    finally { setBusy(null); }
  }

  function createItem(event: React.FormEvent) {
    event.preventDefault();
    if(!directoryReady||loading)return;
    void action('item-create', () => moduleShellApi.techdeck.createConfigurationItem({
      name: item.name, type: item.type, hostname: item.hostname || undefined, ipAddress: item.ipAddress || undefined,
      cidr: item.cidr || undefined, vlanNumber: item.vlanNumber ? Number(item.vlanNumber) : undefined,
      directoryOrganizationId: item.directoryOrganizationId || undefined,
    }), () => setItem({ ...blankItem }));
  }

  function createRelationship(event: React.FormEvent) {
    event.preventDefault();
    void action('relationship-create', () => moduleShellApi.techdeck.createRelationship(relationship), () => setRelationship({ sourceAssetId: '', targetAssetId: '', relationshipType: 'depends_on' }));
  }

  function createDocument(event: React.FormEvent) {
    event.preventDefault();
    if(!directoryReady||loading)return;
    setSavedDocument(null);
    void action('document-create', () => moduleShellApi.techdeck.createDocument({ ...document, directoryOrganizationId: document.directoryOrganizationId || undefined }), () => setDocument({ ...blankDocument, pageType: area === 'runbooks' ? 'runbook' : 'documentation' }))
      .then(created => {
        if (created && exactOpenedDocument(created.pageType === 'runbook' ? 'runbooks' : 'documentation', created.id, created)) {
          setSavedDocument({ id: created.id, title: created.title, pageType: created.pageType });
        }
      });
  }

  function createEvidence(event: React.FormEvent) {
    event.preventDefault();
    void action('evidence-create', () => moduleShellApi.techdeck.createEvidence({ ...evidence, configurationItemId: evidence.configurationItemId || undefined }), () => setEvidence({ ...blankEvidence }));
  }

  function createReport(event: React.FormEvent) {
    event.preventDefault();
    void action('report-create', () => moduleShellApi.techdeck.generateReport(report.name, report.reportType))
      .then(created => { if (created) setSelectedReportId(created.id); });
  }

  async function downloadReportFile(row: TechDeckReport, format: 'json' | 'csv') {
    const key = `report-download-${row.id}-${format}`;
    setBusy(key); setError(null);
    try {
      saveBlob(await moduleShellApi.techdeck.downloadReport(row.id, format), `techdeck-report-${row.id}.${format}`);
    } catch (err) { setError(message(err)); }
    finally { setBusy(null); }
  }

  function createTime(event: React.FormEvent) {
    event.preventDefault();
    void action('time-create', () => moduleShellApi.techdeck.addTime({
      // datetime-local omits the offset. Preserve the original instant even in the repeated autumn hour.
      workedAt: time.workedAt === localWorkMinute(new Date(time.initialInstant)) ? time.initialInstant : new Date(time.workedAt).toISOString(),
      minutes: Number(time.minutes), billable: time.billable,
      configurationItemId: time.configurationItemId || undefined, notes: time.notes || undefined,
    }), () => setTime({ ...time, minutes: '30', configurationItemId: '', notes: '' }));
  }

  function transitionDocument(row: TechDeckDocument) {
    const transition = row.status === 'draft' ? 'review' : row.status === 'in_review' ? 'approve' : row.status === 'approved' ? 'publish' : null;
    if (!canWrite || !transition || ((transition === 'approve' || transition === 'publish') && !canApprove)) return;
    void action(`doc-${row.id}`, () => moduleShellApi.techdeck.transitionDocument(row.id, row.version, transition));
  }

  function setHealth(row: TechDeckAsset, health: TechDeckAssetHealth) {
    if (!canWrite) return;
    void action(`item-${row.id}`, () => moduleShellApi.techdeck.updateConfigurationItem(row.id, { expectedVersion: row.version, health, lastSeenAt: new Date().toISOString() }));
  }

  if (loading && !data) return <section id="techdeck-ops" className="techdeck-panel td-state" aria-busy="true"><RefreshCw size={18} className="td-spin" />Loading managed infrastructure workspace…<style>{css}</style></section>;

  return (
    <section id="techdeck-ops" className="techdeck-panel td-workspace" data-testid="techdeck-ops-workspace" tabIndex={-1}>
      <style>{css}</style>
      <header className="td-head">
        <div><div className="td-kicker">Managed infrastructure + knowledge</div><h2>Operations Workspace</h2><p>Manage inventory, networks and IP space, documentation, evidence, reports, and technician time from one console.</p></div>
        <button className="td-button td-secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? 'td-spin' : ''} />Refresh</button>
      </header>
      {!canWrite && <div className="td-read-only" role="status" data-testid="techdeck-operations-read-only"><ShieldCheck size={16} /><span><strong>Read-only operations workspace.</strong> You can review assets, networks, documentation, evidence, reports, and time entries. Ask an organization administrator for edit access before changing service records.</span></div>}
      {area === 'runbooks' && <div className="td-boundary"><ShieldCheck size={16} /><span><strong>Documentation-only runbooks.</strong> {data?.execution.reason ?? 'Remote execution is disabled.'}</span></div>}
      {requestedRecordState && <div className="td-route-context" data-testid="techdeck-route-record-context" data-found={requestedRecordState.found}>
        {requestedRecordState.found
          ? <><CheckCircle2 size={16} /><span>Opened {requestedRecordState.kind}: <strong>{requestedRecordState.label}</strong></span></>
          : <><AlertTriangle size={16} /><span>The requested {requestedRecordState.kind} is not available in this organization.</span></>}
      </div>}
      {error && <div className="td-error" role="alert"><AlertTriangle size={16} />{error}</div>}
      {data&&!directoryReady&&['inventory','documentation','runbooks'].includes(area)&&<p role="status">Client directory is unavailable. Existing records can still be reviewed; refresh before creating a new asset or document.</p>}
      {recordId && requestedRecordState?.found && requestedRecordState.kind === 'configuration' && resolutionHrefFor && <p><a href={resolutionHrefFor(`/resolution-intelligence?assetId=${encodeURIComponent(recordId)}`)}>View this device’s resolution history</a></p>}

      {['inventory', 'network', 'lifecycle'].includes(area) && <div className="td-summary">
        <Summary label="Managed assets" value={data?.configurationItems.length ?? 0} Icon={ServerCog} />
        <Summary label="Network records" value={networkItems.length} Icon={Network} />
        <Summary label="Active alerts" value={data?.alerts.length ?? 0} Icon={AlertTriangle} warn={!!data?.alerts.length} />
        <Summary label="Lifecycle due" value={data?.lifecycleDue.length ?? 0} Icon={Clock3} warn={!!data?.lifecycleDue.length} />
      </div>}

      {area === 'inventory' && <Panel id="techdeck-inventory" title="Managed asset inventory" icon={<ServerCog size={17} />}>
        {canWrite && <form className="td-form td-item-form" onSubmit={createItem} data-testid="techdeck-configuration-create-form">
          <input required aria-label="Asset name" placeholder="Asset name" value={item.name} onChange={event => setItem({ ...item, name: event.target.value })} />
          <select aria-label="Asset type" value={item.type} onChange={event => setItem({ ...item, type: event.target.value as TechDeckAssetType })}>{assetTypes.map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select>
          <select aria-label="Asset client" disabled={!directoryReady||loading} value={item.directoryOrganizationId} onChange={event => setItem({ ...item, directoryOrganizationId: event.target.value })}><option value="">Unassigned client</option>{organizations.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
          <input aria-label="Asset hostname" placeholder="Hostname" value={item.hostname} onChange={event => setItem({ ...item, hostname: event.target.value })} />
          <input aria-label="Asset IP address" placeholder="IP address" value={item.ipAddress} onChange={event => setItem({ ...item, ipAddress: event.target.value })} />
          <input aria-label="Asset network range" placeholder="Network range (10.0.0.0/24)" value={item.cidr} onChange={event => setItem({ ...item, cidr: event.target.value })} />
          <input aria-label="Asset VLAN" inputMode="numeric" placeholder="VLAN" value={item.vlanNumber} onChange={event => setItem({ ...item, vlanNumber: event.target.value })} />
          <button className="td-button" disabled={busy === 'item-create'||!directoryReady||loading}><Plus size={14} />Add item</button>
        </form>}
        <div className="td-list">
          {data?.configurationItems.map(row => <article className="td-row" key={row.id} data-record-id={row.id} data-active={requestedRecord?.kind === 'configuration' && requestedRecord.id === row.id}>
            <div><strong>{row.name}</strong><small>{row.type.replaceAll('_', ' ')} · {organizationName(row.directoryOrganizationId)} · {row.hostname || row.ipAddress || row.cidr || row.serialNumber || 'details incomplete'}</small></div>
            {resolutionHrefFor && <a href={resolutionHrefFor(`/resolution-intelligence?assetId=${encodeURIComponent(row.id)}`)}>Resolution history</a>}
            {canWrite ? <select aria-label={`Health for ${row.name}`} value={row.health} disabled={busy === `item-${row.id}`} onChange={event => setHealth(row, event.target.value as TechDeckAssetHealth)}>{healthOptions.map(value => <option key={value}>{value}</option>)}</select> : <Status value={row.health} />}
          </article>)}
          {!data?.configurationItems.length && <Empty text="No configuration items registered for this organization." />}
        </div>
      </Panel>}

      {area === 'network' && <Panel id="techdeck-network" title="Network and IPAM relationships" icon={<Network size={17} />}>
          {canWrite && data && data.configurationItems.length > 1 && <form className="td-form" onSubmit={createRelationship} data-testid="techdeck-relationship-create-form">
            <select required aria-label="First asset" value={relationship.sourceAssetId} onChange={event => setRelationship({ ...relationship, sourceAssetId: event.target.value })}><option value="">First asset</option>{data.configurationItems.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
            <select required aria-label="Related asset" value={relationship.targetAssetId} onChange={event => setRelationship({ ...relationship, targetAssetId: event.target.value })}><option value="">Related asset</option>{data.configurationItems.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
            <select aria-label="Relationship type" value={relationship.relationshipType} onChange={event => setRelationship({ ...relationship, relationshipType: event.target.value })}>{['depends_on', 'connects_to', 'hosts', 'runs', 'protects', 'routes_to'].map(value => <option key={value}>{value}</option>)}</select>
            <button className="td-button" disabled={busy === 'relationship-create'}><GitBranch size={14} />Link</button>
          </form>}
          <div className="td-list">{data?.relationships.map(row => <div className="td-row" key={row.id}><span>{data.configurationItems.find(item => item.id === row.sourceAssetId)?.name ?? 'Asset'} <b>{row.relationshipType.replaceAll('_', ' ')}</b> {data.configurationItems.find(item => item.id === row.targetAssetId)?.name ?? 'Asset'}</span></div>)}{!data?.relationships.length && <Empty text="No asset relationships recorded." />}</div>
      </Panel>}

      {area === 'lifecycle' && <Panel id="techdeck-lifecycle" title="Lifecycle and posture" icon={<Clock3 size={17} />}>
          <div className="td-list">{data?.lifecycleDue.map(row => <div className="td-row" key={row.id}><div><strong>{row.name}</strong><small>Expiration {row.expirationDate ? new Date(row.expirationDate).toLocaleDateString() : '—'} · renewal {row.renewalDate ? new Date(row.renewalDate).toLocaleDateString() : '—'} · warranty {row.warrantyEndDate ? new Date(row.warrantyEndDate).toLocaleDateString() : '—'}</small></div><Status value={row.health} /></div>)}{!data?.lifecycleDue.length && <Empty text="No lifecycle deadlines fall within the next 30 days." />}</div>
      </Panel>}

      {(area === 'documentation' || area === 'runbooks') && <Panel id={area === 'runbooks' ? 'techdeck-runbooks' : 'techdeck-documentation'} title={area === 'runbooks' ? 'Runbooks' : 'Documentation'} icon={<FileCheck2 size={17} />}>
        {isScriptOpsRunbookDetail(area, recordId, exactRunbookDetail) && <React.Fragment key={recordId}>{recordId&&<TechDeckScriptOpsSource runbookId={recordId}/>}<TechDeckScriptOpsGuide /></React.Fragment>}
        {requestedRecord?.kind === 'document' && resolutionHrefFor && data?.documents.filter(row => row.id === requestedRecord.id).map(row => <TechDeckDocumentEditor key={`${row.id}-${row.version}`} document={row} canWrite={canWrite} canApprove={canApprove} hrefFor={resolutionHrefFor} reload={load} />)}
        {canWrite && <form className="td-form td-doc-form" onSubmit={createDocument} data-testid="techdeck-document-create-form">
          <input required aria-label="Document title" placeholder="Document title" value={document.title} onChange={event => setDocument({ ...document, title: event.target.value })} />
          <select aria-label="Document type" value={document.pageType} onChange={event => setDocument({ ...document, pageType: event.target.value })}>{['documentation', 'runbook', 'knowledge_base', 'procedure', 'network_diagram', 'configuration_standard'].map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select>
          <select aria-label="Document client" disabled={!directoryReady||loading} value={document.directoryOrganizationId} onChange={event => setDocument({ ...document, directoryOrganizationId: event.target.value })}><option value="">All clients</option>{organizations.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
          <input aria-label="Document summary" placeholder="Summary" value={document.summary} onChange={event => setDocument({ ...document, summary: event.target.value })} />
          <textarea required aria-label="Document procedure content" placeholder="Markdown or plain-text procedure. This content is never executed." value={document.content} onChange={event => setDocument({ ...document, content: event.target.value })} />
          <button className="td-button" disabled={busy === 'document-create'||!directoryReady||loading}><Plus size={14} />Save draft</button>
        </form>}
        {savedDocument && resolutionHrefFor && <p role="status" data-testid="techdeck-document-saved">Draft saved: <a className="td-document-link" href={resolutionHrefFor(documentPath(savedDocument))}>Open saved {savedDocument.pageType === 'runbook' ? 'runbook' : 'document'}: {savedDocument.title}</a></p>}
        <div className="td-doc-columns">
          {area === 'documentation' && <DocumentList title="Documentation" rows={docs} requestedDocumentId={requestedRecord?.kind === 'document' ? requestedRecord.id : null} canWrite={canWrite} canApprove={canApprove} busy={busy} onTransition={transitionDocument} hrefFor={resolutionHrefFor} />}
          {area === 'runbooks' && <DocumentList title="Runbooks (never executed)" rows={runbooks} requestedDocumentId={requestedRecord?.kind === 'document' ? requestedRecord.id : null} canWrite={canWrite} canApprove={canApprove} busy={busy} onTransition={transitionDocument} hrefFor={resolutionHrefFor} />}
        </div>
      </Panel>}

      {area === 'evidence' && <Panel id="techdeck-evidence" title="Evidence register" icon={<FileCheck2 size={17} />}>
          {canWrite && <form className="td-form" onSubmit={createEvidence} data-testid="techdeck-evidence-create-form"><input required aria-label="Evidence title" placeholder="Evidence title" value={evidence.title} onChange={event => setEvidence({ ...evidence, title: event.target.value })} /><select aria-label="Evidence type" value={evidence.evidenceType} onChange={event => setEvidence({ ...evidence, evidenceType: event.target.value })}>{['observation', 'configuration_snapshot', 'test_result', 'photo', 'document', 'other'].map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select><select aria-label="Evidence configuration item" value={evidence.configurationItemId} onChange={event => setEvidence({ ...evidence, configurationItemId: event.target.value })}><option value="">No configuration item</option>{data?.configurationItems.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select><input aria-label="Evidence summary" placeholder="Summary" value={evidence.summary} onChange={event => setEvidence({ ...evidence, summary: event.target.value })} /><button className="td-button" disabled={busy === 'evidence-create'}><Plus size={14} />Record</button></form>}
          <div className="td-list">{data?.evidence.map(row => <div className="td-row" key={row.id} data-record-id={row.id} data-active={requestedRecord?.kind === 'evidence' && requestedRecord.id === row.id}><div><strong>{row.title}</strong><small>{row.evidenceType.replaceAll('_', ' ')} · {new Date(row.createdAt).toLocaleString()}</small></div></div>)}{!data?.evidence.length && <Empty text="No evidence records captured." />}</div>
      </Panel>}

      {area === 'reports' && <Panel id="techdeck-reports" title="Operations reports" icon={<BarChart3 size={17} />}>
          {canWrite && <form className="td-form" onSubmit={createReport} data-testid="techdeck-report-create-form"><input required aria-label="Report name" value={report.name} onChange={event => setReport({ ...report, name: event.target.value })} /><select aria-label="Report type" value={report.reportType} onChange={event => setReport({ ...report, reportType: event.target.value })}>{['asset_inventory', 'network_inventory', 'lifecycle', 'ticket_summary', 'evidence_register', 'time_summary'].map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select><button className="td-button" disabled={busy === 'report-create'}>Generate</button></form>}
          <div className="td-report-layout">
            <div className="td-list">{data?.reports.map(row => <button type="button" className="td-row td-report-choice" key={row.id} data-record-id={row.id} data-active={selectedReport?.id === row.id} aria-pressed={selectedReport?.id === row.id} onClick={() => setSelectedReportId(row.id)}><div><strong>{row.name}</strong><small>{row.reportType.replaceAll('_', ' ')} · created {new Date(row.createdAt).toLocaleString()}</small></div><span>View report</span></button>)}{!data?.reports.length && <Empty text="No operations reports have been created yet." />}</div>
            {selectedReport ? <ReportViewer report={selectedReport} busy={busy} onDownload={downloadReportFile} />
              : requestedRecord?.kind === 'report' && <p role="status">The requested report could not be opened. Select another available report explicitly.</p>}
          </div>
      </Panel>}

      {area === 'time' && <Panel id="techdeck-time" title="Technician time" icon={<Clock3 size={17} />}>
        {canWrite && <form className="td-form td-time-form" onSubmit={createTime} data-testid="techdeck-time-create-form"><label style={{ display: 'grid', gap: 6 }}>Work date and time<input required aria-label="Work date and time" type="datetime-local" value={time.workedAt} onChange={event => setTime({ ...time, workedAt: event.target.value })} /></label><label style={{ display: 'grid', gap: 6 }}>Minutes worked<input required aria-label="Minutes worked" type="number" min="1" max="1440" value={time.minutes} onChange={event => setTime({ ...time, minutes: event.target.value })} /></label><label style={{ display: 'grid', gap: 6 }}>Configuration item<select aria-label="Time entry configuration item" value={time.configurationItemId} onChange={event => setTime({ ...time, configurationItemId: event.target.value })}><option value="">General work</option>{data?.configurationItems.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label><label style={{ display: 'grid', gap: 6 }}>Work notes<input aria-label="Work notes" placeholder="Work notes" value={time.notes} onChange={event => setTime({ ...time, notes: event.target.value })} /></label><label className="td-check"><input type="checkbox" checked={time.billable} onChange={event => setTime({ ...time, billable: event.target.checked })} />Billable</label><button className="td-button" disabled={busy === 'time-create'}><Plus size={14} />Log time</button></form>}
        <div className="td-list">{data?.timeEntries.map(row => <div className="td-row" key={row.id}><div><strong>{row.minutes} minutes {row.billable ? '· billable' : ''}</strong><small>{new Date(row.workedAt).toLocaleString()} · {row.notes || 'No notes'}</small></div></div>)}{!data?.timeEntries.length && <Empty text="No technician time recorded." />}</div>
      </Panel>}
    </section>
  );
}

function Panel({ id, title, icon, children }: { id: string; title: string; icon: React.ReactNode; children: React.ReactNode }) { return <section id={id} className="td-panel" tabIndex={-1}><div className="td-section-title">{icon}<h3>{title}</h3></div>{children}</section>; }
function Summary({ label, value, Icon, warn = false }: { label: string; value: number; Icon: typeof ServerCog; warn?: boolean }) { return <div className={warn ? 'td-summary-card td-warn' : 'td-summary-card'}><Icon size={17} /><div><strong>{value}</strong><small>{label}</small></div></div>; }
function Status({ value }: { value: string }) { return <span className={`td-status td-status-${value}`}>{value.replaceAll('_', ' ')}</span>; }
function Empty({ text }: { text: string }) { return <div className="td-empty"><CheckCircle2 size={16} />{text}</div>; }
function Metric({ label, value }: { label: string; value: string | number }) { return <div><strong>{value}</strong><span>{label}</span></div>; }
function Breakdown({ title, values }: { title: string; values: Record<string, number> }) {
  const rows = Object.entries(values).sort(([left], [right]) => left.localeCompare(right));
  return <section><h5>{title}</h5>{rows.length ? <ul>{rows.map(([label, value]) => <li key={label}><span>{label.replaceAll('_', ' ')}</span><strong>{value}</strong></li>)}</ul> : <p>No matching records.</p>}</section>;
}
function ReportViewer({ report, busy, onDownload }: { report: TechDeckReport; busy: string | null; onDownload: (report: TechDeckReport, format: 'json' | 'csv') => Promise<void> }) {
  const assets = report.snapshot.configurationItems ?? {};
  const tickets = report.snapshot.tickets ?? {};
  const time = report.snapshot.time ?? {};
  const health = assets.byHealth ?? {};
  const ticketStatuses = tickets.byStatus ?? {};
  const attentionItems = (health.warning ?? 0) + (health.critical ?? 0) + (health.offline ?? 0);
  const closedTickets = (ticketStatuses.resolved ?? 0) + (ticketStatuses.closed ?? 0);
  const openTickets = Math.max(0, (tickets.total ?? 0) - closedTickets);
  const billableHours = Math.round(((time.billableMinutes ?? 0) / 60) * 10) / 10;
  return <article className="td-report-viewer" data-testid="techdeck-report-viewer">
    <header><div><span>Report results</span><h4>{report.name}</h4><p>{report.reportType.replaceAll('_', ' ')} · created {new Date(report.createdAt).toLocaleString()}</p></div><div className="td-report-downloads"><button type="button" className="td-button" disabled={busy === `report-download-${report.id}-json`} onClick={() => void onDownload(report, 'json')}><Download size={14} />JSON</button><button type="button" className="td-button" disabled={busy === `report-download-${report.id}-csv`} onClick={() => void onDownload(report, 'csv')}><Download size={14} />CSV</button></div></header>
    <div className="td-report-metrics">
      <Metric label="Managed items" value={assets.total ?? 0} />
      <Metric label="Need attention" value={attentionItems} />
      <Metric label="Open tickets" value={openTickets} />
      <Metric label="Evidence records" value={report.snapshot.evidenceCount ?? 0} />
      <Metric label="Billable hours" value={billableHours} />
    </div>
    <div className="td-report-breakdowns">
      <Breakdown title="Asset health" values={health} />
      <Breakdown title="Asset types" values={assets.byType ?? {}} />
      <Breakdown title="Ticket priorities" values={tickets.byPriority ?? {}} />
      <Breakdown title="Ticket status" values={ticketStatuses} />
    </div>
    <details><summary>Technical details</summary><code>Snapshot verification: {report.sha256}</code></details>
  </article>;
}
function DocumentList({ title, rows, requestedDocumentId, canWrite, canApprove, busy, onTransition, hrefFor }: { title: string; rows: TechDeckDocument[]; requestedDocumentId: string | null; canWrite: boolean; canApprove: boolean; busy: string | null; onTransition: (row: TechDeckDocument) => void; hrefFor?: (path: string) => string }) {
  return <div className="td-stack"><h4>{title}</h4><div className="td-list">{rows.map(row => {
    const allowed = row.status === 'draft' ? canWrite : ['in_review', 'approved'].includes(row.status) ? canApprove : false;
    const label = row.status === 'draft' ? 'Submit review' : row.status === 'in_review' ? 'Approve' : row.status === 'approved' ? 'Publish' : null;
    return <article className="td-row td-doc" key={row.id} data-record-id={row.id} data-active={requestedDocumentId === row.id}><div><strong>{hrefFor ? <a className="td-document-link" href={hrefFor(documentPath(row))}>{row.title}</a> : row.title}</strong><small>{row.pageType.replaceAll('_', ' ')}</small><p>{row.summary || row.content.slice(0, 140)}</p></div><div className="td-actions"><Status value={row.status} />{allowed && label && <button className="td-button" disabled={busy === `doc-${row.id}`} onClick={() => onTransition(row)}>{label}</button>}</div></article>;
  })}{!rows.length && <Empty text={`No ${title.toLowerCase()} saved.`} />}</div></div>;
}

const css = `
.td-document-link{color:var(--os-accent,#38bdf8);text-decoration:underline;text-underline-offset:3px;overflow-wrap:anywhere}.td-document-link:focus-visible{outline:2px solid currentColor;outline-offset:3px}

.td-workspace{padding:18px;display:grid;gap:16px}.td-state{padding:20px;display:flex;gap:10px;align-items:center;color:#8fa3bd}.td-head{display:flex;justify-content:space-between;gap:14px;align-items:flex-start}.td-head h2{margin:3px 0 4px;font-size:21px}.td-head p{margin:0;color:#8fa3bd;font-size:13px;max-width:820px}.td-kicker{text-transform:uppercase;letter-spacing:.12em;color:#38bdf8;font-size:11px;font-weight:800}
.td-button{border:1px solid rgba(56,189,248,.5);background:rgba(14,165,233,.15);color:#e5eefc;border-radius:6px;padding:8px 11px;font-weight:750;display:inline-flex;gap:7px;align-items:center;justify-content:center;cursor:pointer}.td-button:disabled{opacity:.55;cursor:not-allowed}.td-secondary{background:#101826;border-color:rgba(148,163,184,.25)}.td-error,.td-boundary,.td-route-context,.td-read-only{display:flex;gap:8px;align-items:center;border-radius:6px;padding:10px 12px;font-size:13px}.td-error{color:#fecaca;background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.35)}.td-boundary{color:#bae6fd;background:rgba(56,189,248,.08);border:1px solid rgba(56,189,248,.2)}.td-read-only{color:#cbd5e1;background:#101826;border:1px solid rgba(148,163,184,.32)}.td-read-only svg{color:#7dd3fc;flex:none}.td-route-context{color:#cbd5e1;background:#101826;border:1px solid rgba(148,163,184,.24)}.td-route-context[data-found=true]{color:#bae6fd;border-color:rgba(56,189,248,.45)}
.td-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}.td-summary-card{display:flex;gap:10px;align-items:center;background:#080d16;border:1px solid rgba(148,163,184,.16);padding:12px;border-radius:7px;color:#38bdf8}.td-summary-card strong,.td-summary-card small{display:block}.td-summary-card strong{font-size:18px;color:#e5eefc}.td-summary-card small{font-size:11px;color:#8fa3bd}.td-warn{color:#f59e0b;border-color:rgba(245,158,11,.4)}
.td-panel{min-width:0;display:grid;align-content:start;gap:12px;background:#080d16;border:1px solid rgba(148,163,184,.16);border-radius:7px;padding:13px;scroll-margin-top:18px}.td-columns,.td-doc-columns{display:grid;grid-template-columns:1fr 1fr;gap:14px}.td-section-title{display:flex;gap:8px;align-items:center;color:#38bdf8}.td-section-title h3{font-size:15px;color:#e5eefc;margin:0}.td-stack{display:grid;gap:8px;align-content:start}.td-stack h4{margin:0;color:#cbd5e1;font-size:13px}
.td-form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:7px}.td-item-form{grid-template-columns:repeat(4,minmax(0,1fr))}.td-doc-form{grid-template-columns:1fr 1fr 1fr}.td-doc-form textarea{grid-column:1/-2}.td-time-form{grid-template-columns:1fr .5fr 1fr 1fr auto auto}.td-form input,.td-form select,.td-form textarea,.td-row select{min-width:0;border:1px solid rgba(148,163,184,.25);background:#101826;color:#e5eefc;border-radius:5px;padding:8px;font:inherit}.td-form textarea{min-height:100px;resize:vertical;font-size:12px}.td-check{display:flex;min-height:24px;align-items:center;gap:5px;color:#cbd5e1;font-size:12px;white-space:nowrap}
.td-list{display:grid;gap:7px}.td-row{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:10px;border:1px solid rgba(148,163,184,.13);border-radius:6px;background:#0d1320;font-size:13px}.td-row[data-active=true]{border-color:#38bdf8;box-shadow:0 0 0 1px rgba(56,189,248,.5);background:rgba(14,165,233,.09)}.td-row strong,.td-row small{display:block}.td-row small{margin-top:3px;color:#8fa3bd;font-size:11px}.td-row p{margin:6px 0 0;color:#8fa3bd;font-size:12px;white-space:pre-wrap}.td-doc{align-items:flex-start}.td-actions{display:grid;gap:6px;justify-items:end;flex:none}.td-status{text-transform:capitalize;border:1px solid rgba(148,163,184,.25);border-radius:999px;padding:4px 8px;font-size:10px;color:#cbd5e1}.td-status-healthy,.td-status-approved,.td-status-published{color:#86efac;border-color:rgba(34,197,94,.4)}.td-status-warning,.td-status-draft,.td-status-in_review{color:#fcd34d;border-color:rgba(245,158,11,.4)}.td-status-critical,.td-status-offline{color:#fca5a5;border-color:rgba(239,68,68,.4)}.td-empty{display:flex;gap:8px;align-items:center;color:#8fa3bd;padding:12px;font-size:13px}.td-report-layout{display:grid;grid-template-columns:minmax(230px,.7fr) minmax(0,1.5fr);gap:12px;align-items:start}.td-report-choice{width:100%;font:inherit;color:#dce9f8;text-align:left;cursor:pointer}.td-report-choice>span{font-size:11px;color:#7dd3fc;white-space:nowrap}.td-report-viewer{display:grid;gap:12px;padding:14px;border:1px solid rgba(56,189,248,.28);border-radius:7px;background:#0b1320}.td-report-viewer>header{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.td-report-viewer>header span{font-size:10px;font-weight:850;letter-spacing:.08em;text-transform:uppercase;color:#38bdf8}.td-report-viewer h4{margin:3px 0;color:#e5eefc;font-size:16px}.td-report-viewer header p{margin:0;color:#8fa3bd;font-size:11px}.td-report-downloads{display:flex;gap:6px}.td-report-metrics{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px}.td-report-metrics>div{padding:9px;border:1px solid rgba(148,163,184,.16);border-radius:6px;background:#080d16}.td-report-metrics strong,.td-report-metrics span{display:block}.td-report-metrics strong{font-size:17px;color:#e5eefc}.td-report-metrics span{margin-top:2px;font-size:10px;color:#8fa3bd}.td-report-breakdowns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.td-report-breakdowns section{padding:9px;border:1px solid rgba(148,163,184,.13);border-radius:6px}.td-report-breakdowns h5{margin:0 0 6px;color:#cbd5e1;font-size:11px}.td-report-breakdowns ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}.td-report-breakdowns li{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:#8fa3bd;text-transform:capitalize}.td-report-breakdowns li strong{color:#dce9f8}.td-report-breakdowns p{margin:0;color:#64748b;font-size:11px}.td-report-viewer details{color:#8fa3bd;font-size:11px}.td-report-viewer details code{display:block;margin-top:6px;overflow-wrap:anywhere;color:#94a3b8}.td-spin{animation:tdspin 1s linear infinite}@keyframes tdspin{to{transform:rotate(360deg)}}
@media(max-width:1000px){.td-item-form{grid-template-columns:repeat(2,1fr)}.td-time-form{grid-template-columns:repeat(2,1fr)}.td-report-layout{grid-template-columns:1fr}.td-report-metrics{grid-template-columns:repeat(3,minmax(0,1fr))}}@media(max-width:760px){.td-summary,.td-columns,.td-doc-columns,.td-form,.td-item-form,.td-doc-form,.td-time-form,.td-report-metrics,.td-report-breakdowns{grid-template-columns:1fr}.td-doc-form textarea{grid-column:auto}.td-head,.td-report-viewer>header{display:grid}.td-row{align-items:flex-start;flex-direction:column}.td-actions{justify-items:start}.td-report-downloads{flex-wrap:wrap}}
`;
