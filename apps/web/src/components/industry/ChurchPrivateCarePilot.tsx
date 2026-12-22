'use client';

import { useEffect, useId, useRef, useState } from 'react';

type Scope = { tenantId: string; sessionIdentity: string };
type Props = { scope: Scope; currentScope: () => Scope | null };
type Recipient = { rosterId: string; recipientId: string; caseVersion: number; displayName: string; availableUntil: string };
type Preview = {
  caseVersion: number; assignmentId: string; assignmentVersion: number; expectedAssigneeId: string;
  recipientDisplayName: string; expiresAt: string; state: 'not-shared' | 'shared' | 'revoked';
};
type Pending = {
  action: 'open' | 'select' | 'grant' | 'revoke';
  requestId: string;
  caseId?: string;
  recipient?: Recipient;
  preview?: Preview;
};
const endpoint = '/api/modules/church-ops/industry-operations/private-care';
const uuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const expiry = (value: unknown): value is string => typeof value === 'string' && Date.parse(value) > Date.now();
const revision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const localTime = (value: string) => new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium', timeStyle: 'short',
}).format(new Date(value));

const button = 'min-h-11 rounded-lg border border-slate-400 bg-white px-4 py-2 text-sm font-medium text-slate-950 focus-visible:ring-2 focus-visible:ring-sky-600 disabled:opacity-50';
const primary = button + ' border-sky-700 bg-sky-700 text-white';

// Isolated component only. A future host must mount this from a confirmed
// private pilot capability and supply its live signed session scope.
export function ChurchPrivateCarePilot(props: Props) {
  return <CareSession key={props.scope.tenantId + ':' + props.scope.sessionIdentity} {...props}/>;
}

function CareSession({ scope, currentScope }: Props) {
  const heading = useId();
  const abort = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const [working, setWorking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [caseId, setCaseId] = useState<string>();
  const [retention, setRetention] = useState<string>();
  const [recipients, setRecipients] = useState<Recipient[]>();
  const [chosen, setChosen] = useState<Recipient>();
  const [preview, setPreview] = useState<Preview>();
  const [review, setReview] = useState<'grant' | 'revoke'>();
  const [pending, setPending] = useState<Pending>();
  const [status, setStatus] = useState('');
  useEffect(() => () => abort.current?.abort(), []);
  const sameScope = () => {
    const current = currentScope();
    return current?.tenantId === scope.tenantId && current.sessionIdentity === scope.sessionIdentity;
  };

  async function read(path: string, signal: AbortSignal, body?: object) {
    if (!sameScope() || signal.aborted) throw new Error('scope');
    const response = await fetch(endpoint + path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'X-Tenant-Id': scope.tenantId, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error('unconfirmed');
    const json = await response.json();
    if (!sameScope() || signal.aborted) throw new Error('scope');
    return json;
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (busy.current || !sameScope()) return;
    busy.current = true;
    setWorking(true);
    const controller = new AbortController();
    abort.current = controller;
    setStatus('');
    try {
      await action(controller.signal);
    } catch {
      if (!controller.signal.aborted) setStatus('Could not confirm the result. Nothing new will be sent automatically.');
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  async function roster(id: string, signal: AbortSignal) {
    const result = await read('/' + id + '/recipients', signal);
    if (!Array.isArray(result.recipients) || !result.recipients.every((r: Recipient) =>
      uuid(r.rosterId) && uuid(r.recipientId) && revision(r.caseVersion) &&
      typeof r.displayName === 'string' && r.displayName.length <= 100 && expiry(r.availableUntil))) throw new Error('roster');
    setRecipients(result.recipients);
  }

  async function exactPreview(id: string, signal: AbortSignal, target: {
    assignee: string; assignment: string; version: number; caseVersion: number;
  }, state: Preview['state']) {
    const { preview: found } = await read('/' + id + '/consent', signal);
    if (!found || found.expectedAssigneeId !== target.assignee || found.assignmentId !== target.assignment ||
      found.assignmentVersion !== target.version || found.caseVersion !== target.caseVersion || found.state !== state ||
      typeof found.recipientDisplayName !== 'string' || found.recipientDisplayName.length > 100 || !expiry(found.expiresAt))
      throw new Error('preview');
    setPreview(found);
  }

  function submit(command: Pending) {
    void run(async signal => {
      setPending(command);
      const confirmed = { requestId: command.requestId, confirmed: true };
      if (command.action === 'open') {
        const { receipt } = await read('', signal, confirmed);
        if (receipt?.requestId !== command.requestId || !uuid(receipt.caseId) || !expiry(receipt.retentionUntil))
          throw new Error('receipt');
        setCaseId(receipt.caseId);
        setRetention(receipt.retentionUntil);
        setOpening(false);
        setPending(undefined);
        setStatus('Private request opened. No one else has access.');
        return;
      }
      if (!uuid(command.caseId)) throw new Error('case');
      const id = command.caseId;
      if (command.action === 'select' && command.recipient) {
        const { rosterId, recipientId, caseVersion } = command.recipient;
        const { receipt } = await read('/' + id + '/recipient', signal,
          { ...confirmed, rosterId, expectedAssigneeId: recipientId, caseVersion });
        if (receipt?.requestId !== command.requestId || receipt.recipientId !== recipientId ||
          !uuid(receipt.assignmentId) || !revision(receipt.assignmentVersion)) throw new Error('receipt');
        await exactPreview(id, signal, { assignee: recipientId, assignment: receipt.assignmentId,
          version: receipt.assignmentVersion, caseVersion }, 'not-shared');
        setChosen(undefined);
        setRecipients(undefined);
        setStatus('Recipient selected. They still do not have access.');
      } else if ((command.action === 'grant' || command.action === 'revoke') && command.preview) {
        const { caseVersion, assignmentId, assignmentVersion, expectedAssigneeId } = command.preview;
        const { receipt } = await read('/' + id + '/consent', signal, {
          ...confirmed, caseVersion, assignmentId, assignmentVersion, expectedAssigneeId, action: command.action,
        });
        if (receipt?.requestId !== command.requestId || receipt.action !== command.action) throw new Error('receipt');
        await exactPreview(id, signal, { assignee: expectedAssigneeId, assignment: assignmentId,
          version: assignmentVersion, caseVersion }, command.action === 'grant' ? 'shared' : 'revoked');
        setReview(undefined);
        setStatus(command.action === 'grant' ? 'Sharing confirmed for this recipient only.' : 'Sharing revoked.');
      } else throw new Error('action');
      setPending(undefined);
    });
  }
  const blocked = working || !!pending;
  return <section aria-labelledby={heading} aria-busy={working} className="max-w-xl space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
    <header className="space-y-1">
      <p className="text-xs font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">Church Ops · Private pilot</p>
      <h2 id={heading} className="text-xl font-semibold">Private care request</h2>
      <p className="text-sm">This pilot records a request and sharing choices only. It does not collect your story, send a message, or grant access automatically.</p>
    </header>
    {!caseId && (!opening ?
      <button type="button" className={primary} disabled={blocked} onClick={() => setOpening(true)}>Start private request</button> :
      <div className="space-y-2">
        <p>Open a record visible only to you?</p>
        <button type="button" className={primary} disabled={blocked}
          onClick={() => submit({ action: 'open', requestId: crypto.randomUUID() })}>Confirm opening privately</button>
      </div>)}
    {caseId && retention && <div className="rounded-lg border border-slate-300 p-3">
      <h3 className="font-semibold">Request opened</h3>
      <p className="text-sm">Pilot access ends <time dateTime={retention}>{localTime(retention)}</time>.</p>
    </div>}
    {caseId && !preview && <div className="space-y-2">
      <button type="button" className={button} disabled={blocked}
        onClick={() => { setChosen(undefined); setRecipients(undefined); void run(signal => roster(caseId, signal)); }}>Find an opted-in recipient</button>
      {recipients?.length === 0 && <p>No eligible recipients are available. Your request remains private.</p>}
      {!!recipients?.length && <fieldset disabled={blocked} className="space-y-2">
        <legend className="font-medium">Choose one person</legend>
        {recipients.map(person => <label key={person.rosterId} className="flex min-h-11 items-center gap-3 rounded-lg border border-slate-300 p-2">
          <input type="radio" name={heading} checked={chosen?.rosterId === person.rosterId}
            onChange={() => setChosen(person)}/><span>{person.displayName}</span>
        </label>)}
        {chosen && <button type="button" className={primary}
          onClick={() => submit({ action: 'select', caseId, recipient: chosen, requestId: crypto.randomUUID() })}>Select without sharing</button>}
      </fieldset>}
    </div>}
    {caseId && preview && <div className="space-y-2 rounded-lg border border-slate-300 p-3">
      <h3 className="font-semibold">{preview.recipientDisplayName}</h3>
      <p className="text-sm">{preview.state === 'not-shared' ? 'Not shared' : preview.state === 'shared' ? 'Shared with this person only' : 'Sharing revoked'}</p>
      <p className="text-sm">Access cutoff: <time dateTime={preview.expiresAt}>{localTime(preview.expiresAt)}</time>.</p>
      {!review && preview.state !== 'revoked' && <button type="button" className={button} disabled={blocked}
        onClick={() => setReview(preview.state === 'shared' ? 'revoke' : 'grant')}>{preview.state === 'shared' ? 'Review revocation' : 'Review sharing'}</button>}
      {review && <>
        <p>{review === 'grant' ? 'Grant this person access until the cutoff shown above?' : 'Remove this person’s access?'}</p>
        <button type="button" className={primary} disabled={blocked} onClick={() =>
          submit({ action: review, caseId, preview, requestId: crypto.randomUUID() })}>{review === 'grant' ? 'Confirm sharing' : 'Confirm revoke'}</button>
        <button type="button" className={button + ' ml-2'} disabled={blocked} onClick={() => setReview(undefined)}>Cancel</button>
      </>}
    </div>}
    {pending && !working && <button type="button" className={button} onClick={() => submit(pending)}>Retry same request</button>}
    <p role="status" className="min-h-5 text-sm">{working ? 'Verifying…' : status}</p>
  </section>;
}
