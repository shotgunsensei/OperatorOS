'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { getActiveTenantId, moduleShellApi, type ModuleWorkflowItem } from '@/lib/auth';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';

const slug = 'consignment';
const stages = [
  ['received', 'Received'], ['on_floor', 'On floor'], ['sold', 'Sold'], ['returned', 'Returned'],
] as const;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const empty = { title: '', reference: '', price: '' };

function askingPriceCents(input: string) {
  if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(input)) return null;
  const [whole, part = ''] = input.split('.');
  const cents = Number(whole) * 100 + Number(part.padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

export default function ConsignmentIntakeWorkspace({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const [items, setItems] = useState<ModuleWorkflowItem[]>([]);
  const [draft, setDraft] = useState(empty);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const matches = () => getActiveTenantId() === tenantId;

  useEffect(() => {
    let active = true;
    setReady(false); setError(''); setItems([]);
    if (getActiveTenantId() !== tenantId) {
      setError('Select this organization to view its inventory.');
      return;
    }
    moduleShellApi.workflows.list(slug).then(result => {
      if (!active) return;
      if (getActiveTenantId() !== tenantId) { setError('Organization changed. Reload the inventory.'); return; }
      setItems(result.items); setReady(true);
    }).catch(() => { if (active) setError('Could not load the intake board.'); });
    return () => { active = false; };
  }, [tenantId, revision]);

  async function receive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite || !ready || busy || !matches()) return;
    const title = draft.title.trim(), reference = draft.reference.trim();
    const cents = askingPriceCents(draft.price.trim());
    if (title.length < 2 || !reference || cents === null) {
      setError('Enter an item name, a consignor reference, and a positive USD price with up to two decimal places.');
      return;
    }
    setBusy(true); setError('');
    try {
      const item = await moduleShellApi.workflows.create(slug, { title, data: { consignorReference: reference, askingPriceCents: cents } });
      if (!matches()) return;
      setItems(rows => [item, ...rows]); setDraft(empty);
    } catch { setReady(false); setError('Save was not confirmed. Reload the board before retrying.'); }
    finally { setBusy(false); }
  }

  async function setStage(item: ModuleWorkflowItem, status: string) {
    if (!canWrite || !ready || busy || !matches() || !stages.some(([value]) => value === status)) return;
    setBusy(true); setError('');
    try {
      const updated = await moduleShellApi.workflows.update(slug, item.id, { status, expectedVersion: item.version });
      if (matches()) setItems(rows => rows.map(row => row.id === updated.id ? updated : row));
    } catch { setReady(false); setError('Change was not confirmed. Reload the board before editing.'); }
    finally { setBusy(false); }
  }

  return <section aria-labelledby="consignment-intake" style={{ display: 'grid', gap: space.md }}>
    <header><h1 id="consignment-intake">Consignment intake</h1>
      <p style={{ color: semantic.textMuted }}>Record items, asking prices, and whether each item is on the floor, sold, or returned. This board does not process payments or payouts.</p></header>
    {canWrite && <form onSubmit={receive} style={{ ...cardStyle, display: 'grid', gap: space.sm, padding: space.lg }}>
      <label>Item name <input value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))} required minLength={2} maxLength={160} /></label>
      <label>Consignor reference <input value={draft.reference} onChange={e => setDraft(d => ({ ...d, reference: e.target.value }))} required maxLength={80} /></label>
      <label>Asking price (USD) <input inputMode="decimal" value={draft.price} onChange={e => setDraft(d => ({ ...d, price: e.target.value }))} required maxLength={9} /></label>
      <button type="submit" disabled={!ready || busy} style={buttonStyles.primary}>Receive item</button>
    </form>}
    <div><button type="button" disabled={busy} onClick={() => setRevision(value => value + 1)} style={buttonStyles.secondary}>Reload inventory</button>
      {error ? <p role="alert">{error}</p> : !ready ? <p role="status">Loading inventory.</p> : items.length === 0 ? <p>No items received yet.</p> : null}</div>
    {items.map(item => {
      const price = item.data?.askingPriceCents;
      const reference = item.data?.consignorReference;
      return <article key={item.id} style={{ ...cardStyle, padding: space.lg }}>
        <h2>{item.title}</h2>
        <p>Consignor: {typeof reference === 'string' ? reference : 'Not recorded'}</p>
        <p>Asking price: {typeof price === 'number' && Number.isSafeInteger(price) && price > 0 ? dollars.format(price / 100) : 'Not recorded'}</p>
        <label>Status <select value={item.status} disabled={!canWrite || !ready || busy} onChange={e => void setStage(item, e.target.value)}>
          {stages.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </article>;
    })}
  </section>;
}
