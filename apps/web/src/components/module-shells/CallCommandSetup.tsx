'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Circle, Loader2, PhoneCall, Sparkles } from 'lucide-react';
import { getActiveTenantId, moduleShellApi } from '@/lib/auth';
import styles from './CallCommandSetup.module.css';
import { CallCommandRehearsal } from './VoiceRehearsal';

type Row = Record<string, any>;
const api = moduleShellApi.callcommand;
const nonnegativeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const message = (error: unknown) => (error as Row)?.error || (error as Row)?.message || 'We could not complete that step. Your saved settings are still here.';
type NumberSearch = { areaCode: string; numberType: 'local' | 'toll_free' };
const areaCodeError = 'Enter a valid three-digit US area code starting with 2–9, or leave it blank.';
type AvailableNumber = { phoneE164: string; locality?: string | null; region?: string | null };
function exactNumberInventory(value: unknown, search: NumberSearch): AvailableNumber[] {
  const numbers = (value as Row | null)?.numbers;
  const invalid = () => new Error('CallCommand could not verify that the returned numbers match this search. No number was purchased.');
  if (!Array.isArray(numbers) || numbers.length > 8) throw invalid();
  const seen = new Set<string>();
  return numbers.map(number => {
    const phone = number?.phoneE164;
    if (typeof phone !== 'string' || !/^\+1[2-9]\d{9}$/.test(phone) || seen.has(phone)
      || number.isoCountry !== 'US' || number.numberType !== search.numberType || number.capabilities?.voice !== true
      || (search.numberType === 'local' && search.areaCode && phone.slice(2, 5) !== search.areaCode)) throw invalid();
    seen.add(phone);
    return { phoneE164: phone, locality: typeof number.locality === 'string' ? number.locality : null,
      region: typeof number.region === 'string' ? number.region : null };
  });
}
function numberSearchMessage(error: unknown) {
  const detail = error as Row | undefined;
  if (detail?.code === 'CALLCOMMAND_TENANT_TELEPHONY_CONNECTION_REQUIRED'
    || detail?.code === 'CALLCOMMAND_TWILIO_PARENT_UNAVAILABLE'
    || detail?.code === 'CALLCOMMAND_TENANT_TELEPHONY_CREDENTIAL_MISSING'
    || detail?.code === 'CALLCOMMAND_TENANT_TELEPHONY_CREDENTIAL_INVALID') {
    return 'OperatorOS support needs to check the Twilio connection before you can search for numbers. Your receptionist settings are saved.';
  }
  if (detail?.status === 401 || detail?.status === 403) return 'Sign in again with an organization administrator account to search for numbers.';
  if (detail?.status === 503) return 'Number search is temporarily unavailable. Try again later. No number was purchased.';
  return error instanceof Error && error.message.startsWith('CallCommand could not verify') ? error.message
    : 'Number search could not be completed. Try again. If it keeps failing, contact OperatorOS support. No number was purchased.';
}

export default function CallCommandSetup({ product, commercial, canAdmin, refresh, hrefFor }: {
  product: Row; commercial: Row | null; canAdmin: boolean; refresh: () => Promise<void>; hrefFor: (path: string) => string;
}) {
  const profiles = (product.profiles as Row[]).filter(p => p.productMode === 'general' && p.status === 'active');
  const flows = (product.flows as Row[]).filter(f => f.productMode === 'general' && f.status === 'active');
  const [profileId, setProfileId] = useState(profiles.length === 1 ? String(profiles[0].id) : '');
  const profile = profiles.find(p => p.id === profileId);
  const [business, setBusiness] = useState({ businessName: profile?.businessName || '', businessDescription: profile?.businessDescription || '', greeting: profile?.greeting || '' });
  const [flowId, setFlowId] = useState(flows.length === 1 ? String(flows[0].id) : '');
  const [step, setStep] = useState(1);
  const previousReadyStep = useRef<number | null>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const areaCodeInput = useRef<HTMLInputElement>(null);
  const [order, setOrder] = useState<Row | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState('');
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [checkoutUrl, setCheckoutUrl] = useState('');
  const [search, setSearch] = useState<NumberSearch>({ areaCode: '', numberType: 'local' });
  const [numbers, setNumbers] = useState<AvailableNumber[]>([]);
  const [selected, setSelected] = useState<AvailableNumber | null>(null);
  const [emptySearch, setEmptySearch] = useState(false);
  const inventoryTenant = useRef<string | null>(null);
  const [approvedQuote, setApprovedQuote] = useState<string | null>(null);
  const selectionKey = useRef('');
  const [pollCount, setPollCount] = useState(0);
  const prices = commercial?.pricing?.managedNumbers;
  const existingLocal = Array.isArray(commercial?.numbers)
    ? commercial.numbers.filter((n: Row) => n?.acquisitionMode === 'platform_provisioned' && n.lifecycleState !== 'RELEASED' && n.numberType === 'local').length
    : null;
  const amount = search.numberType === 'toll_free'
    ? (nonnegativeInteger(prices?.tollFreeMonthlyCents) ? prices.tollFreeMonthlyCents : null)
    : (existingLocal !== null && nonnegativeInteger(prices?.includedLocalNumbers) && nonnegativeInteger(prices?.additionalLocalMonthlyCents)
      ? (existingLocal < prices.includedLocalNumbers ? 0 : prices.additionalLocalMonthlyCents) : null);
  const quote = selected && amount !== null && inventoryTenant.current === getActiveTenantId() && selectionKey.current
    ? JSON.stringify([inventoryTenant.current, selectionKey.current, selected.phoneE164, amount]) : null;
  const accepted = quote !== null && approvedQuote === quote;
  const channel = (commercial?.numbers as Row[] || []).find(n => n.id === order?.channelId);
  const runtime = commercial?.runtime || {};
  const billingReady = channel && (['included','active'].includes(channel.billingStatus)
    || (channel.billingStatus === 'grace_period' && new Date(channel.billingGraceExpiresAt).getTime() > Date.now()));
  const canActivate = channel?.status !== 'archived' && channel?.lifecycleState === 'ACTIVE' && channel?.healthStatus === 'healthy'
    && channel?.providerReady === true && !!billingReady && commercial?.readiness?.realtimeConfigured === true;
  const live = canActivate && channel?.status === 'active' && runtime.realtimeEnabled === true;
  const callVerified = (product.calls as Row[] || []).some(call => call.channelId === order?.channelId && call.provider === 'twilio'
    && call.realtimeStatus === 'completed' && call.status === 'completed');

  const loadOrder = useCallback(async () => {
    const result = await api.setupStatus() as Row;
    setOrder(result.order);
    if (result.order) {
      setProfileId(result.order.profileId); setFlowId(result.order.flowId); setStep(3);
    }
    setLoaded(true);
  }, []);
  useEffect(() => { void loadOrder().catch(e => { setError(message(e)); setLoaded(true); }); }, [loadOrder]);
  useEffect(() => {
    if (!loaded) return;
    const previous = previousReadyStep.current;
    previousReadyStep.current = step;
    if (previous !== null && previous !== step) stepHeading.current?.focus();
  }, [loaded, step]);

  async function run(label: string, work: () => Promise<void>) {
    if (lock.current || !canAdmin) return;
    lock.current = true; setBusy(label); setError('');
    try { await work(); } catch (e) { setError(message(e)); }
    finally { lock.current = false; setBusy(''); }
  }

  const continueOrder = useCallback(async (id: string) => {
    const result = await api.setupContinue(id) as Row;
    setCheckoutUrl(result.checkoutUrl || '');
    setNotice(result.state === 'awaiting_payment' ? 'Waiting for payment confirmation. Your number selection is saved and setup will continue here automatically.'
      : result.state === 'provisioning' ? 'Connecting your number. You can return to this page without starting again.'
        : result.state === 'attention' ? 'Your number is saved. Its phone connection needs attention before activation.' : 'Your number and receptionist are connected. Turn on answering when you are ready.');
    await loadOrder(); await refresh();
    return result;
  }, [loadOrder, refresh]);

  useEffect(() => {
    if (!canAdmin || !loaded || !order || !['selected','awaiting_payment','provisioning'].includes(order.status) || error || pollCount >= 30) return;
    const timer = setTimeout(() => {
      if (lock.current) return;
      lock.current = true;
      void continueOrder(order.id).catch(e => setError(message(e))).finally(() => { lock.current = false; setPollCount(n => n + 1); });
    }, 4000);
    return () => clearTimeout(timer);
  }, [canAdmin, loaded, order, error, pollCount, continueOrder]);

  async function saveReceptionist() {
    const result = await api.setupReceptionist({ ...business, greeting: business.greeting.trim(), profileId: profileId || undefined, flowId: flowId || undefined }) as Row;
    setProfileId(result.profileId); setFlowId(result.flowId); await refresh(); setStep(2);
  }
  function clearInventory() {
    setSelected(null); setApprovedQuote(null); setNumbers([]); setEmptySearch(false); setNotice('');
    selectionKey.current = ''; inventoryTenant.current = null;
  }
  function editSearch(next: NumberSearch) {
    setSearch(next); clearInventory(); setError('');
  }
  function submitNumberSearch(requested: NumberSearch) {
    if (!canAdmin || lock.current) return;
    if (requested.numberType === 'local' && requested.areaCode && !/^[2-9][0-9]{2}$/.test(requested.areaCode)) {
      clearInventory();
      setError(areaCodeError);
      areaCodeInput.current?.focus();
      return;
    }
    setSearch(requested);
    return run('Finding numbers', () => searchNumbers(requested));
  }
  async function searchNumbers(requested: NumberSearch) {
    clearInventory();
    const tenant = getActiveTenantId();
    try {
      const result = await api.commercialSearchNumbers({
        numberType: requested.numberType, areaCode: requested.numberType === 'local' ? requested.areaCode : undefined, country: 'US', limit: 8,
      });
      if (getActiveTenantId() !== tenant) throw new Error('CallCommand could not verify the organization for this search. Select your organization and search again.');
      const matches = exactNumberInventory(result, requested);
      inventoryTenant.current = tenant;
      setNumbers(matches); setEmptySearch(matches.length === 0);
      setNotice(matches.length ? 'Choose a matching number below. Searching does not purchase a number.'
        : requested.numberType === 'toll_free' ? 'No US toll-free numbers matched this search.'
          : requested.areaCode ? 'No local numbers matched area code '+requested.areaCode+'. Try another area code or broaden the search.'
            : 'No US local numbers matched this search. Try again later.');
    } catch (error) {
      throw new Error(numberSearchMessage(error));
    }
  }
  async function buyNumber() {
    if (!selected || amount === null || !accepted || inventoryTenant.current !== getActiveTenantId()
      || !selectionKey.current || !numbers.some(number => number.phoneE164 === selected.phoneE164)) return;
    const result = await api.setupSelectNumber({ phone: selected.phoneE164, profileId, flowId,
      monthlyAmountCents: amount, confirmMonthlyCharge: true, idempotencyKey: selectionKey.current }) as Row;
    await loadOrder();
    setStep(3);
    const progress = await continueOrder(result.orderId);
    if (progress.checkoutUrl) window.location.assign(progress.checkoutUrl);
  }
  async function activate() {
    if (!channel || !canActivate) return;
    await api.commercialUpdateRuntime({ ...runtime, realtimeEnabled: true, activationChannelId: channel.id });
    await refresh(); setNotice('Your AI receptionist is on. Call your number to hear it answer and confirm the result below.');
  }

  return <div className={styles.setup} data-testid="callcommand-guided-setup">
    <header className={styles.hero}>
      <span className={styles.eyebrow}>Your business, your receptionist</span>
      <h2>A receptionist, ready in three steps.</h2>
      <p>Tell us about your business, choose your number, and review answering readiness before activation. Your saved setup stays here as you work through each step.</p>
      <ol className={styles.steps}>{['Your business', 'Your number', 'Start answering'].map((label, index) => <li key={label} className={step === index + 1 ? styles.current : undefined} aria-current={step === index + 1 ? 'step' : undefined}>{index + 1}. {label}</li>)}</ol>
    </header>
    {!canAdmin && <p className={styles.notice}>An organization owner or administrator can set up phone service. You can review the saved setup.</p>}
    {error && <div id={error === areaCodeError ? "callcommand-area-code-error" : undefined} role="alert" className={styles.error}>{error}</div>}
    {notice && <div role="status" className={styles.notice}>{notice}</div>}
    {!loaded ? <p role="status">Loading your saved setup…</p> : step === 1 ? <form className={styles.panel} onSubmit={e => { e.preventDefault(); void run('Saving your receptionist', saveReceptionist); }}>
      <h3 ref={stepHeading} tabIndex={-1} className={styles.stepHeading}>1. Tell your receptionist about your business</h3>
      <p className={styles.muted}>We choose the voice and prepare the instructions. New businesses get a follow-up workflow automatically; existing workflows stay available.</p>
      <div className={styles.fields}>
        {profiles.length > 1 && <label className={styles.field}>Receptionist to configure<select required value={profileId} onChange={e => { const p = profiles.find(item => item.id === e.target.value); setProfileId(e.target.value); setBusiness({ businessName: p?.businessName || '', businessDescription: p?.businessDescription || '', greeting: p?.greeting || '' }); }}><option value="">Choose a receptionist</option>{profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        {flows.length > 1 && <label className={styles.field}>What happens after a call?<select required value={flowId} onChange={e => setFlowId(e.target.value)}><option value="">Choose an existing workflow</option>{flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
        <label className={styles.field}>Business name<input required maxLength={160} autoComplete="organization" value={business.businessName} onChange={e => setBusiness({ ...business, businessName: e.target.value })}/></label>
        <label className={styles.field}>What should callers know?<textarea required maxLength={2000} value={business.businessDescription} placeholder="What you do, your opening hours, services, and what callers usually need help with." onChange={e => setBusiness({ ...business, businessDescription: e.target.value })}/></label>
        <label className={styles.field}>Greeting <span className={styles.muted}>Optional — we will write one using your business name.</span><input maxLength={1000} value={business.greeting} onChange={e => setBusiness({ ...business, greeting: e.target.value })}/></label>
      </div>
      <CallCommandRehearsal businessName={business.businessName} draftGreeting={business.greeting} />
      <div className={styles.actions}><button className={styles.button} disabled={!canAdmin || !!busy || !business.businessName.trim() || !business.businessDescription.trim()}><Sparkles size={18}/>{busy || 'Save and choose a number'}</button></div>
    </form> : step === 2 ? <section className={styles.panel}>
      <h3 ref={stepHeading} tabIndex={-1} className={styles.stepHeading}>2. Choose your business number</h3>
      <div className={styles.price}><strong>{amount === null ? 'Pricing unavailable' : amount === 0 ? 'Your first local number is included' : `${money(amount)} / month`}</strong><p className={styles.muted}>Additional local numbers: {prices ? money(prices.additionalLocalMonthlyCents) : 'unavailable'}/month each. Toll-free numbers: {prices ? money(prices.tollFreeMonthlyCents) : 'unavailable'}/month each. Your CallCommand subscription and call usage are separate.</p></div>
      <form className={`${styles.search} ${styles.actions}`} noValidate onSubmit={e => { e.preventDefault(); void submitNumberSearch(search); }}>
        <label className={styles.field}>Number type<select value={search.numberType} disabled={!!busy} onChange={e => editSearch({ ...search, numberType: e.target.value === 'toll_free' ? 'toll_free' : 'local' })}><option value="local">US local number</option><option value="toll_free">US toll-free number</option></select></label>
        <label className={styles.field}>Preferred area code<input ref={areaCodeInput} inputMode="numeric" maxLength={3} aria-invalid={error === areaCodeError || undefined} aria-describedby={error === areaCodeError ? "callcommand-area-code-error" : undefined} value={search.areaCode} disabled={!!busy || search.numberType === 'toll_free'} placeholder="e.g. 910" onChange={e => editSearch({ ...search, areaCode: e.target.value.replace(/\D/g, '').slice(0,3) })}/></label>
        <button className={styles.secondary} disabled={!canAdmin || !!busy}>{busy || 'Find numbers'}</button>
      </form>
      {emptySearch && search.numberType === 'local' && search.areaCode && (
        <div className={styles.actions}><button type="button" className={styles.secondary} disabled={!canAdmin || !!busy}
          onClick={() => { stepHeading.current?.focus(); void submitNumberSearch({ numberType: 'local', areaCode: '' }); }}>Search all US local numbers</button></div>
      )}
      <ul className={styles.numbers}>{numbers.map(n => <li key={n.phoneE164} className={`${styles.number} ${selected?.phoneE164 === n.phoneE164 ? styles.selected : ''}`}><div><strong>{n.phoneE164}</strong><span className={styles.muted}>{[n.locality,n.region].filter(Boolean).join(', ') || 'US business number'}</span></div><button className={styles.secondary} disabled={!!busy} aria-pressed={selected?.phoneE164 === n.phoneE164} onClick={() => { setSelected(n); setApprovedQuote(null); selectionKey.current = `setup:${crypto.randomUUID()}`; }}>{selected?.phoneE164 === n.phoneE164 ? 'Selected' : 'Choose this number'}</button></li>)}</ul>
      {selected && amount === null && <p className={styles.notice}>Current number pricing is unavailable. Refresh the setup before approving a number. Nothing was purchased.</p>}
      {selected && amount !== null && <><label className={styles.check}><input type="checkbox" checked={accepted} disabled={!canAdmin || !!busy || quote === null} onChange={e => setApprovedQuote(e.target.checked ? quote : null)}/><span>I approve {amount === 0 ? 'the included number' : `${money(amount)} per month for this number`} through OperatorOS billing. Any existing CallCommand subscription and call-usage charges remain separate. Availability is confirmed when the number is connected.</span></label><div className={styles.actions}><button className={styles.button} disabled={!canAdmin || !!busy || !accepted} onClick={() => void run('Connecting your number', buyNumber)}>{busy || (amount === 0 ? 'Connect my included number' : 'Continue to secure billing')}</button></div></>}
      <div className={styles.actions}><button className={styles.secondary} onClick={() => { clearInventory(); setStep(1); }} disabled={!!busy}>Back to your business</button></div>
    </section> : <section className={styles.panel}>
      <h3 ref={stepHeading} tabIndex={-1} className={styles.stepHeading}>3. {live ? 'Your receptionist is answering' : 'Start answering calls'}</h3>
      {order && <p className={styles.price}><strong>{order.phone}</strong><br/><span className={styles.muted}>{Number(order.monthlyAmountCents) === 0 ? 'Included local number' : `${money(Number(order.monthlyAmountCents))} / month through OperatorOS`}</span></p>}
      <ul className={styles.checks}>{[
        [!!profileId, 'Business receptionist saved'], [!!channel, 'Phone number connected'], [!!billingReady, 'Number subscription confirmed'],
        [live, 'AI answering enabled'], [callVerified, 'First AI call completed'],
      ].map(([done,label]) => <li key={String(label)}>{done ? <CheckCircle2 size={19}/> : <Circle size={19}/>}<span>{label}</span></li>)}</ul>
      {!commercial?.readiness?.realtimeConfigured && <p className={styles.notice}>The OperatorOS voice service needs support attention. Your business settings are saved. Contact OperatorOS support to finish the connection.</p>}
      <div className={styles.actions}>
        {checkoutUrl && !billingReady && <a className={styles.button} href={checkoutUrl}>Complete secure payment</a>}
        {canActivate && !live && <button className={styles.button} disabled={!canAdmin || !!busy} onClick={() => void run('Turning on your receptionist', activate)}><Sparkles size={18}/>{busy || 'Turn on my receptionist'}</button>}
        {channel && !canActivate && <button className={styles.secondary} disabled={!canAdmin || !!busy} onClick={() => void run('Checking the phone connection', async () => { await api.commercialRepairNumber(channel.id); await refresh(); })}>Check and repair connection</button>}
        {live && channel?.dialNumber && <a className={styles.button} href={`tel:${channel.dialNumber}`}><PhoneCall size={18}/>Call your receptionist</a>}
        <button className={styles.secondary} disabled={!!busy || !canAdmin} onClick={() => void run('Checking setup', async () => { setPollCount(0); if (order && !order.channelId) await continueOrder(order.id); else await refresh(); })}>{busy ? <Loader2 size={18}/> : null}Check progress</button>
        <a className={styles.secondary} href={hrefFor('/calls')}>View calls and follow-ups</a>
        {order && !order.channelId && <button className={styles.secondary} disabled={!canAdmin || !!busy} onClick={() => void run('Changing selection', async () => { await api.setupCancel(order.id); setOrder(null); setCheckoutUrl(''); setSelected(null); setNumbers([]); setApprovedQuote(null); setNotice('Choose another number. Existing paid number capacity stays on your account.'); setStep(2); })}>Choose another number</button>}
        {live && <button className={styles.secondary} onClick={() => { setOrder(null); setSelected(null); setApprovedQuote(null); setNumbers([]); setStep(2); }}>Add another number</button>}
      </div>
      {live && !callVerified && <p className={styles.muted}>Make a short test call, leave a request, then check progress. A completed AI call is the final confirmation that your receptionist works.</p>}
    </section>}
  </div>;
}
