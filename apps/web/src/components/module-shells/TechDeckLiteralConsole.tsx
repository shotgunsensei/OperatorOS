'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarClock, Download, FileArchive, KeyRound, RadioTower, RefreshCw, ShieldCheck, Webhook } from 'lucide-react';
import { directoryApi, moduleShellApi, type DirectoryOrganization, type DirectorySite, type TechDeckLiteralWorkspaceResponse } from '@/lib/auth';
import { tenantMessengerApi, type MessengerMember } from '@/lib/messenger';
import { useAuth } from '@/components/AuthProvider';
import TechDeckStatusWork from './TechDeckStatusWork';

export type TechDeckLiteralArea = 'calendar' | 'portal' | 'licenses' | 'status' | 'webhooks' | 'api-tokens' | 'compliance';
interface Props { tenantKey: string; canWrite: boolean; canManage: boolean; area: TechDeckLiteralArea }
type ActionOptions = { method?: 'POST' | 'PUT' | 'PATCH'; idempotencyKey?: string };

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    if ('error' in error && typeof error.error === 'string') return error.error;
    if ('message' in error && typeof error.message === 'string') return error.message;
  }
  return 'The TechDeck operation could not be completed.';
}

function values(form: HTMLFormElement): Record<string, string> {
  return Object.fromEntries(Array.from(new FormData(form).entries()).map(([key, value]) => [key, String(value).trim()]));
}

function guidanceErrorMessage(error: unknown): string {
  const reference = error && typeof error === 'object' && 'requestId' in error ? error.requestId : null;
  return errorMessage(error) + (typeof reference === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(reference)
    ? ` Reference: ${reference}` : '');
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function packageStatus(status: string, scanStatus: string | null): string {
  if (status === 'completed' && (scanStatus === 'clean' || scanStatus === 'unavailable')) return 'Ready to download';
  if (status === 'completed' && scanStatus === 'infected') return 'Unavailable after file safety check';
  if (status === 'completed') return 'Finishing file safety check';
  if (status === 'dead_letter' || status === 'cancelled') return 'Could not be created';
  if (status === 'retry') return 'Trying again';
  return 'Preparing package';
}

function RowList({ rows, empty, label }: { rows: Array<Record<string, any>>; empty: string; label: (row: Record<string, any>) => React.ReactNode }) {
  if (rows.length === 0) return <p className="tdl-empty">{empty}</p>;
  return <ul className="tdl-list">{rows.slice(0, 6).map((row, index) => <li key={String(row.id ?? index)}>{label(row)}</li>)}</ul>;
}

function PortalAssignmentForm({ tenantKey, busy, onAssign }: {
  tenantKey: string;
  busy: boolean;
  onAssign: (input: Record<string, unknown>) => Promise<unknown>;
}) {
  const { user } = useAuth();
  const [organizations, setOrganizations] = useState<DirectoryOrganization[]>([]);
  const [sites, setSites] = useState<DirectorySite[]>([]);
  const [members, setMembers] = useState<Pick<MessengerMember, 'id' | 'name' | 'email'>[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [membersLoading, setMembersLoading] = useState(true);
  const [directoryError, setDirectoryError] = useState('');
  const [membersError, setMembersError] = useState('');
  const [search, setSearch] = useState('');
  const [memberId, setMemberId] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    setDirectoryLoading(true); setDirectoryError(''); setOrganizations([]); setSites([]);
    setOrganizationId(''); setSiteId('');
    void Promise.all([directoryApi.organizations.list('techdeck'), directoryApi.sites.list('techdeck')])
      .then(([clients, locations]) => { if (current) { setOrganizations(clients.organizations); setSites(locations.sites); } })
      .catch(error => { if (current) setDirectoryError(errorMessage(error)); })
      .finally(() => { if (current) setDirectoryLoading(false); });
    return () => { current = false; };
  }, [tenantKey, retry, user]);

  useEffect(() => {
    let current = true;
    setMembersLoading(true); setMembersError(''); setMembers([]); setMemberId('');
    const timer = setTimeout(() => {
      // The shared member directory permits module sessions and revalidates
      // actual active tenant membership; the generic tenant-users API does not.
      void tenantMessengerApi.members(search.trim()).then(result => {
        if (!current) return;
        const available = result.members.slice(0, 100);
        // Its caller is omitted. Include that caller only after the tenant
        // membership lookup succeeded, without granting new access.
        setMembers((user && !available.some(member => member.id === user.id)
          ? [{ id: user.id, name: user.name || user.email, email: user.email }, ...available]
          : available).slice(0, 100));
      }).catch(error => { if (current) setMembersError(errorMessage(error)); })
        .finally(() => { if (current) setMembersLoading(false); });
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [tenantKey, search, retry, user]);

  const clientSites = sites.filter(site => site.organizationId === organizationId);
  const lookupError = directoryError || membersError;
  const ready = !busy && !directoryLoading && !membersLoading && !lookupError;
  const selectionValid = members.some(member => member.id === memberId)
    && organizations.some(client => client.id === organizationId)
    && (!siteId || clientSites.some(site => site.id === siteId));

  return <form className="tdl-portal-form" onSubmit={event => {
    event.preventDefault();
    if (!ready || !selectionValid) return;
    void onAssign({ userId: memberId, directoryOrganizationId: organizationId, directorySiteId: siteId || undefined,
      canCreateTickets: true, canComment: true, canViewEvidence: true }).then(result => {
      if (result) { setMemberId(''); setOrganizationId(''); setSiteId(''); }
    });
  }}>
    <style>{`.tdl-portal-form label{display:grid;gap:6px;font-size:13px;font-weight:600;color:inherit}.tdl-portal-form label :is(input,select){width:100%;min-width:0}.tdl-portal-form small{font-size:12px;line-height:1.5;color:var(--module-muted,#9bb0c6)}.tdl-portal-form :is(input,select,button){min-height:44px}.tdl-portal-form select{background:var(--module-panel-raised,#101826);color:var(--module-text,#e5eefc);border:1px solid var(--module-border,#263348);border-radius:6px;padding:8px 10px;color-scheme:dark}.tdl-portal-form select:disabled{color:var(--module-muted,#9bb0c6);opacity:.65}.tdl-portal-form :is(input,select,button):focus-visible{outline:2px solid var(--module-focus,#7dd3fc);outline-offset:2px}.tdl-portal-form [role=alert]{overflow-wrap:anywhere}`}</style>
    <label>Find portal member<input type="search" aria-label="Find portal member" value={search} maxLength={80} placeholder="Name or email" onChange={event => setSearch(event.target.value)} disabled={busy} /></label>
    <small>Search by name or email. Up to 100 active members are shown.</small>
    {lookupError && <div className="tdl-error" role="alert">{lookupError}<button type="button" onClick={() => setRetry(value => value + 1)}>Retry portal choices</button></div>}
    {(directoryLoading || membersLoading) && <p role="status" aria-busy="true">Loading permitted portal choices…</p>}
    <label>Portal member<select name="userId" aria-label="Portal member" required value={memberId} disabled={!ready} onChange={event => setMemberId(event.target.value)}>
      <option value="">Choose an active member</option>{members.map(member => <option key={member.id} value={member.id}>{member.name} ({member.email})</option>)}
    </select></label>
    <label>Client organization<select name="organizationId" aria-label="Client organization" required value={organizationId} disabled={!ready} onChange={event => { setOrganizationId(event.target.value); setSiteId(''); }}>
      <option value="">Choose a client</option>{organizations.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
    </select></label>
    <label>Client site<select name="siteId" aria-label="Client site" value={siteId} disabled={!ready || !organizationId} onChange={event => setSiteId(event.target.value)}>
      <option value="">All sites for this client</option>{clientSites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
    </select></label>
    <small>Leave the site at “All sites” to use the existing client-wide scope.</small>
    {!directoryLoading && !directoryError && organizations.length === 0 && <p className="tdl-note">Create the client in the Business Directory before granting portal access.</p>}
    <button disabled={!ready || !selectionValid}>Grant portal access</button>
  </form>;
}

export default function TechDeckLiteralConsole({ tenantKey, canWrite, canManage, area }: Props) {
  const [statusWorkPage,setStatusWorkPage]=useState<string>();
  const [workspace, setWorkspace] = useState<TechDeckLiteralWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [oneTimeSecret, setOneTimeSecret] = useState<string | null>(null);
  const [guidance, setGuidance] = useState<{ tenantKey: string; summary: string; checks: string[] } | null>(null);
  const guidanceRequest = useRef<{ query: string; key: string } | null>(null);
  const guidanceTenant = useRef(tenantKey);
  guidanceTenant.current = tenantKey;

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try { setWorkspace(await moduleShellApi.techdeck.getLiteralWorkspace()); }
    catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    setGuidance(null); setNotice(null); guidanceRequest.current = null;
    setBusy(current => current === 'itops' ? null : current);
    void load();
  }, [load, tenantKey]);

  const act = async (key: string, path: string, input: Record<string, unknown>, options?: ActionOptions) => {
    if (!canWrite) return null;
    setBusy(key); setError(null); setNotice(null); setOneTimeSecret(null);
    try {
      const result = await moduleShellApi.techdeck.literalAction(path, input, options);
      const secret = result.publicPath ?? result.rawToken ?? result.rawKey;
      if (secret) setOneTimeSecret(String(secret));
      setNotice(key === 'packet' ? 'Compliance package started. Refresh in a moment to download it.' : 'Saved. This organization’s workspace is up to date.');
      await load();
      return result;
    } catch (err) { setError(errorMessage(err)); return null; }
    finally { setBusy(null); }
  };

  const submit = (key: string, path: string, convert?: (input: Record<string, string>) => Record<string, unknown>, options?: ActionOptions) =>
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = event.currentTarget;
      const input = values(form);
      void act(key, path, convert ? convert(input) : input, options).then(result => { if (result) form.reset(); });
    };

  const downloadCompliancePacket = async (id: string) => {
    const key = `packet-download-${id}`;
    setBusy(key); setError(null); setNotice(null);
    try {
      saveBlob(await moduleShellApi.techdeck.downloadCompliancePacket(id), `techdeck-compliance-${id}.zip`);
      setNotice('Compliance package downloaded.');
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(null); }
  };

  const requestGuidance = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canWrite || busy === 'itops') return;
    const query = values(event.currentTarget).query;
    const requestTenant = tenantKey;
    if (guidanceRequest.current?.query !== query) guidanceRequest.current = { query, key: crypto.randomUUID() };
    setBusy('itops'); setError(null); setNotice(null); setGuidance(null);
    try {
      const result = await moduleShellApi.techdeck.literalAction('itops/query', { query }, {
        idempotencyKey: guidanceRequest.current.key,
      });
      if (guidanceTenant.current === requestTenant) {
        setGuidance({ ...result.guidance, tenantKey: requestTenant });
        setNotice('Guidance is ready for your review. No commands were run.');
      }
    } catch (err) { if (guidanceTenant.current === requestTenant) setError(guidanceErrorMessage(err)); }
    finally { if (guidanceTenant.current === requestTenant) setBusy(null); }
  };

  return (
    <section id="techdeck-literal-workspace" className="techdeck-panel tdl-console" data-testid="techdeck-literal-workspace" data-can-write={canWrite ? 'true' : 'false'} data-can-manage={canManage ? 'true' : 'false'} tabIndex={-1}>
      <style>{`.tdl-console .tdl-field{display:grid;gap:6px;font-size:13px;font-weight:600}.tdl-console .tdl-field input{width:100%;min-width:0}`}</style>
      <header className="tdl-heading">
        <div><span>Client service controls</span><h2>Service automation and trust operations</h2><p>Calendar, client portal, licensing, service status, integrations, secure intake, and repeatable compliance packages.</p></div>
        <button type="button" onClick={() => void load()} disabled={loading}><RefreshCw size={15} className={loading ? 'tdl-spin' : ''} />Refresh</button>
      </header>
      {!canWrite && <div className="tdl-read-only" role="status" data-testid="techdeck-literal-read-only"><ShieldCheck size={16} /><span><strong>Read-only service controls.</strong> You can review schedules, client access, licenses, service status, integrations, intake, and compliance history. Ask an organization administrator for edit access before making changes.</span></div>}
      {canWrite && !canManage && ['portal', 'licenses', 'status', 'webhooks', 'api-tokens'].includes(area) && <div className="tdl-manager-note" role="status"><ShieldCheck size={16} /><span><strong>Administrator-controlled area.</strong> You can review these settings; an organization administrator must change them.</span></div>}
      {error && <div className="tdl-error" role="alert">{error}</div>}
      {notice && <div className="tdl-notice" role="status">{notice}</div>}
      {oneTimeSecret && <div className="tdl-secret" role="status"><strong>Copy now — shown once:</strong><code>{oneTimeSecret}</code></div>}
      {loading && !workspace ? <div className="tdl-loading" aria-busy="true">Loading service controls…</div> : <div className="tdl-grid">
        {area === 'calendar' && <article id="techdeck-calendar" className="tdl-card">
          <h3><CalendarClock size={17} />Calendar and recurrence</h3>
          <RowList rows={workspace?.appointments ?? []} empty="No appointments scheduled." label={row => <><strong>{row.title}</strong><span>{new Date(String(row.starts_at)).toLocaleString()}</span></>} />
          {canWrite && <form onSubmit={submit('appointment', 'appointments', input => ({ ...input, startsAt: new Date(input.startsAt).toISOString(), endsAt: new Date(input.endsAt).toISOString() }))}>
            <label className="tdl-field">Appointment title<input name="title" required aria-label="Appointment title" placeholder="Appointment title" /></label><label className="tdl-field">Starts at<input name="startsAt" required type="datetime-local" aria-label="Starts at" /></label><label className="tdl-field">Ends at<input name="endsAt" required type="datetime-local" aria-label="Ends at" /></label><button disabled={busy === 'appointment'}>Schedule</button>
          </form>}
          <RowList rows={workspace?.schedules ?? []} empty="No recurring ticket rules." label={row => <><strong>{row.name}</strong><span>{row.enabled ? 'Enabled' : 'Paused'} · every {row.interval_seconds}s</span></>} />
          {canManage && <form onSubmit={submit('recurrence', 'recurring-tickets', input => ({ name: input.name, title: input.ticketTitle, intervalDays: Number(input.intervalDays), nextRunAt: new Date().toISOString(), priority: 'medium' }))}>
            <label className="tdl-field">Recurring rule name<input name="name" required aria-label="Recurring rule name" placeholder="Rule name" /></label><label className="tdl-field">Generated ticket title<input name="ticketTitle" required aria-label="Generated ticket title" placeholder="Generated ticket title" /></label><label className="tdl-field">Interval days<input name="intervalDays" required type="number" min="1" max="30" defaultValue="1" aria-label="Interval days" /></label><button disabled={busy === 'recurrence'}>Create rule</button>
          </form>}
        </article>}

        {area === 'portal' && <article id="techdeck-portal" className="tdl-card">
          <h3><ShieldCheck size={17} />Scoped client portal</h3>
          <RowList rows={workspace?.portalAssignments ?? []} empty="No portal assignments." label={row => <><strong>{row.organization_name}</strong><span>{row.site_name ?? 'All assigned sites'} · assigned member</span></>} />
          {canManage && <PortalAssignmentForm key={tenantKey} tenantKey={tenantKey} busy={busy === 'portal'} onAssign={input => act('portal', 'portal-assignments', input)} />}
          <p className="tdl-note">Portal users see and comment only on tickets for their assigned Directory clients and sites.</p>
        </article>}

        {area === 'licenses' && <article id="techdeck-licenses" className="tdl-card">
          <h3><KeyRound size={17} />License server</h3>
          <RowList rows={workspace?.licenseProducts ?? []} empty="No licensed products." label={row => <><strong>{row.name}</strong><span>{row.key_count ?? 0} issued keys</span>{canManage && <button type="button" onClick={() => void act(`key-${row.id}`, `license/products/${row.id}/keys`, { label: 'Operator-issued key', maxActivations: 1 })}>Issue key</button>}</>} />
          {canManage && <form onSubmit={submit('license', 'license/products')}><input name="name" required aria-label="Licensed product name" placeholder="Product name" /><input name="slug" required aria-label="Licensed product slug" pattern="[a-z0-9-]+" placeholder="product-slug" /><input name="description" aria-label="License purpose" placeholder="License purpose" /><button disabled={busy === 'license'}>Add product</button></form>}
          <p className="tdl-note">New license keys appear once. TechDeck keeps a protected fingerprint and limits repeated activation attempts.</p>
        </article>}

        {area === 'status' && <article id="techdeck-status" className="tdl-card">
          <h3><RadioTower size={17} />Public status</h3>
          {(workspace?.statusPages??[]).length===0&&<p className="tdl-empty">No status pages recorded.</p>}
          <ul className="tdl-list">{(workspace?.statusPages??[]).map(row=><li key={String(row.id)}><strong>{row.title}</strong><span>/{row.public_slug} - {row.public?'Public':'Private'} - {row.component_count??0} components - {row.incident_count??0} incidents</span>{canManage&&canWrite&&<button type="button" aria-expanded={statusWorkPage===row.id} onClick={()=>setStatusWorkPage(last=>last===row.id?undefined:String(row.id))}>{statusWorkPage===row.id?'Close status work':'Manage exact status page: '+row.title}</button>}</li>)}</ul>
          {canManage&&canWrite&&statusWorkPage&&(workspace?.statusPages??[]).some(row=>row.id===statusWorkPage)&&<TechDeckStatusWork key={tenantKey+':'+statusWorkPage} tenantKey={tenantKey} pageId={statusWorkPage} onSaved={()=>void load()}/>}

          {canManage && <form onSubmit={submit('status', 'status/pages', input => ({ title: input.title, publicSlug: input.slug, description: input.description, public: true }))}><input name="title" required aria-label="Status page title" placeholder="Status page title" /><input name="slug" required aria-label="Public status slug" pattern="[a-z0-9-]+" placeholder="public-slug" /><input name="description" aria-label="Public status summary" placeholder="Public summary" /><button disabled={busy === 'status'}>Publish page</button></form>}
        </article>}

        {area === 'webhooks' && <article id="techdeck-webhooks" className="tdl-card">
          <h3><Webhook size={17} />Signed webhooks</h3>
          <RowList rows={workspace?.webhooks ?? []} empty="No webhook endpoints." label={row => <><strong>{row.name}</strong><span>{row.enabled ? 'Enabled' : 'Disabled'} · {row.endpoint_url}</span></>} />
          {canManage && <form onSubmit={submit('webhook', 'webhooks', input => ({ name: input.name, url: input.url, secret: input.secret, eventTypes: ['techdeck.status.incident_updated'] }))}><input name="name" required aria-label="Webhook endpoint name" placeholder="Endpoint name" /><input name="url" required type="url" aria-label="Webhook endpoint URL" placeholder="https://receiver.example/hook" /><input name="secret" required type="password" minLength={16} aria-label="Webhook signing secret" placeholder="Signing secret" /><button disabled={busy === 'webhook'}>Add endpoint</button></form>}
          <p className="tdl-note">Each delivery is signed, rejects unsafe destinations, retries temporary failures, and keeps a troubleshooting history.</p>
        </article>}

        {area === 'api-tokens' && <article id="techdeck-api-tokens" className="tdl-card">
          <h3><KeyRound size={17} />Automation access keys</h3>
          <RowList rows={workspace?.apiTokens ?? []} empty="No automation access keys." label={row => <><strong>{row.name}</strong><span>{row.identity_name} · {row.revoked_at ? 'Revoked' : 'Active'} · {row.token_prefix}</span></>} />
          {canManage && <form onSubmit={submit('token', 'api-tokens', input => ({ identityName: input.identityName, tokenName: input.tokenName, description: 'TechDeck headless client', scopes: ['techdeck:read'] }))}><input name="identityName" required aria-label="Automation identity" placeholder="Automation name" /><input name="tokenName" required aria-label="Access key label" placeholder="Access key label" /><button disabled={busy === 'token'}>Issue read-only key</button></form>}
          <p className="tdl-note">Automated ticket and evidence requests are checked for identity, allowed access, expiration, and revocation.</p>
        </article>}

        {area === 'compliance' && <article id="techdeck-secure-intake" className="tdl-card">
          <h3><ShieldCheck size={17} />Secure evidence intake</h3>
          <RowList rows={workspace?.intakeSpaces ?? []} empty="No intake spaces." label={row => <><strong>{row.name}</strong><span>{row.external_uploads_enabled ? 'External uploads enabled' : 'Internal only'} · {row.retention_days} day retention</span>{canWrite && <button type="button" onClick={() => void act(`intake-${row.id}`, 'intake/requests', { spaceId: row.id, title: `Evidence request for ${row.name}`, maxUploads: 5, oneTimeUse: false })}>Create request</button>}</>} />
          {canManage && <form onSubmit={submit('space', 'intake/spaces', input => ({ name: input.name, slug: input.slug, description: input.description, allowedFileTypes: ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'], externalUploadsEnabled: true, retentionDays: 30 }))}><input name="name" required aria-label="Intake space name" placeholder="Intake space" /><input name="slug" required aria-label="Intake space slug" pattern="[a-z0-9-]+" placeholder="intake-slug" /><input name="description" aria-label="Uploader instructions" placeholder="Uploader instructions" /><button disabled={busy === 'space'}>Create space</button></form>}
          <RowList rows={workspace?.intakeRequests ?? []} empty="No outstanding upload requests." label={row => <><strong>{row.title}</strong><span>{row.upload_count}/{row.max_uploads} uploads · expires {new Date(String(row.expires_at)).toLocaleDateString()}</span></>} />
        </article>}

        {area === 'compliance' && <article id="techdeck-compliance" className="tdl-card">
          <h3><FileArchive size={17} />Compliance packages and IT guidance</h3>
          <RowList rows={workspace?.exports ?? []} empty="No compliance packages have been created yet." label={row => <><strong>Compliance package</strong><span>{packageStatus(row.status, row.attachment_scan_status)} · requested {new Date(row.created_at).toLocaleString()}</span>{row.status === 'completed' && ['clean', 'unavailable'].includes(row.attachment_scan_status) && row.result_attachment_id && <button type="button" disabled={busy === `packet-download-${row.id}`} onClick={() => void downloadCompliancePacket(row.id)}><Download size={14} />Download package</button>}</>} />
          {canWrite && <button type="button" className="tdl-wide" disabled={busy === 'packet'} onClick={() => void act('packet', 'compliance-packets', { filters: {} }, { idempotencyKey: crypto.randomUUID() })}>Build compliance package</button>}
          {canWrite && <form onSubmit={requestGuidance} aria-busy={busy === 'itops'}><textarea name="query" required maxLength={4000} aria-label="IT operations guidance request" placeholder="Ask for documentation-only diagnostic guidance without passwords, client records, or medical information." /><button disabled={busy === 'itops'}>{busy === 'itops' ? 'Generating guidance…' : 'Generate guidance'}</button></form>}
          {guidance?.tenantKey === tenantKey && <section aria-label="IT operations guidance" aria-live="polite"><h4>Review before taking action</h4><p>{guidance.summary}</p><ul>{guidance.checks.map((check, index) => <li key={index}>{check}</li>)}</ul><p className="tdl-note">These are suggested checks. No commands were run.</p></section>}
          <p className="tdl-note">The package includes an index, recorded file checks, and activity history for review. AI output is guidance only—TechDeck does not run scripts automatically.</p>
        </article>}
      </div>}
      <style>{css}</style>
    </section>
  );
}

const css = `
  .tdl-console{padding:18px;display:grid;gap:14px}.tdl-heading{display:flex;gap:16px;justify-content:space-between;align-items:flex-start}.tdl-heading span{color:#38bdf8;font-size:11px;font-weight:900;text-transform:uppercase;letter-spacing:.08em}.tdl-heading h2{margin:4px 0;color:#e5eefc;font-size:20px}.tdl-heading p{margin:0;color:#8fa3bd;font-size:13px;line-height:1.5;max-width:760px}.tdl-heading button,.tdl-card button{border:1px solid rgba(56,189,248,.35);background:#0c4a6e;color:#e0f2fe;border-radius:6px;padding:8px 10px;display:inline-flex;align-items:center;justify-content:center;gap:7px;font:inherit;font-size:12px;font-weight:800;cursor:pointer}.tdl-heading button:disabled,.tdl-card button:disabled{opacity:.5;cursor:not-allowed}.tdl-error,.tdl-notice,.tdl-secret,.tdl-read-only,.tdl-manager-note{border-radius:6px;padding:10px 12px;font-size:13px}.tdl-error{border:1px solid rgba(239,68,68,.45);background:rgba(127,29,29,.2);color:#fecaca}.tdl-notice{border:1px solid rgba(34,197,94,.35);background:rgba(20,83,45,.18);color:#bbf7d0}.tdl-read-only,.tdl-manager-note{display:flex;align-items:center;gap:8px;border:1px solid rgba(148,163,184,.32);background:#101826;color:#cbd5e1}.tdl-read-only svg,.tdl-manager-note svg{color:#7dd3fc;flex:none}.tdl-secret{display:grid;gap:6px;border:1px solid rgba(245,158,11,.45);background:#1c1408;color:#fde68a}.tdl-secret code{overflow-wrap:anywhere;user-select:all;color:#fff}.tdl-loading,.tdl-empty,.tdl-note{color:#8fa3bd;font-size:12px}.tdl-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}.tdl-card{border:1px solid rgba(148,163,184,.2);background:#080d16;border-radius:8px;padding:14px;display:grid;gap:11px;align-content:start}.tdl-card h3{margin:0;color:#e5eefc;font-size:15px;display:flex;align-items:center;gap:8px}.tdl-card h3 svg{color:#38bdf8}.tdl-card form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.tdl-card input,.tdl-card textarea{box-sizing:border-box;width:100%;border:1px solid rgba(148,163,184,.25);background:#101826;color:#e5eefc;border-radius:6px;padding:9px;font:inherit;font-size:12px;color-scheme:dark}.tdl-card textarea{grid-column:1/-1;min-height:72px;resize:vertical}.tdl-card form button{align-self:stretch}.tdl-card input:focus,.tdl-card textarea:focus,.tdl-card button:focus-visible{outline:2px solid rgba(56,189,248,.55);outline-offset:1px}.tdl-list{list-style:none;margin:0;padding:0;display:grid;gap:6px}.tdl-list li{border-left:2px solid rgba(56,189,248,.4);padding:5px 8px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 8px;align-items:center}.tdl-list strong{color:#dce9f8;font-size:12px;overflow-wrap:anywhere}.tdl-list span{grid-column:1;color:#8fa3bd;font-size:11px;overflow-wrap:anywhere}.tdl-list button{grid-column:2;grid-row:1/3;padding:6px 8px}.tdl-wide{width:100%}.tdl-spin{animation:tdl-spin 1s linear infinite}@keyframes tdl-spin{to{transform:rotate(360deg)}}@media(max-width:900px){.tdl-grid{grid-template-columns:1fr}}@media(max-width:560px){.tdl-heading{display:grid}.tdl-card form{grid-template-columns:1fr}.tdl-card textarea{grid-column:auto}.tdl-list li{grid-template-columns:1fr}.tdl-list button{grid-column:1;grid-row:auto;justify-self:start}}
`;
