'use client';
import { useEffect, useState } from 'react';
import { getV2PlanQuote, V2_PLAN_KEYS, type V2Interval, type V2PlanKey } from '@operatoros/sdk';
import { billingApi } from '@/lib/auth';

const STORAGE = 'operatoros-local-sandbox-selection-v1';
const options = V2_PLAN_KEYS.flatMap(plan => (['month', 'year'] as const).flatMap(interval => {
  const quote = getV2PlanQuote(plan, interval);
  return quote ? [{ plan, interval, label: quote.label + ' · $' + quote.amountCents / 100 + '/' + interval }] : [];
}));
const defaultChoice = options[0];

export default function V2SandboxCheckoutPanel({ tenantId }: { tenantId: string }) {
  const [enabled, setEnabled] = useState(false);
  const [selected, setSelected] = useState(defaultChoice);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)) return;
    let active = true;
    billingApi.v2SandboxAvailable(tenantId).then(result => {
      if (!active || result?.mode !== 'stripe_sandbox' || result.livePayment !== false) return;
      setEnabled(true);
      const url = new URL(window.location.href);
      const session = url.searchParams.get('session_id');
      if (url.searchParams.get('v2-test') === 'canceled') setNotice('Test checkout canceled.');
      if (url.searchParams.get('v2-test') !== 'returned' || !session || !/^cs_test_[A-Za-z0-9]+$/.test(session)) return;
      const pending = JSON.parse(sessionStorage.getItem(STORAGE) ?? 'null') as
        { tenantId: string; plan: V2PlanKey; interval: V2Interval; sessionId: string } | null;
      const matched = pending?.tenantId === tenantId && pending.sessionId === session
        ? options.find(x => x.plan === pending.plan && x.interval === pending.interval) : null;
      url.searchParams.delete('session_id');
      url.searchParams.delete('v2-test');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
      if (!matched) {
        setNotice('This return does not match a test checkout started in this tab.');
        return;
      }
      setSelected(matched);
      setSessionId(session);
      setNotice('Test checkout returned. Verify settlement to confirm payment and any disposable entitlement.');
    }).catch(() => {});
    return () => { active = false; };
  }, [tenantId]);

  async function begin() {
    setBusy(true);
    setNotice('');
    try {
      const result = await billingApi.v2SandboxCheckout(tenantId, selected.plan, selected.interval, crypto.randomUUID());
      const target = new URL(result.checkoutUrl);
      if (result.mode !== 'stripe_sandbox' || result.livePayment !== false ||
          !/^cs_test_[A-Za-z0-9]+$/.test(result.sessionId) || target.origin !== 'https://checkout.stripe.com' ||
          target.username || target.password) throw new Error('Unexpected checkout response');
      sessionStorage.setItem(STORAGE, JSON.stringify({
        tenantId, plan: selected.plan, interval: selected.interval, sessionId: result.sessionId,
      }));
      window.location.assign(target.href);
    } catch {
      setNotice('Could not start sandbox checkout. Confirm the local fixture and test catalog.');
      setBusy(false);
    }
  }
  async function verify() {
    if (!sessionId) return;
    setBusy(true);
    try {
      const result = await billingApi.v2SandboxVerify(tenantId, selected.plan, selected.interval, sessionId);
      if (result.mode !== 'stripe_sandbox' || result.livePayment !== false || result.settlementVerified !== true)
        throw new Error('Settlement not verified');
      sessionStorage.removeItem(STORAGE);
      setSessionId(null);
      setNotice(result.fixtureState === 'created' || result.fixtureState === 'unchanged'
        ? 'Test subscription is present in the disposable database. No live payment.'
        : 'Sandbox payment verified. No entitlement changed.');
    } catch {
      setNotice('Settlement could not be verified. No live payment was taken.');
    } finally {
      setBusy(false);
    }
  }
  if (!enabled) return null;
  return <section aria-label="Local Stripe sandbox" data-testid="v2-local-stripe-sandbox" style={{ marginBlock: 24 }}>
    <h2>Local Stripe sandbox</h2><p>Fixture tenant only. Use Stripe test payment details. No real charges.</p>
    <label htmlFor="v2-sandbox-plan">Test plan</label>{' '}
    <select id="v2-sandbox-plan" value={selected.plan + ':' + selected.interval} disabled={busy || !!sessionId}
      onChange={e => setSelected(options.find(o => o.plan + ':' + o.interval === e.target.value) ?? defaultChoice)}>
      {options.map(o => <option key={o.plan + ':' + o.interval} value={o.plan + ':' + o.interval}>{o.label}</option>)}
    </select>{' '}
    <button type="button" disabled={busy} onClick={sessionId ? verify : begin}>
      {busy ? 'Working…' : sessionId ? 'Verify test settlement' : 'Start test checkout'}
    </button>
    <p role="status">{notice}</p>
  </section>;
}
