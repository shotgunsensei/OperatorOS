'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Circle, Loader2, PhoneCall, Sparkles } from 'lucide-react';
import { getActiveTenantId, moduleShellApi } from '@/lib/auth';
import styles from './CallCommandSetup.module.css';
import { CallCommandRehearsal } from './VoiceRehearsal';
import {exactSetupOrder,exactContinuedOrder,setupActivationFacts,exactActivationReceipt,readSavedSetup,voiceReadiness,numberSearchMessage,type SetupSelection} from './callcommand-exact-setup';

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


export default function CallCommandSetup({ product, commercial, canAdmin, refresh, hrefFor }: {
  product: Row; commercial: Row | null; canAdmin: boolean; refresh: () => Promise<void>; hrefFor: (path: string) => string;
}) {
  const initialTenant=useRef(getActiveTenantId());
  const tenantForSetup=useCallback(()=>{const tenant=getActiveTenantId();if(!tenant||tenant!==initialTenant.current)throw new Error('Organization changed. Reopen CallCommand setup.');return tenant;},[]);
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
  const [loadingOrder,setLoadingOrder]=useState(false);
  const readLock=useRef(false);
  const [readinessRefreshFailed,setReadinessRefreshFailed]=useState(false);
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
  const [pendingSelection,setPendingSelection]=useState<SetupSelection|null>(null);
  const [pollCount, setPollCount] = useState(0);
  const prices = commercial?.pricing?.managedNumbers;
  const existingLocal = Array.isArray(commercial?.numbers)
    ? commercial.numbers.filter((n: Row) => n?.acquisitionMode === 'platform_provisioned' && n.lifecycleState !== 'RELEASED' && n.numberType === 'local').length
    : null;
  const amount = search.numberType === 'toll_free'
    ? (nonnegativeInteger(prices?.tollFreeMonthlyCents) ? prices.tollFreeMonthlyCents : null)
    : (existingLocal !== null && nonnegativeInteger(prices?.includedLocalNumbers) && nonnegativeInteger(prices?.additionalLocalMonthlyCents)
      ? (existingLocal < prices.includedLocalNumbers ? 0 : prices.additionalLocalMonthlyCents) : null);
  const readiness=readinessRefreshFailed?'unverified':voiceReadiness(commercial);
  const voiceReady=readiness==='ready';
  const quote = voiceReady && selected && amount !== null && inventoryTenant.current === getActiveTenantId() && selectionKey.current
    ? JSON.stringify([inventoryTenant.current, selectionKey.current, selected.phoneE164, profileId, flowId, amount]) : null;
  const accepted = quote !== null && approvedQuote === quote;
  useEffect(()=>{if(!voiceReady)setApprovedQuote(null);},[voiceReady]);
  const channel = (commercial?.numbers as Row[] || []).find(n => n.id === order?.channelId);
  const runtime = commercial?.runtime || {};
  const facts=setupActivationFacts(order,channel,commercial?.readiness?.realtimeConfigured===true);
  const billingReady=facts.billingReady;
  const canActivate=facts.canActivate&&profiles.some(item=>item.id===order?.profileId)&&flows.some(item=>item.id===order?.flowId);
  const live=canActivate&&channel?.status==='active'&&runtime.realtimeEnabled===true;
  const callVerified=live&&(product.calls as Row[] || []).some(call=>call.channelId===order?.channelId&&call.provider==='twilio'
    &&call.realtimeStatus==='completed'&&call.status==='completed');

  const acceptOrder=useCallback((next:Row|null)=>{
    setOrder(next);
    if(next){setProfileId(next.profileId);setFlowId(next.flowId);setStep(3);}
    setLoaded(true);
  },[]);
  const loadOrder=useCallback(async (expected?:Row)=>{
    const tenant=tenantForSetup();
    const result=await api.setupStatus(tenant) as Row;
    if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reopen setup.');
    acceptOrder(readSavedSetup(result,tenant,expected));
  },[acceptOrder,tenantForSetup]);
  const retryLoad=useCallback(async()=>{
    if(readLock.current)return;
    readLock.current=true;setLoadingOrder(true);setError('');
    try {await loadOrder();}
    catch {setLoaded(false);setError('We could not verify your saved setup. No new setup can be started until this is loaded. Retry loading setup.');}
    finally{readLock.current=false;setLoadingOrder(false);}
  },[loadOrder]);
  useEffect(()=>{void retryLoad();},[retryLoad]);
  useEffect(() => {
    if (!loaded) return;
    const previous = previousReadyStep.current;
    previousReadyStep.current = step;
    if (previous !== null && previous !== step) stepHeading.current?.focus();
  }, [loaded, step]);

  async function run(label: string, work: () => Promise<void>) {
    if (lock.current || !canAdmin) return;
    lock.current = true; setBusy(label); setError('');
    try { tenantForSetup();await work(); } catch (e) { setError(message(e)); }
    finally { lock.current = false; setBusy(''); }
  }

  const continueOrder=useCallback(async (basis:Row)=>{
    const tenant=tenantForSetup();
    if(!exactSetupOrder(basis,tenant))throw new Error('Review the exact saved setup before continuing.');
    const result=await api.setupContinue(basis.id,tenant) as Row;
    if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reopen setup.');
    const next=(await api.setupStatus(tenant) as Row)?.order;
    if(getActiveTenantId()!==tenant||!exactContinuedOrder(basis,result,next,tenant))
      throw new Error('The exact setup progress could not be verified. Check progress for the original number before continuing.');
    acceptOrder(next);
    setCheckoutUrl(result.checkoutUrl||'');
    await refresh();
    if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reopen setup.');
    setNotice(result.state==='awaiting_payment'?'Waiting for payment confirmation. Your number selection is saved.'
      :result.state==='provisioning'?'Connecting your number. You can return to this page without starting again.'
      :result.state==='attention'?'Your number is saved. Its phone connection needs attention before activation.'
      :'Number selection confirmed. Review the connection and answering readiness below.');
    return result;
  },[acceptOrder,refresh,tenantForSetup]);

  useEffect(() => {
    if (!canAdmin || !loaded || !order || !['selected','awaiting_payment','provisioning'].includes(order.status) || error || pollCount >= 30) return;
    const timer = setTimeout(() => {
      if (lock.current) return;
      lock.current = true;
      void continueOrder(order).catch(e => setError(message(e))).finally(() => { lock.current = false; setPollCount(n => n + 1); });
    }, 4000);
    return () => clearTimeout(timer);
  }, [canAdmin, loaded, order, error, pollCount, continueOrder]);

  async function saveReceptionist() {
    const tenant=tenantForSetup();
    const result = await api.setupReceptionist({ ...business, greeting: business.greeting.trim(), profileId: profileId || undefined, flowId: flowId || undefined },tenant) as Row;
    if(getActiveTenantId()!==tenant||typeof result?.profileId!=='string'||!result.profileId||typeof result?.flowId!=='string'||!result.flowId||(profileId&&result.profileId!==profileId)||(flowId&&result.flowId!==flowId))throw new Error('The exact receptionist setup could not be confirmed. Reopen the saved business setup.');
    await refresh();
    if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reopen setup.');
    setProfileId(result.profileId); setFlowId(result.flowId); setStep(2);
  }
  function clearInventory() {
    setSelected(null); setApprovedQuote(null); setNumbers([]); setEmptySearch(false); setNotice('');
    selectionKey.current = ''; inventoryTenant.current = null;
  }
  function editSearch(next: NumberSearch) {
    if(pendingSelection)return;
    setSearch(next); clearInventory(); setError('');
  }
  function submitNumberSearch(requested: NumberSearch) {
    if (!canAdmin || lock.current || pendingSelection) return;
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
    const tenant = tenantForSetup();
    try {
      const result = await api.commercialSearchNumbers({
        numberType: requested.numberType, areaCode: requested.numberType === 'local' ? requested.areaCode : undefined, country: 'US', limit: 8,
      },tenant);
      if (getActiveTenantId() !== tenant) throw new Error('CallCommand could not verify the organization for this search. Select your organization and search again.');
      const matches = exactNumberInventory(result, requested);
      inventoryTenant.current = tenant;
      setNumbers(matches); setEmptySearch(matches.length === 0);
      setNotice(matches.length ? 'Choose a matching number below. Searching does not purchase a number. No account is created; availability is confirmed when you connect.'
        : requested.numberType === 'toll_free' ? 'No US toll-free numbers matched this search.'
          : requested.areaCode ? 'No local numbers matched area code '+requested.areaCode+'. Try another area code or broaden the search.'
            : 'No US local numbers matched this search. Try again later.');
    } catch (error) {
      throw new Error(numberSearchMessage(error));
    }
  }
  async function buyNumber() {
    const tenant=tenantForSetup();
    if(!voiceReady)return;
    let choice=pendingSelection;
    if(!choice){
      if(!selected||amount===null||!accepted||inventoryTenant.current!==tenant||!selectionKey.current||
        !numbers.some(number=>number.phoneE164===selected.phoneE164)||!profileId||!flowId)return;
      choice={tenant,phone:selected.phoneE164,profileId,flowId,monthlyAmountCents:amount,idempotencyKey:selectionKey.current};
      setPendingSelection(choice);
    }
    if(choice.tenant!==tenant)throw new Error('Organization changed. Reopen the original setup.');
    const {tenant:_,...input}=choice;
    try{
      const result=await api.setupSelectNumber({...input,confirmMonthlyCharge:true},tenant) as Row;
      if(typeof result?.orderId!=='string'||getActiveTenantId()!==tenant)
        throw new Error('The original selected number could not be verified. Retry the exact selection.');
      const next=(await api.setupStatus(tenant) as Row)?.order;
      if(getActiveTenantId()!==tenant||!exactSetupOrder(next,tenant,result.orderId,choice))
        throw new Error('The returned setup did not match your exact number, receptionist, workflow or price. Retry the exact selection.');
      acceptOrder(next);
      setPendingSelection(null);
      const progress=await continueOrder(next);
      if(progress.checkoutUrl&&getActiveTenantId()===tenant)window.location.assign(progress.checkoutUrl);
    }catch(error){
      if((error as Row)?.code==='CALLCOMMAND_SETUP_PRICE_CHANGED'){
        setPendingSelection(null);clearInventory();
      }
      throw error;
    }
  }
  async function refreshReadiness(){
    setApprovedQuote(null);
    try {await refresh();setReadinessRefreshFailed(false);}
    catch {setReadinessRefreshFailed(true);throw new Error('Voice service readiness could not be refreshed. No number was purchased.');}
  }
  async function activate() {
    const tenant=tenantForSetup();
    if(!channel||!canActivate||!exactSetupOrder(order,tenant))return;
    const saved=await api.commercialUpdateRuntime({...runtime,realtimeEnabled:true,activationChannelId:channel.id},tenant);
    if(getActiveTenantId()!==tenant||!exactActivationReceipt(saved as Row,channel.id))
      throw new Error('Answering activation was not confirmed for this number. Check progress before retrying.');
    await refresh();
    setNotice('The answering request was saved for this number. Review refreshed connection readiness and make a test call when available.');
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
    {!loaded ? <div><p role="status">{loadingOrder||!error?'Loading your saved setup…':'Saved setup unavailable'}</p>{error&&<button className={styles.secondary} disabled={loadingOrder||!!busy} onClick={()=>void retryLoad()}>Retry loading setup</button>}</div> : step === 1 ? <form className={styles.panel} onSubmit={e => { e.preventDefault(); void run('Saving your receptionist', saveReceptionist); }}>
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
      {!voiceReady&&<div className={styles.notice}><p>{readiness==='unconfigured'?'The voice service is not configured. OperatorOS support must finish voice setup before you can connect a number.':'Voice service readiness has not been verified. Check readiness before connecting a number.'} You can still search numbers; your saved receptionist stays here.</p>
        <button type="button" className={styles.secondary} disabled={!canAdmin||!!busy} onClick={()=>void run('Checking readiness',refreshReadiness)}>Refresh voice readiness and pricing</button></div>}
      <form className={`${styles.search} ${styles.actions}`} noValidate onSubmit={e => { e.preventDefault(); void submitNumberSearch(search); }}>
        <label className={styles.field}>Number type<select value={search.numberType} disabled={!!busy || !!pendingSelection} onChange={e => editSearch({ ...search, numberType: e.target.value === 'toll_free' ? 'toll_free' : 'local' })}><option value="local">US local number</option><option value="toll_free">US toll-free number</option></select></label>
        <label className={styles.field}>Preferred area code<input ref={areaCodeInput} inputMode="numeric" maxLength={3} aria-invalid={error === areaCodeError || undefined} aria-describedby={error === areaCodeError ? "callcommand-area-code-error" : undefined} value={search.areaCode} disabled={!!busy || !!pendingSelection || search.numberType === 'toll_free'} placeholder="e.g. 910" onChange={e => editSearch({ ...search, areaCode: e.target.value.replace(/\D/g, '').slice(0,3) })}/></label>
        <button className={styles.secondary} disabled={!canAdmin || !!busy || !!pendingSelection}>{busy || 'Find numbers'}</button>
      </form>
      {emptySearch && search.numberType === 'local' && search.areaCode && (
        <div className={styles.actions}><button type="button" className={styles.secondary} disabled={!canAdmin || !!busy || !!pendingSelection}
          onClick={() => { stepHeading.current?.focus(); void submitNumberSearch({ numberType: 'local', areaCode: '' }); }}>Search all US local numbers</button></div>
      )}
      <ul className={styles.numbers}>{numbers.map(n => <li key={n.phoneE164} className={`${styles.number} ${selected?.phoneE164 === n.phoneE164 ? styles.selected : ''}`}><div><strong>{n.phoneE164}</strong><span className={styles.muted}>{[n.locality,n.region].filter(Boolean).join(', ') || 'US business number'}</span></div><button className={styles.secondary} disabled={!!busy || !!pendingSelection} aria-pressed={selected?.phoneE164 === n.phoneE164} onClick={() => { setSelected(n); setApprovedQuote(null); selectionKey.current = `setup:${crypto.randomUUID()}`; }}>{selected?.phoneE164 === n.phoneE164 ? 'Selected' : 'Choose this number'}</button></li>)}</ul>
      {pendingSelection&&<div className={styles.notice}><p>The original selection of {pendingSelection.phone} is unconfirmed. Retry only that exact reviewed choice; do not choose another number yet.</p>
        <button type="button" className={styles.secondary} disabled={!canAdmin||!!busy||!voiceReady} onClick={()=>void run('Checking original selection',buyNumber)}>Retry exact selection</button></div>}
      {selected && amount === null && <p className={styles.notice}>Current number pricing is unavailable. Refresh the setup before approving a number. Nothing was purchased.</p>}
      {selected && amount !== null && <><label className={styles.check}><input type="checkbox" checked={accepted} disabled={!canAdmin || !!busy || !!pendingSelection || !voiceReady || quote === null} onChange={e => setApprovedQuote(e.target.checked ? quote : null)}/><span>I approve {amount === 0 ? 'the included number' : `${money(amount)} per month for this number`} through OperatorOS billing. Any existing CallCommand subscription and call-usage charges remain separate. Availability is confirmed when the number is connected.</span></label><div className={styles.actions}><button className={styles.button} disabled={!canAdmin || !!busy || !!pendingSelection || !voiceReady || !accepted} onClick={() => void run('Connecting your number', buyNumber)}>{busy || (amount === 0 ? 'Connect my included number' : 'Continue to secure billing')}</button></div></>}
      <div className={styles.actions}><button className={styles.secondary} onClick={() => { clearInventory(); setStep(1); }} disabled={!!busy || !!pendingSelection}>Back to your business</button></div>
    </section> : <section className={styles.panel}>
      <h3 ref={stepHeading} tabIndex={-1} className={styles.stepHeading}>3. {live ? 'Your receptionist is answering' : 'Start answering calls'}</h3>
      {order && <p className={styles.price}><strong>{order.phone}</strong><br/><span className={styles.muted}>{Number(order.monthlyAmountCents) === 0 ? 'Included local number' : `${money(Number(order.monthlyAmountCents))} / month through OperatorOS`}</span></p>}
      <ul className={styles.checks}>{[
        [facts.profileReady, 'Exact business receptionist'], [facts.workflowReady, 'Exact answering workflow'],
        [facts.exactChannel, 'Matching phone number'], [facts.providerReady, 'Provider verification'], [facts.routingReady, 'Number routing and health'],
        [!!billingReady, 'Number subscription confirmed'], [live, 'AI answering enabled'], [callVerified, 'Prior completed AI call'],
      ].map(([done,label]) => <li key={String(label)}>{done ? <CheckCircle2 size={19}/> : <Circle size={19}/>}<span>{label} — {done?'Verified':'Not verified'}</span></li>)}</ul>
      {!commercial?.readiness?.realtimeConfigured && <p className={styles.notice}>The OperatorOS voice service needs support attention. Your business settings are saved. Contact OperatorOS support to finish the connection.</p>}
      <div className={styles.actions}>
        {checkoutUrl && !billingReady && <a className={styles.button} href={checkoutUrl}>Complete secure payment</a>}
        {canActivate && !live && <button className={styles.button} disabled={!canAdmin || !!busy} onClick={() => void run('Turning on your receptionist', activate)}><Sparkles size={18}/>{busy || 'Turn on my receptionist'}</button>}
        {facts.canRepair && !canActivate && <button className={styles.secondary} disabled={!canAdmin || !!busy} onClick={() => void run('Checking the phone connection', async () => { const tenant=tenantForSetup();if(!channel||!exactSetupOrder(order,tenant)||!facts.canRepair)return;await api.commercialRepairNumber(channel.id,tenant);if(getActiveTenantId()!==tenant)throw new Error('Organization changed. Reopen setup.');await refresh(); })}>Check and repair connection</button>}
        {live && channel?.dialNumber && <a className={styles.button} href={`tel:${channel.dialNumber}`}><PhoneCall size={18}/>Call your receptionist</a>}
        <button className={styles.secondary} disabled={!!busy || !canAdmin} onClick={() => void run('Checking setup', async () => { setPollCount(0); if(order&&!order.channelId)await continueOrder(order);else {if(order)await loadOrder(order);await refresh();} })}>{busy ? <Loader2 size={18}/> : null}Check progress</button>
        <a className={styles.secondary} href={hrefFor('/calls')}>View calls and follow-ups</a>
        {order && !order.channelId && <button className={styles.secondary} disabled={!canAdmin || !!busy} onClick={() => void run('Changing selection', async () => { const tenant=tenantForSetup();if(!exactSetupOrder(order,tenant)||order.channelId)return;const result=await api.setupCancel(order.id,tenant) as Row;if(result?.canceled!==true||getActiveTenantId()!==tenant)throw new Error('The exact number cancellation could not be confirmed. Check setup before trying again.');setOrder(null); setCheckoutUrl(''); setSelected(null); setNumbers([]); setApprovedQuote(null); setNotice('Choose another number. Existing paid number capacity stays on your account.'); setStep(2); })}>Choose another number</button>}
        {live && <button className={styles.secondary} onClick={() => { setOrder(null); setSelected(null); setApprovedQuote(null); setNumbers([]); setStep(2); }}>Add another number</button>}
      </div>
      {live && <p className={styles.muted}>Make a short test call, leave a request, then check progress. A prior completed call does not prove the current connection works.</p>}
    </section>}
  </div>;
}
