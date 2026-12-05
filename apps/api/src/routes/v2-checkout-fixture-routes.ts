import type { FastifyInstance } from 'fastify';
import { getV2PlanQuote } from '@operatoros/sdk';
import { authenticate } from '../lib/auth.js';
import { resolveTenantContext } from '../lib/tenant-auth.js';
import { fixtureCheckoutEnabled, fixtureCheckoutOwner } from '../lib/v2-checkout-fixture-policy.js';

export function registerV2CheckoutFixture(app: FastifyInstance) {
  if (!fixtureCheckoutEnabled(process.env)) return;
  const allowedTenant = process.env.OPERATOROS_V2_FIXTURE_TENANT_ID;
  if (!allowedTenant) return;
  app.post('/v1/billing/v2/fixture/checkout', { preHandler: [authenticate] }, async (request, reply) => {
    const ctx = await resolveTenantContext(request);
    if (!fixtureCheckoutOwner(ctx, allowedTenant)) return reply.code(403).send({ code: 'FIXTURE_TENANT_OWNER_REQUIRED' });
    const body = request.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).length !== 2 || !Object.prototype.hasOwnProperty.call(body, 'plan') ||
        !Object.prototype.hasOwnProperty.call(body, 'interval')) {
      return reply.code(400).send({ code: 'V2_PLAN_SELECTION_INVALID' });
    }
    const quote = getV2PlanQuote(body.plan, body.interval);
    if (!quote) return reply.code(400).send({ code: 'V2_PLAN_SELECTION_INVALID' });
    return reply.header('Cache-Control', 'no-store').send({
      mode: 'synthetic_checkout', paymentCollected: false, entitlementChanged: false, quote,
    });
  });
}
