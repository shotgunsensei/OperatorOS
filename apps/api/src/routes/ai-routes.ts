import type { FastifyInstance } from 'fastify';
import { requireTenantMember } from '../lib/tenant-auth.js';
import {
  executeAiTool,
  getAiUsageStats,
  getAiHistory,
  getUserTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  getToolsForPlan,
  getV2AiAccess,
  checkAiToolAccess,
  AI_TOOLS,
} from '../lib/ai-service.js';
import type { AiToolType } from '../lib/ai-service.js';
import { getUserPlanConfig } from '../lib/plans.js';
import { getProviderInfo, type AiProvider } from '../lib/ai-provider.js';

type TenantProviderResolver = (scope: { tenantId: string; canManageAi: boolean }) => Promise<AiProvider>;

export async function registerAiRoutes(app: FastifyInstance, resolveTenantProvider?: TenantProviderResolver) {
  // Never present the platform key as the selected workspace's provider.
  const providerInfo = async (ctx: { tenantId: string; role: string }) => {
    if (!resolveTenantProvider) return getProviderInfo();
    try {
      await resolveTenantProvider({
        tenantId: ctx.tenantId,
        canManageAi: ctx.role === 'owner' || ctx.role === 'admin',
      });
      return { name: 'openai' as const, configured: true };
    } catch {
      return { name: 'openai' as const, configured: false };
    }
  };
  // Tool availability is tenant-scoped because grandfathered plan authority is
  // tenant-owned, even though the returned catalog itself is read-only.
  app.get('/v1/ai/tools', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const { config } = await getUserPlanConfig(user.id, ctx.tenantId);
    const v2 = await getV2AiAccess(user.id, ctx.tenantId);
    if (v2 && !v2.allowed) return reply.status(403).send({ code: 'V2_SEAT_REQUIRED', error: 'No active seat in this workspace.' });
    const tools = getToolsForPlan(config.slug, !!v2);
    return { tools, plan: v2?.planSlug ?? config.slug, provider: await providerInfo(ctx) };
  });

  app.get('/v1/ai/usage', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const stats = await getAiUsageStats(user.id, ctx.tenantId);
    return { ...stats, provider: await providerInfo(ctx) };
  });

  app.get('/v1/ai/history', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const rawLimit = parseInt((request.query as any).limit || '20', 10);
    const limit = Number.isNaN(rawLimit) ? 20 : Math.max(1, Math.min(rawLimit, 50));
    const history = await getAiHistory(user.id, ctx.tenantId, limit);
    return { history };
  });

  app.post('/v1/ai/execute', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const { toolType, input, templateId } = request.body as {
      toolType: AiToolType;
      input: string;
      templateId?: string;
    };

    if (!toolType || !input) {
      return reply.status(400).send({ error: 'toolType and input are required' });
    }

    if (!AI_TOOLS.find(t => t.type === toolType)) {
      return reply.status(400).send({ error: 'Invalid tool type' });
    }

    if (input.length > 10000) {
      return reply.status(400).send({ error: 'Input too long (max 10000 characters)' });
    }

    try {
      const resolveProvider = resolveTenantProvider ? () => resolveTenantProvider({
        tenantId: ctx.tenantId,
        canManageAi: ctx.role === 'owner' || ctx.role === 'admin',
      }) : undefined;
      const result = await executeAiTool(user.id, ctx.tenantId, toolType, input, templateId, resolveProvider);
      return result;
    } catch (err: any) {
      if (err.code === 'TENANT_AI_SETUP_REQUIRED') {
        return reply.status(409).send({
          code: 'TENANT_AI_SETUP_REQUIRED',
          error: 'This workspace has not connected an AI provider.',
          setup: ctx.role === 'owner' || ctx.role === 'admin'
            ? { action: 'open-settings', href: '/app?page=tenant-settings#ai-provider', recommendedProvider: 'openai' }
            : { action: 'ask-admin', recommendedProvider: 'openai' },
        });
      }
      if (err.code === 'AI_ACCESS_DENIED') {
        return reply.status(403).send({
          error: err.message,
          code: err.code,
          upgradeSlug: err.upgradeSlug,
        });
      }
      if (err.code === 'AI_ERROR') {
        return reply.status(500).send({ error: err.message, code: err.code });
      }
      return reply.status(500).send({ error: 'AI processing failed' });
    }
  });

  app.post('/v1/ai/check-access', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const { toolType } = request.body as { toolType: AiToolType };
    if (!toolType) return reply.status(400).send({ error: 'toolType is required' });

    const result = await checkAiToolAccess(user.id, ctx.tenantId, toolType);
    return result;
  });

  app.get('/v1/ai/templates', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const { config } = await getUserPlanConfig(user.id, ctx.tenantId);
    const v2 = await getV2AiAccess(user.id, ctx.tenantId);
    if (v2 && !v2.allowed) return reply.status(403).send({ code: 'V2_SEAT_REQUIRED', error: 'No active seat in this workspace.' });
    if (!v2 && !config.features.templates) {
      return reply.status(403).send({
        error: 'Prompt templates require the Pro plan or higher.',
        code: 'FEATURE_LOCKED',
        upgradeSlug: 'pro',
      });
    }
    const templates = await getUserTemplates(user.id, ctx.tenantId);
    return { templates };
  });

  app.post('/v1/ai/templates', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const { config } = await getUserPlanConfig(user.id, ctx.tenantId);
    const v2 = await getV2AiAccess(user.id, ctx.tenantId);
    if (v2 && !v2.allowed) return reply.status(403).send({ code: 'V2_SEAT_REQUIRED', error: 'No active seat in this workspace.' });
    if (!v2 && !config.features.templates) {
      return reply.status(403).send({
        error: 'Prompt templates require the Pro plan or higher.',
        code: 'FEATURE_LOCKED',
        upgradeSlug: 'pro',
      });
    }

    const { name, description, toolType, promptText } = request.body as {
      name: string;
      description?: string;
      toolType: AiToolType;
      promptText: string;
    };

    if (!name || !toolType || !promptText) {
      return reply.status(400).send({ error: 'name, toolType, and promptText are required' });
    }

    const template = await createTemplate(user.id, ctx.tenantId, { name, description, toolType, promptText });
    return template;
  });

  app.put('/v1/ai/templates/:id', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const { config } = await getUserPlanConfig(user.id, ctx.tenantId);
    const v2 = await getV2AiAccess(user.id, ctx.tenantId);
    if (v2 && !v2.allowed) return reply.status(403).send({ code: 'V2_SEAT_REQUIRED', error: 'No active seat in this workspace.' });
    if (!v2 && !config.features.templates) {
      return reply.status(403).send({ error: 'Prompt templates require the Pro plan or higher.', code: 'FEATURE_LOCKED' });
    }
    const { id } = request.params as { id: string };
    const data = request.body as { name?: string; description?: string; promptText?: string };

    try {
      const template = await updateTemplate(user.id, ctx.tenantId, id, data);
      return template;
    } catch (err: any) {
      if (err.status === 404) return reply.status(404).send({ error: err.message });
      throw err;
    }
  });

  app.delete('/v1/ai/templates/:id', { preHandler: [requireTenantMember] }, async (request, reply) => {
    const user = (request as any).user;
    const ctx = (request as any).tenantContext;
    const { config } = await getUserPlanConfig(user.id, ctx.tenantId);
    const v2 = await getV2AiAccess(user.id, ctx.tenantId);
    if (v2 && !v2.allowed) return reply.status(403).send({ code: 'V2_SEAT_REQUIRED', error: 'No active seat in this workspace.' });
    if (!v2 && !config.features.templates) {
      return reply.status(403).send({ error: 'Prompt templates require the Pro plan or higher.', code: 'FEATURE_LOCKED' });
    }
    const { id } = request.params as { id: string };

    try {
      const result = await deleteTemplate(user.id, ctx.tenantId, id);
      return result;
    } catch (err: any) {
      if (err.status === 404) return reply.status(404).send({ error: err.message });
      throw err;
    }
  });
}
