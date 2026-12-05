import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import type { FastifyInstance } from 'fastify';
import { getV2PlanQuote } from '@operatoros/sdk';
import { authenticate } from '../lib/auth.js';
import { resolveTenantContext } from '../lib/tenant-auth.js';
import { fixtureCheckoutOwner } from '../lib/v2-checkout-fixture-policy.js';
import { matchesSandboxPrice, verifiedSandboxSettlement, v2StripeSandboxConfig } from '../lib/v2-stripe-sandbox-policy.js';

type Client = {
  accounts: { retrieve(): Promise<{ id: string }> };
  prices: { retrieve(id: string): Promise<Parameters<typeof matchesSandboxPrice>[0]> };
  checkout: { sessions: { create(data: unknown, opts: { idempotencyKey: string }):
    Promise<{ id: string; url: string | null; livemode: boolean }>; retrieve(id: string, opts: { expand: string[] }): Promise<Parameters<typeof verifiedSandboxSettlement>[0]> } };
};
const requireStripe = createRequire(import.meta.url);

function sandboxClient(key: string): Client {
  const module = requireStripe('stripe');
  const Stripe = (module.default ?? module) as new (key: string, opts: object) => Client;
  return new Stripe(key, { maxNetworkRetries: 0, timeout: 8_000 });
}

function sandboxBinding(config: NonNullable<ReturnType<typeof v2StripeSandboxConfig>>, ownerId: string,
  priceId: string, quote: NonNullable<ReturnType<typeof getV2PlanQuote>>) {
  return createHmac('sha256', config.key).update(
    JSON.stringify(['operatoros-v2-sandbox-only', config.account, config.tenant, ownerId, priceId, quote.key, quote.interval]),
  ).digest('hex');
}

export function registerV2StripeSandboxCheckout(app: FastifyInstance) {
  if (!v2StripeSandboxConfig(process.env)) return;
  app.get('/v1/billing/v2/sandbox/available', { preHandler: [authenticate] }, async (request, reply) => {
    const config = v2StripeSandboxConfig(process.env);
    if (!config || !fixtureCheckoutOwner(await resolveTenantContext(request), config.tenant))
      return reply.code(404).send({ code: 'V2_SANDBOX_CHECKOUT_DISABLED' });
    return reply.header('Cache-Control', 'no-store').send({ mode: 'stripe_sandbox', livePayment: false });
  });
  app.post('/v1/billing/v2/sandbox/checkout', { preHandler: [authenticate] }, async (request, reply) => {
    const config = v2StripeSandboxConfig(process.env);
    if (!config) return reply.code(404).send({ code: 'V2_SANDBOX_CHECKOUT_DISABLED' });
    const ctx = await resolveTenantContext(request);
    const ownerId = (request as { user?: { id?: string } }).user?.id;
    if (!ownerId || !fixtureCheckoutOwner(ctx, config.tenant)) return reply.code(403).send({ code: 'FIXTURE_TENANT_OWNER_REQUIRED' });
    const body = request.body as Record<string, unknown> | null;
    if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length !== 3 ||
        typeof body.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)) {
      return reply.code(400).send({ code: 'V2_CHECKOUT_REQUEST_INVALID' });
    }
    const quote = getV2PlanQuote(body.plan, body.interval);
    if (!quote) return reply.code(400).send({ code: 'V2_PLAN_SELECTION_INVALID' });
    const priceId = process.env['OPERATOROS_V2_SANDBOX_PRICE_' + quote.key.toUpperCase() + '_' + quote.interval.toUpperCase()];
    if (!priceId || !/^price_[A-Za-z0-9]+$/.test(priceId)) return reply.code(503).send({ code: 'V2_SANDBOX_PRICE_NOT_CONFIGURED' });

    try {
      const stripe = sandboxClient(config.key);
      const account = await stripe.accounts.retrieve();
      if (account.id !== config.account) return reply.code(503).send({ code: 'V2_SANDBOX_ACCOUNT_MISMATCH' });
      if (!matchesSandboxPrice(await stripe.prices.retrieve(priceId), priceId, quote))
        return reply.code(503).send({ code: 'V2_SANDBOX_PRICE_MISMATCH' });
      const metadata = { integration: 'operatoros-v2-sandbox-only', binding: sandboxBinding(config, ownerId, priceId, quote) };
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: config.origin + '/app?page=tenant-settings&v2-test=returned&session_id={CHECKOUT_SESSION_ID}',
        cancel_url: config.origin + '/app?page=tenant-settings&v2-test=canceled',
        metadata,
        subscription_data: { metadata },
      }, { idempotencyKey: 'opos-v2-sandbox:' + config.tenant + ':' + body.requestId });
      const host = session.url ? new URL(session.url) : null;
      if (session.livemode !== false || !session.id.startsWith('cs_test_') ||
          host?.protocol !== 'https:' || host.hostname !== 'checkout.stripe.com' || host.username || host.password || host.port)
        return reply.code(503).send({ code: 'V2_SANDBOX_CHECKOUT_RESPONSE_INVALID' });
      return reply.header('Cache-Control', 'no-store').send({
        mode: 'stripe_sandbox', sessionId: session.id, checkoutUrl: session.url,
        livePayment: false, entitlementChanged: false, quote,
      });
    } catch {
      return reply.code(503).send({ code: 'V2_SANDBOX_CHECKOUT_UNAVAILABLE' });
    }
  });

  app.post('/v1/billing/v2/sandbox/verify', { preHandler: [authenticate] }, async (request, reply) => {
    const config = v2StripeSandboxConfig(process.env);
    if (!config) return reply.code(404).send({ code: 'V2_SANDBOX_CHECKOUT_DISABLED' });
    const ctx = await resolveTenantContext(request);
    const ownerId = (request as { user?: { id?: string } }).user?.id;
    if (!ownerId || !fixtureCheckoutOwner(ctx, config.tenant))
      return reply.code(403).send({ code: 'FIXTURE_TENANT_OWNER_REQUIRED' });
    const body = request.body as Record<string, unknown> | null;
    if (!body || Array.isArray(body) || typeof body !== 'object' || Object.keys(body).length !== 3 ||
        typeof body.sessionId !== 'string' || !/^cs_test_[A-Za-z0-9]+$/.test(body.sessionId))
      return reply.code(400).send({ code: 'V2_CHECKOUT_REQUEST_INVALID' });
    const quote = getV2PlanQuote(body.plan, body.interval);
    if (!quote) return reply.code(400).send({ code: 'V2_PLAN_SELECTION_INVALID' });
    const priceId = process.env['OPERATOROS_V2_SANDBOX_PRICE_' + quote.key.toUpperCase() + '_' + quote.interval.toUpperCase()];
    if (!priceId || !/^price_[A-Za-z0-9]+$/.test(priceId))
      return reply.code(503).send({ code: 'V2_SANDBOX_PRICE_NOT_CONFIGURED' });
    try {
      const stripe = sandboxClient(config.key);
      if ((await stripe.accounts.retrieve()).id !== config.account)
        return reply.code(503).send({ code: 'V2_SANDBOX_ACCOUNT_MISMATCH' });
      const session = await stripe.checkout.sessions.retrieve(body.sessionId, { expand: ['subscription'] });
      const settled = verifiedSandboxSettlement(session, body.sessionId,
        sandboxBinding(config, ownerId, priceId, quote), priceId, quote, Math.floor(Date.now() / 1_000));
      if (!settled) return reply.code(409).send({ code: 'V2_SANDBOX_SETTLEMENT_NOT_VERIFIED' });
      let fixtureState = 'not_requested';
      if (process.env.OPERATOROS_V2_PERSIST_SANDBOX === '1') {
        const { persistV2SandboxSettlement } = await import('../lib/v2-stripe-sandbox-persistence.js');
        fixtureState = await persistV2SandboxSettlement(config.tenant, ownerId, quote, settled);
        if (fixtureState !== 'created' && fixtureState !== 'unchanged')
          return reply.code(409).send({ code: 'V2_SANDBOX_FIXTURE_PERSISTENCE_REFUSED' });
      }
      return reply.header('Cache-Control', 'no-store').send({
        mode: 'stripe_sandbox', settlementVerified: true, livePayment: false,
        fixtureState, entitlementChanged: fixtureState === 'created',
        periodEnd: new Date(settled.periodEnd * 1_000).toISOString(), quote,
      });
    } catch {
      return reply.code(503).send({ code: 'V2_SANDBOX_CHECKOUT_UNAVAILABLE' });
    }
  });
}
