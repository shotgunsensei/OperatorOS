'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { moduleShellApi, type TradeFlowKitJob } from '@/lib/auth';
import TradeFlowKitRecordPicker from './TradeFlowKitRecordPicker';

type Command = { key: string; customerId: string; title: string; priority: string };
const control = { minHeight: 44, width: '100%', border: '1px solid var(--tfk-border)', borderRadius: 7, padding: '8px 10px', background: 'var(--tfk-panel-soft)', color: 'var(--tfk-foreground)', boxSizing: 'border-box' as const };
const action = { minHeight: 44, padding: '8px 14px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, border: 0, borderRadius: 8, background: 'var(--tfk-primary)', color: 'var(--tfk-primary-foreground, white)', fontWeight: 800, cursor: 'pointer' };
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const readableJob = (value: TradeFlowKitJob | undefined, id: string, customerId: string) => value?.id === id && value.customerId === customerId && Number.isSafeInteger(value.number) && Number(value.number) > 0 && Number.isSafeInteger(value.version) && value.version > 0 && typeof value.title === 'string';

export default function TradeFlowKitNewJob({ tenantKey, routePrefix, initialCustomerId }: { tenantKey: string; routePrefix: string; initialCustomerId?: string }) {
  const [open, setOpen] = useState(Boolean(initialCustomerId));
  const [customerId, setCustomerId] = useState(initialCustomerId ?? '');
  const [customerReady, setCustomerReady] = useState(false);
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState('normal');
  const [phase, setPhase] = useState<'draft' | 'pending' | 'uncertain' | 'verified'>('draft');
  const [notice, setNotice] = useState('');
  const [verified, setVerified] = useState<TradeFlowKitJob | null>(null);
  const command = useRef<Command | null>(null);
  const confirmedId = useRef<string | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  const current = useCallback(() => mounted.current, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (phase !== 'pending' && phase !== 'uncertain') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [phase]);

  function reset() {
    command.current = null; confirmedId.current = null; setVerified(null); setNotice(''); setPhase('draft');
    setTitle(''); setPriority('normal'); setCustomerReady(false); setCustomerId('');
  }

  async function execute() {
    const attempt = command.current;
    if (!attempt || busy.current || !current()) return;
    const firstAttempt = phase === 'draft';
    busy.current = true; setPhase('pending'); setNotice('');
    try {
      let id = confirmedId.current;
      if (!id) {
        const created = await moduleShellApi.tradeflowkit.createJob({ customerId: attempt.customerId, title: attempt.title, priority: attempt.priority }, attempt.key, tenantKey);
        if (!current()) return;
        if (!validId(created?.id) || created.customerId !== attempt.customerId) throw new Error('Creation receipt is unavailable.');
        id = created.id; confirmedId.current = id;
      }
      const result = await moduleShellApi.tradeflowkit.job(id, tenantKey);
      if (!current()) return;
      const job = result?.job as TradeFlowKitJob | undefined;
      if (!job || !readableJob(job, id, attempt.customerId)) throw new Error('Exact job could not be verified.');
      setVerified(job); setPhase('verified');
    } catch (error) {
      if (!current()) return;
      const problem = error as { status?: number; error?: string; code?: string };
      if (firstAttempt && !confirmedId.current && [400, 401, 403, 404].includes(problem?.status ?? 0)) {
        command.current = null; setPhase('draft'); setNotice(problem.error || 'The job was not created. Review access and the selected customer.');
      } else {
        setPhase('uncertain'); setNotice(confirmedId.current
          ? 'Job creation was reported, but the saved job is not confirmed. Verify the exact job before creating another.'
          : 'The job is not confirmed. Retry the same request to recover its result without creating a duplicate. Do not create another job until this is resolved.');
      }
    } finally { busy.current = false; }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (phase !== 'draft' || busy.current || !customerId || !customerReady || title.trim().length < 2) return;
    command.current = { key: `native-job:${crypto.randomUUID()}`, customerId, title: title.trim(), priority };
    void execute();
  }

  if (!open) return <button style={action} type="button" onClick={() => setOpen(true)}><Plus size={18} /> New job</button>;
  const locked = phase !== 'draft';
  return <form data-testid="tradeflowkit-job-create" onSubmit={submit} style={{ display: 'grid', gap: 12, maxWidth: 600, minWidth: 0, padding: 16, border: '1px solid var(--tfk-border)', borderRadius: 10, background: 'var(--tfk-card)' }} aria-label="Create a customer job">
    <div><h3 style={{ margin: '0 0 6px' }}>New customer job</h3><p style={{ margin: 0 }}>Choose an active customer and name the work. Schedule and assign it in the saved job.</p></div>
    {phase !== 'verified' && <>
      <TradeFlowKitRecordPicker kind="customers" label="Job customer" value={customerId} onChange={id => { setCustomerReady(false); setCustomerId(id); }} current={current} disabled={locked} onValidityChange={setCustomerReady} tenantKey={tenantKey} />
      <label style={{ display: 'grid', gap: 5 }}>Job title<input aria-label="Job title" placeholder="Job title" style={control} required minLength={2} maxLength={200} disabled={locked} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label style={{ display: 'grid', gap: 5 }}>Priority<select style={control} value={priority} disabled={locked} onChange={event => setPriority(event.target.value)}><option value="low">Low</option><option value="normal">Normal</option><option value="urgent">Urgent</option></select></label>
    </>}
    {notice && <p role="alert" style={{ margin: 0, color: 'var(--tfk-danger)' }}>{notice}</p>}
    {phase === 'pending' && <p role="status">Saving and verifying this job…</p>}
    {phase === 'draft' && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><button style={action} disabled={!customerId || !customerReady || title.trim().length < 2}>Add job</button><button style={{ ...control, width: 'auto' }} type="button" onClick={() => { reset(); setOpen(false); }}>Cancel</button></div>}
    {phase === 'uncertain' && <button type="button" style={action} onClick={() => void execute()}>{confirmedId.current ? 'Verify saved job' : 'Retry same request'}</button>}
    {phase === 'verified' && verified && <div role="status" style={{ display: 'grid', gap: 10 }}><strong>Job #{verified.number} saved and verified: {verified.title}</strong><a style={action} href={`${routePrefix}/jobs/${encodeURIComponent(verified.id)}`}>Open job</a><button type="button" style={control} onClick={reset}>Create another job</button></div>}
  </form>;
}
