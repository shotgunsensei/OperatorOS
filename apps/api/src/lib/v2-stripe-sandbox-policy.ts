export function v2StripeSandboxConfig(env: Record<string, string | undefined>) {
  if (env.NODE_ENV !== 'test' || env.APP_ENV !== 'test' || env.STRIPE_MODE !== 'test' ||
      env.OPERATOROS_V2_STRIPE_SANDBOX_CHECKOUT !== '1' || env.STRIPE_SECRET_KEY) return null;
  const key = env.OPERATOROS_V2_STRIPE_SANDBOX_KEY;
  const account = env.OPERATOROS_V2_STRIPE_SANDBOX_ACCOUNT;
  const tenant = env.OPERATOROS_V2_FIXTURE_TENANT_ID;
  if (!/^(?:rk|sk)_test_[A-Za-z0-9]+$/.test(key ?? '') ||
      !/^acct_[A-Za-z0-9]+$/.test(account ?? '') ||
      !/^[A-Za-z0-9-]{6,64}$/.test(tenant ?? '')) return null;

  try {
    const origin = new URL(env.OPERATOROS_V2_STRIPE_SANDBOX_RETURN_ORIGIN ?? '');
    if (origin.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname) ||
        !origin.port || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) return null;
    return { key: key!, account: account!, tenant: tenant!, origin: origin.origin };
  } catch {
    return null;
  }
}

export function matchesSandboxPrice(price: {
  id?: string; active?: boolean; livemode?: boolean; currency?: string; unit_amount?: number | null;
  billing_scheme?: string; type?: string;
  recurring?: { interval?: string; interval_count?: number; usage_type?: string } | null;
}, id: string, quote: { amountCents: number; interval: 'month' | 'year' }) {
  return price.id === id && price.active === true && price.livemode === false &&
    price.currency === 'usd' && price.unit_amount === quote.amountCents &&
    price.billing_scheme === 'per_unit' && price.type === 'recurring' &&
    price.recurring?.interval === quote.interval && price.recurring.interval_count === 1 &&
    price.recurring.usage_type === 'licensed';
}

type SandboxPrice = Parameters<typeof matchesSandboxPrice>[0];
type SandboxSession = {
  id: string; livemode: boolean; status?: string; mode?: string; payment_status?: string;
  currency?: string | null; amount_total?: number | null; metadata?: Record<string, string> | null;
  subscription?: string | null | {
    id: string; livemode: boolean; status: string; metadata?: Record<string, string> | null;
    cancel_at_period_end: boolean;
    items: { has_more: boolean; data: { quantity?: number;
      current_period_start: number; current_period_end: number; price: SandboxPrice }[] };
  };
};

export function verifiedSandboxSettlement(session: SandboxSession, requestedId: string,
  binding: string, priceId: string, quote: Parameters<typeof matchesSandboxPrice>[2], nowSeconds: number) {
  if (session.id !== requestedId || !/^cs_test_[A-Za-z0-9]+$/.test(requestedId) ||
      session.livemode !== false || session.status !== 'complete' || session.mode !== 'subscription' ||
      session.payment_status !== 'paid' || session.currency !== 'usd' || session.amount_total !== quote.amountCents ||
      session.metadata?.integration !== 'operatoros-v2-sandbox-only' || session.metadata?.binding !== binding) return null;
  const sub = session.subscription;
  if (!sub || typeof sub === 'string' || !/^sub_[A-Za-z0-9]+$/.test(sub.id) || sub.livemode !== false ||
      sub.status !== 'active' || sub.metadata?.integration !== 'operatoros-v2-sandbox-only' ||
      sub.metadata?.binding !== binding || sub.items.has_more !== false || sub.items.data.length !== 1) return null;
  const item = sub.items.data[0];
  if (item.quantity !== 1 || !matchesSandboxPrice(item.price, priceId, quote) ||
      !Number.isSafeInteger(item.current_period_start) || !Number.isSafeInteger(item.current_period_end) ||
      item.current_period_start < 1 || item.current_period_start > nowSeconds ||
      item.current_period_end <= nowSeconds || item.current_period_end - item.current_period_start > 367 * 86400) return null;
  return { providerSubscriptionId: sub.id, periodStart: item.current_period_start,
    periodEnd: item.current_period_end, cancelAtPeriodEnd: sub.cancel_at_period_end === true };
}


export function disposableSandboxDbName(env: Record<string, string | undefined>, capturedUrl: string | undefined) {
  if (!v2StripeSandboxConfig(env) || env.OPERATOROS_V2_PERSIST_SANDBOX !== '1' ||
      !capturedUrl || env.DATABASE_URL !== capturedUrl) return null;
  try {
    const url = new URL(capturedUrl);
    const dbName = url.pathname.slice(1);
    return ['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname === '127.0.0.1' &&
      url.port && !url.search && !url.hash && /^operatoros_v2_sandbox_[a-z0-9_]{4,35}$/.test(dbName) ? dbName : null;
  } catch {
    return null;
  }
}
