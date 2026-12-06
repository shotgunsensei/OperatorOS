'use client';

import { useState, type FormEvent } from 'react';
import { buttonStyles, cardStyle, semantic, space } from '@/lib/design-tokens';
import { useIndustryRecords } from './useIndustryRecords';

const pane = { ...cardStyle, padding: space.lg };
const tiles = { display: 'grid', gap: space.md, gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%, 260px),1fr))' };
const line = { display: 'flex', flexWrap: 'wrap' as const, alignItems: 'center', gap: space.sm };
const form = { display: 'grid', gap: space.sm };
const muted = { color: semantic.textMuted };
type Data = Record<string, string | number | boolean | null>;

export default function ChurchOperations({ tenantId, canWrite }: { tenantId: string; canWrite: boolean }) {
  const { records, loading, error, working, reload, create, update } = useIndustryRecords('church-ops', tenantId, canWrite);
  const [view, setView] = useState<'services' | 'roster'>('services');
  const [mode, setMode] = useState<'upcoming' | 'all'>('upcoming');
  const [serviceId, setServiceId] = useState('');
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [localError, setLocalError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [editingService, setEditingService] = useState('');
  const volunteers = records.filter(r => r.kind === 'volunteer');
  const activeVolunteers = volunteers.filter(r => r.status === 'active');
  const services = records.filter(r => r.kind === 'service').sort((a, b) => [a.data.date, a.data.time].join(' ').localeCompare([b.data.date, b.data.time].join(' ')));
  const visibleServices = services.filter(r => mode === 'all' || r.status === 'planned');
  const selected = visibleServices.find(r => r.id === serviceId) ?? visibleServices[0];
  const slots = records.filter(r => r.kind === 'coverage' && r.data.serviceId === selected?.id);
  const open = slots.filter(r => r.status === 'open').length;
  const assigned = slots.filter(r => r.status === 'assigned').length;
  const confirmed = slots.filter(r => r.status === 'confirmed').length;
  const disabled = working || loading;
  const ready = slots.length > 0 && open === 0 && assigned === 0;

  async function handle(action: () => Promise<unknown>, success?: () => void) {
    setLocalError('');
    try { await action(); success?.(); }
    catch (err) { setLocalError(err instanceof Error ? err.message : 'The change was not saved.'); }
  }

  function submit(event: FormEvent<HTMLFormElement>, kind: string, status: string, details: (fields: FormData) => Data, success?: (id: string) => void) {
    event.preventDefault();
    const target = event.currentTarget;
    const fields = new FormData(target);
    void handle(async () => {
      const item = await create({ kind, status, title: String(fields.get('title') ?? ''), data: details(fields) });
      target.reset();
      if (item) success?.(item.id);
    });
  }

  return <section aria-label="Church Operations" style={{ display: 'grid', gap: space.md }}>
    <header style={{ ...pane, borderLeft: '4px solid var(--industry-accent, #a78bfa)' }}>
      <p style={muted}>CHURCH OPERATIONS</p>
      <h2>Service Planning & Volunteer Coverage</h2>
      <p>Plan each service, fill its roles from your roster, and confirm coverage before the day-of handoff.</p>
      <nav aria-label="Church workspaces" style={line}>
        <button type="button" aria-pressed={view === 'services'} style={view === 'services' ? buttonStyles.primary : buttonStyles.secondary} onClick={() => { setView('services'); setShowCreate(false); }}>Service plan</button>
        <button type="button" aria-pressed={view === 'roster'} style={view === 'roster' ? buttonStyles.primary : buttonStyles.secondary} onClick={() => { setView('roster'); setShowCreate(false); }}>Volunteer roster ({activeVolunteers.length})</button>
        <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => { setLocalError(''); void reload(); }}>Refresh</button>
      </nav>
    </header>
    {(error || localError) && <p role="alert">{localError || error}</p>}
    {loading && <p role="status">Loading church records…</p>}
    {view === 'roster' ? <div style={tiles}>
      <section style={pane}>
        <h3>Teams & volunteers</h3>
        {volunteers.length === 0 ? <p>No volunteers added yet.</p> : <ul>
          {volunteers.map(person => <li key={person.id}>
            <strong>{person.title}</strong> · {String(person.data.team)} · {person.status === 'active' ? 'Available for assignment' : 'Inactive'}
            {person.data.roleNotes && <p>{String(person.data.roleNotes)}</p>}
            {canWrite && <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void handle(() => update(person, { status: person.status === 'active' ? 'inactive' : 'active' }))}>{person.status === 'active' ? 'Mark inactive' : 'Reactivate'}</button>}
          </li>)}
        </ul>}
      </section>
      {canWrite && <form style={{ ...pane, ...form }} onSubmit={e => submit(e, 'volunteer', 'active', f => ({ team: String(f.get('team')), roleNotes: String(f.get('notes')) }))}>
        <h3>Add a volunteer</h3>
        <label>Volunteer name <input name="title" required minLength={2} maxLength={160} /></label>
        <label>Team <input name="team" required maxLength={90} placeholder="Hospitality, Worship, Media…" /></label>
        <label>Role notes <textarea name="notes" maxLength={300} /></label>
        <button type="submit" style={buttonStyles.primary} disabled={disabled}>Add to roster</button>
      </form>}
    </div> : <>
      <div style={line}>
        <label>Show services <select value={mode} onChange={e => setMode(e.target.value === 'all' ? 'all' : 'upcoming')}>
          <option value="upcoming">Open service plans</option><option value="all">All service plans</option>
        </select></label>
        {canWrite && <button type="button" style={buttonStyles.secondary} onClick={() => setShowCreate(v => !v)} aria-expanded={showCreate}>{showCreate ? 'Hide service form' : 'Plan a service'}</button>}
      </div>
      {canWrite && showCreate && <form style={{ ...pane, ...form }} onSubmit={e => submit(e, 'service', 'planned', f => ({ date: String(f.get('date')), time: String(f.get('time')), location: String(f.get('location')), handoff: String(f.get('handoff')) }), id => { setServiceId(id); setShowCreate(false); })}>
        <h3>Plan a service</h3>
        <label>Service name <input name="title" required minLength={2} maxLength={160} /></label>
        <div style={line}>
          <label>Local date <input name="date" type="date" required /></label>
          <label>Local start <input name="time" type="time" required /></label>
        </div>
        <label>Location <input name="location" required maxLength={120} /></label>
        <label>Team handoff <textarea name="handoff" maxLength={600} /></label>
        <button type="submit" style={buttonStyles.primary} disabled={disabled}>Save service plan</button>
      </form>}
      <div style={tiles}>
        <section style={pane} aria-label="Service schedule">
          <h3>Service schedule</h3>
          {visibleServices.length === 0 ? <p>{loading ? 'Loading schedule…' : 'No service plans in this view.'}</p> : visibleServices.map(entry => <article key={entry.id} style={{ marginBlock: space.sm }}>
            <button type="button" style={buttonStyles.secondary} aria-pressed={entry.id === selected?.id} onClick={() => setServiceId(entry.id)}>
              {String(entry.data.date)} · {String(entry.data.time)} · {entry.title}
            </button>
            <p style={muted}>{String(entry.data.location)} · {entry.status}</p>
          </article>)}
        </section>
        {selected && <section style={pane} aria-label="Coverage and handoff" key={selected.id}>
          <h3>{selected.title}: Coverage & handoff</h3>
          <p><strong>{selected.status === 'cancelled' ? 'Service cancelled' : selected.status === 'completed' ? 'Service held' : ready ? 'Coverage confirmed' : 'Coverage still needed'}</strong> · {open} open · {assigned} awaiting confirmation · {confirmed} confirmed</p>
          {selected.data.handoff && <p style={{ whiteSpace: 'pre-wrap' }}><strong>Handoff:</strong> {String(selected.data.handoff)}</p>}
          {canWrite && selected.status === 'planned' && <>
            <button type="button" style={buttonStyles.secondary} aria-expanded={editingService === selected.id} onClick={() => setEditingService(editingService === selected.id ? '' : selected.id)}>
              {editingService === selected.id ? 'Close service editor' : 'Edit schedule and handoff'}
            </button>
            {editingService === selected.id && <form style={{ ...form, marginBlock: space.md }} onSubmit={event => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              void handle(() => update(selected, { title: String(fields.get('title')), data: { date: String(fields.get('date')), time: String(fields.get('time')), location: String(fields.get('location')), handoff: String(fields.get('handoff')) } }), () => setEditingService(''));
            }}>
              <label>Service name <input name="title" required minLength={2} maxLength={160} defaultValue={selected.title} /></label>
              <div style={line}>
                <label>Local date <input name="date" type="date" required defaultValue={String(selected.data.date)} /></label>
                <label>Local start <input name="time" type="time" required defaultValue={String(selected.data.time)} /></label>
              </div>
              <label>Location <input name="location" required maxLength={120} defaultValue={String(selected.data.location)} /></label>
              <label>Team handoff <textarea name="handoff" maxLength={600} defaultValue={String(selected.data.handoff)} /></label>
              <button type="submit" style={buttonStyles.primary} disabled={disabled}>Update service plan</button>
            </form>}
          </>}
          {slots.length === 0 && <p>Add the roles this service needs to start tracking coverage.</p>}
          {slots.map(slot => <article key={slot.id} style={{ borderTop: '1px solid currentColor', paddingBlock: space.sm }}>
            <h4>{slot.title}</h4>
            <p>{slot.status === 'confirmed' ? 'Confirmed' : slot.status === 'assigned' ? 'Awaiting confirmation' : 'Unfilled'}{slot.data.assignment ? ' · ' + String(slot.data.assignment) : ''}</p>
            {slot.data.handoff && <p style={muted}>{String(slot.data.handoff)}</p>}
            {canWrite && selected.status === 'planned' && <div style={line}>
              {slot.status === 'open' ? <>
                <label>Assign {slot.title} <select value={assignments[slot.id] ?? ''} onChange={e => setAssignments(previous => ({ ...previous, [slot.id]: e.target.value }))}>
                  <option value="">Choose active volunteer</option>
                  {activeVolunteers.map(person => <option key={person.id} value={person.id}>{person.title} · {String(person.data.team)}</option>)}
                </select></label>
                <button type="button" style={buttonStyles.secondary} disabled={disabled || !assignments[slot.id]} onClick={() => {
                  const person = activeVolunteers.find(volunteer => volunteer.id === assignments[slot.id]);
                  if (person) void handle(() => update(slot, { status: 'assigned', data: { ...slot.data, assignment: person.title } }));
                }}>Assign role</button>
              </> : <>
                {slot.status === 'assigned' && <button type="button" style={buttonStyles.primary} disabled={disabled} onClick={() => void handle(() => update(slot, { status: 'confirmed' }))}>Record confirmation</button>}
                <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void handle(() => update(slot, { status: 'open', data: { ...slot.data, assignment: '' } }))}>Reopen for substitution</button>
              </>}
            </div>}
          </article>)}
          {canWrite && selected.status === 'planned' && <>
            <form style={form} onSubmit={e => submit(e, 'coverage', 'open', f => ({ serviceId: selected.id, assignment: '', handoff: String(f.get('handoff')) }))}>
              <h4>Add a coverage slot</h4>
              <label>Role <input name="title" required minLength={2} maxLength={160} placeholder="Greeter, sound tech…" /></label>
              <label>Role handoff <input name="handoff" maxLength={400} /></label>
              <button type="submit" style={buttonStyles.secondary} disabled={disabled}>Add role slot</button>
            </form>
            <div style={{ ...line, marginTop: space.md }}>
              <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void handle(() => update(selected, { status: 'completed' }))}>Record service held</button>
              <button type="button" style={buttonStyles.secondary} disabled={disabled} onClick={() => void handle(() => update(selected, { status: 'cancelled' }))}>Cancel service</button>
            </div>
          </>}
        </section>}
      </div>
    </>}
  </section>;
}
