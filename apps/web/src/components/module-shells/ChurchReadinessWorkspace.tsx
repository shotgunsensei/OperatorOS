'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { getActiveTenantId, moduleShellApi, type ModuleWorkflowItem } from '@/lib/auth';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';

const slug = 'church-ops';
const states = [
  ['planning', 'Planning'], ['needs_attention', 'Needs attention'], ['ready', 'Ready'], ['completed', 'Completed'],
] as const;

export default function ChurchReadinessWorkspace({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  return <ChurchReadinessBoard key={tenantId} tenantId={tenantId} canWrite={canWrite} />;
}

function ChurchReadinessBoard({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const [items, setItems] = useState<ModuleWorkflowItem[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [coverage, setCoverage] = useState('');
  const [handoff, setHandoff] = useState('');
  const scopeMatches = () => getActiveTenantId() === tenantId;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    if (!scopeMatches()) {
      setItems([]);
      setError('Select this organization before loading the board.');
      setLoading(false);
      return;
    }
    moduleShellApi.workflows.list(slug).then(result => {
      if (active && scopeMatches()) setItems(result.items);
    }).catch(() => { if (active) { setItems([]); setError('Could not load the readiness board.'); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [tenantId, generation]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || busy || loading || !scopeMatches() || title.trim().length < 2 || !date) return;
    setBusy(true);
    setError('');
    try {
      const item = await moduleShellApi.workflows.create(slug, {
        title: title.trim(), summary: handoff.trim() || null, data: { serviceDate: date, roleCoverage: coverage.trim() },
      });
      if (!scopeMatches()) return;
      setItems(current => [item, ...current]);
      setTitle(''); setDate(''); setCoverage(''); setHandoff('');
    } catch { setError('Could not confirm the save. Reload the board before retrying.'); }
    finally { setBusy(false); }
  }

  async function changeStatus(item: ModuleWorkflowItem, status: string) {
    if (!canWrite || busy || loading || !scopeMatches() || !states.some(([value]) => value === status)) return;
    setBusy(true);
    setError('');
    try {
      const updated = await moduleShellApi.workflows.update(slug, item.id, { status, expectedVersion: item.version });
      if (scopeMatches()) setItems(current => current.map(row => row.id === updated.id ? updated : row));
    } catch (err: unknown) {
      setError(err && typeof err === 'object' && 'status' in err && err.status === 409
        ? 'Someone changed this service. Reload the board before editing.'
        : 'Could not confirm the change. Reload the board before retrying.');
    } finally { setBusy(false); }
  }

  return (
    <section aria-labelledby="church-readiness" style={{ display: 'grid', gap: space.md }}>
      <header>
        <h1 id="church-readiness">Ready for Sunday</h1>
        <p style={{ color: semantic.textMuted }}>Plan each service, track role coverage, and keep open handoffs visible.</p>
      </header>
      {canWrite && <form onSubmit={add} style={{ ...cardStyle, display: 'grid', gap: space.sm, padding: space.lg }}>
        <label>Service name <input value={title} onChange={e => setTitle(e.target.value)} minLength={2} maxLength={160} required /></label>
        <label>Service date <input type="date" value={date} onChange={e => setDate(e.target.value)} required /></label>
        <label>Role coverage <input value={coverage} maxLength={200} onChange={e => setCoverage(e.target.value)} placeholder="Example: Need one usher" /></label>
        <label>Open handoff <textarea value={handoff} maxLength={2000} onChange={e => setHandoff(e.target.value)} /></label>
        <button type="submit" disabled={loading || busy} style={buttonStyles.primary}>Add service</button>
      </form>}
      <div>
        <button type="button" disabled={busy || loading} onClick={() => setGeneration(value => value + 1)} style={buttonStyles.secondary}>Reload board</button>
        {loading && <p role="status">Loading services…</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && !error && items.length === 0 && <p>No services scheduled yet.</p>}
      </div>
      {items.map(item => (
        <article key={item.id} style={{ ...cardStyle, padding: space.lg }}>
          <h2>{item.title}</h2>
          {typeof item.data?.serviceDate === 'string' && <p>{item.data.serviceDate}</p>}
          <p>Role coverage: {typeof item.data?.roleCoverage === 'string' && item.data.roleCoverage ? item.data.roleCoverage : 'Not recorded'}</p>
          {item.summary && <p style={{ whiteSpace: 'pre-wrap' }}>Handoff: {item.summary}</p>}
          <label>Status <select disabled={!canWrite || busy || loading} value={item.status}
            onChange={e => void changeStatus(item, e.target.value)}>
            {states.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
        </article>
      ))}
    </section>
  );
}
