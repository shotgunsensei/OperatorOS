'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useTenant } from '@/components/TenantProvider';
import { useModuleAccessLevel } from '@/components/ModuleAccessContext';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import { getActiveTenantId, moduleShellApi, type ModuleWorkflowItem } from '@/lib/auth';
import { INDUSTRY_BOARDS, type IndustryBoardSlug } from '@operatoros/sdk/native-industry-boards';

const blank = { title: '', reference: '', date: '', notes: '' };
const readableStatus = (stage: string) => stage.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());

export function nativeIndustryShell(slug: IndustryBoardSlug) {
  function NativeIndustryShell(_props: { baseUrl?: string; routePath?: string }) {
    const { activeTenant } = useTenant();
    const access = useModuleAccessLevel();
    if (!activeTenant || !access || access === 'none') return <p role="status">This module is not available for this organization.</p>;
    return <IndustryBoard key={activeTenant.id + ':' + slug} tenantId={activeTenant.id} slug={slug} canWrite={access === 'manager' || access === 'user'} />;
  }
  return NativeIndustryShell;
}

function IndustryBoard({ slug, tenantId, canWrite }: { slug: IndustryBoardSlug; tenantId: string; canWrite: boolean }) {
  const spec = INDUSTRY_BOARDS[slug];
  const [items, setItems] = useState<ModuleWorkflowItem[]>([]);
  const [draft, setDraft] = useState(blank);
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoaded(false); setError(''); setItems([]);
    if (getActiveTenantId() !== tenantId) {
      setError('Select this organization before opening the board.');
      return;
    }
    moduleShellApi.workflows.list(slug).then(result => {
      if (!active) return;
      if (getActiveTenantId() !== tenantId) { setError('Organization changed. Reload this board.'); return; }
      setItems(result.items); setLoaded(true);
    }).catch(() => { if (active) setError('Could not load this board.'); });
    return () => { active = false; };
  }, [slug, tenantId, revision]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !loaded || busy || getActiveTenantId() !== tenantId) return;
    const title = draft.title.trim(), reference = draft.reference.trim();
    if (title.length < 2 || !reference || !draft.date) { setError('Enter a name, reference, and date.'); return; }
    setError(''); setBusy(true);
    try {
      const saved = await moduleShellApi.workflows.create(slug, { title, summary: draft.notes.trim() || null, data: { reference, scheduledDate: draft.date } });
      if (getActiveTenantId() !== tenantId || saved.tenantId !== tenantId) return;
      setItems(rows => [saved, ...rows]); setDraft(blank);
    } catch { setLoaded(false); setError('Save not confirmed. Reload before retrying.'); }
    finally { setBusy(false); }
  }

  async function update(item: ModuleWorkflowItem, status: string) {
    if (!canWrite || !loaded || busy || item.tenantId !== tenantId || getActiveTenantId() !== tenantId || !spec.states.some(s => s === status)) return;
    setError(''); setBusy(true);
    try {
      const saved = await moduleShellApi.workflows.update(slug, item.id, { status, expectedVersion: item.version });
      if (getActiveTenantId() === tenantId && saved.tenantId === tenantId) setItems(rows => rows.map(row => row.id === saved.id ? saved : row));
    } catch { setLoaded(false); setError('Change not confirmed. Reload before editing.'); }
    finally { setBusy(false); }
  }

  return <section aria-label={spec.name} style={{ display: 'grid', gap: space.md }}>
    <header><h1>{spec.name}</h1><p style={{ color: semantic.textMuted }}>{spec.summary}</p></header>
    {canWrite && <form onSubmit={create} style={{ ...cardStyle, padding: space.lg, display: 'grid', gap: space.sm }}>
      <label>Name <input value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} required minLength={2} maxLength={160} /></label>
      <label>{spec.field1} <input value={draft.reference} onChange={e => setDraft(d => ({ ...d, reference: e.target.value }))} required maxLength={160} /></label>
      <label>Target date <input type="date" value={draft.date} onChange={e => setDraft(d => ({ ...d, date: e.target.value }))} required /></label>
      <label>{spec.field2} <textarea value={draft.notes} onChange={e => setDraft(d => ({ ...d, notes: e.target.value }))} maxLength={2000} /></label>
      <button type="submit" disabled={!loaded || busy} style={buttonStyles.primary}>Add {spec.record}</button>
    </form>}
    <div><button type="button" disabled={busy} onClick={() => setRevision(n => n + 1)} style={buttonStyles.secondary}>Reload board</button>
      {error ? <p role="alert">{error}</p> : !loaded ? <p role="status">Loading records.</p> : items.length === 0 ? <p>No records yet.</p> : null}</div>
    {items.map(item => <article key={item.id} style={{ ...cardStyle, padding: space.lg }}>
      <h2>{item.title}</h2>
      {typeof item.data?.reference === 'string' && <p>{spec.field1}: {item.data.reference}</p>}
      {typeof item.data?.scheduledDate === 'string' && <p>Target date: {item.data.scheduledDate}</p>}
      {item.summary && <p style={{ whiteSpace: 'pre-wrap' }}>{item.summary}</p>}
      <label>Status <select value={item.status} disabled={!loaded || !canWrite || busy} onChange={e => void update(item, e.target.value)}>
        {spec.states.map(stage => <option value={stage} key={stage}>{readableStatus(stage)}</option>)}
      </select></label>
    </article>)}
  </section>;
}
