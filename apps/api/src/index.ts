import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { eq, desc, inArray, and, isNull, sql } from 'drizzle-orm';
import type {
  HealthResponse,
  CreateWorkspaceRequest,
  ApplyPatchResult,
  VerifyResult,
  VerifyCheckResult,
} from '../../../packages/sdk/src/index.js';
import { MODULE_CATALOG, validatePatchPaths, MAX_PATCH_SIZE } from '../../../packages/sdk/src/index.js';
import type { WebSocketMessage } from '../../../packages/sdk/src/events.js';
import { getProfile, getProfileImage, getVerifyPlan, listProfiles } from '../../../packages/profiles/src/index.js';
import {
  createWorkspaceRunner,
  stopWorkspaceRunner,
  getWorkspaceRunnerStatus,
  execInRunner,
  getRunnerMode,
} from '../../../apps/runner-gateway/src/provisioner.js';
import { isCommandAllowed, clampTimeout, truncateOutput } from '../../../apps/runner-gateway/src/safety.js';
import cookie from '@fastify/cookie';
import { closeDatabasePool, db } from './db.js';
import { startCallCommandRealtimeRecovery, stopCallCommandRealtimeRecovery } from './lib/callcommand-realtime-recovery.js';
import { workspaces, runners, tasks, taskEvents, toolTraces, publishRuns, users } from './schema.js';
import { serveUI } from './ui.js';
import {
  applyOperatorOSDatabaseRelease,
  verifyOperatorOSDatabaseRelease,
} from './lib/database-release.js';
import { createRuntimeReleaseIdentity, loadReleaseMetadata } from './lib/release-metadata.js';
import { registerOsRoutes } from './routes/os-routes.js';
import { registerAuthRoutes } from './routes/auth-routes.js';
import { registerSaasRoutes } from './routes/saas-routes.js';
import { registerBillingRoutes } from './routes/billing-routes.js';
import { registerAiRoutes } from './routes/ai-routes.js';
import { resolveWorkspaceOpenAi } from './lib/tenant-openai-provider.js';
import { registerModuleRoutes } from './routes/module-routes.js';
import { registerModuleShellRoutes } from './routes/module-shell-routes.js';
import { registerTenantRoutes } from './routes/tenant-routes.js';
import { registerTenantAdminRoutes } from './routes/tenant-admin-routes.js';
import { registerSsoRoutes } from './routes/sso-routes.js';
import { registerAdminRoutes } from './routes/admin-routes.js';
import { registerPlatformRoutes } from './routes/platform-routes.js';
import { registerEntitlementRoutes } from './routes/entitlement-routes.js';
import { registerToolModuleRoutes } from './routes/tool-module-routes.js';
import { registerEcosystemRoutes } from './routes/ecosystem-routes.js';
import { registerDiagnosticsRoutes } from './routes/diagnostics-routes.js';
import { registerDirectoryRoutes } from './routes/directory-routes.js';
import { registerCustomerWorkspaceRoutes } from './routes/customer-workspace-routes.js';
import { registerSharedServiceRoutes } from './routes/shared-service-routes.js';
import { registerSharedPlatformRoutes } from './routes/shared-platform-routes.js';
import { registerSnapProofOsRoutes } from './routes/snapproofos-routes.js';
import { registerSnapProofOsPhase32Routes } from './routes/snapproofos-phase32-routes.js';
import { registerCrossModuleDataFabricRoutes } from './routes/cross-module-data-fabric-routes.js';
import { registerOperatorOsMessagingComplianceRoutes } from './routes/operatoros-messaging-compliance-routes.js';
import { registerTenantMessengerRoutes } from './routes/tenant-messenger-routes.js';
import { registerCoreSuiteTrialRoutes } from './routes/core-suite-trial-routes.js';
import { registerFieldNodeIdentityRoutes } from './routes/fieldnode-identity-routes.js';
import { registerFieldNodeManagementGatewayRoutes } from './routes/fieldnode-management-gateway-routes.js';
import { startSsoTokenCleanup } from './lib/sso-cleanup.js';
import {
  startTorqueAssistReservationReaper,
  stopTorqueAssistReservationReaper,
} from './lib/torque-assist-reservation-reaper.js';
import {
  getSharedServiceWorkerStatus,
  getSharedServiceQueueHealth,
  evaluateSharedServiceWorkerReadiness,
  startSharedServiceWorker,
  stopSharedServiceWorker,
} from './lib/shared-service-worker.js';
import { runAgentLoop } from './agent.js';
import { openAiChatGenerationOptions, resolveOpenAiChatModel } from './lib/openai-chat-model.js';
import type { AgentEvent } from './agent.js';
import { analyzeWorkspace, generatePlan, generateArtifacts, runProof } from './publish/index.js';
import type { DetectionResult } from './publish/types.js';
import { requireSessionSecret } from './lib/session-secret.js';
import { authenticate } from './lib/auth.js';
import { hasPlatformAdminAuthority } from './lib/rbac.js';
import { isProductionEnv, isSameSiteHost } from './lib/public-url.js';
import { OPERATOROS_MODULE_REGISTRY } from '../../../packages/modules/registry.js';
import { isBrowserRequestOriginAllowed } from './lib/request-origin.js';
import { resolveSsoCodeSecret } from '../../../packages/sso/index.js';
import { runtimeTrustsProxy } from './lib/proxy-trust.js';
import { getSharedSecretVaultReadiness } from './lib/shared-secret-vault.js';

/**
 * CORS origin policy. Production permits only registered OperatorOS platform
 * and module origins, plus explicit CORS_ALLOWED_ORIGINS entries. Merely being
 * a sibling `*.operatoros.net` hostname is not sufficient. Development also
 * permits loopback origins. Missing Origin (same-origin or
 * non-browser callers like Stripe webhooks) is always permitted.
 */
const REGISTERED_PRODUCTION_ORIGINS = new Set<string>([
  ...OPERATOROS_MODULE_REGISTRY
    .filter(module => module.status === 'active')
    .flatMap(module => module.exactAllowedOrigins),
]);

function configuredCorsOrigins(): Set<string> {
  const values = String(process.env.CORS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
    .flatMap(value => {
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return [];
        return [parsed.origin];
      } catch {
        return [];
      }
    });
  return new Set(values);
}

function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (!isProductionEnv()) return isSameSiteHost(url.hostname);
  return REGISTERED_PRODUCTION_ORIGINS.has(url.origin) || configuredCorsOrigins().has(url.origin);
}

const startTime = Date.now();
const releaseMetadata = loadReleaseMetadata();
const releaseIdentity = createRuntimeReleaseIdentity(
  releaseMetadata,
  new Date(startTime).toISOString(),
);
const sessionSecret = requireSessionSecret();
const trustProxy = runtimeTrustsProxy();
const prettyLogs = !isProductionEnv() && process.env.LOG_PRETTY !== 'false';

const app = Fastify({
  // Fastify derives request.ip from X-Forwarded-For only when this explicit
  // deployment switch is enabled. Audit events and auth/SSO rate-limit keys
  // already use request.ip, so they inherit the same fail-closed boundary.
  trustProxy,
  // Default request logs include the raw URL. Keep them disabled so an
  // accidentally supplied code/token query cannot enter log storage; the
  // sanitized onResponse record below logs only the route template.
  logController: new LogController({ disableRequestLogging: true }),
  logger: {
    level: process.env.LOG_LEVEL || 'info',
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers.set-cookie',
        'password',
        'token',
        '*.password',
        '*.token',
        '*.secret',
      ],
      censor: '[REDACTED]',
    },
    ...(prettyLogs
      ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
      : {}),
  },
});

app.addHook('onRequest', async (request, reply) => {
  reply.header('X-Request-Id', request.id);
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  );
  if (isProductionEnv()) {
    reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
});

app.addHook('onResponse', async (request, reply) => {
  const route = request.routeOptions?.url || String(request.url || '').split('?')[0] || 'unknown';
  const moduleMatch = /^\/(?:v1|api)\/modules\/([^/]+)/.exec(route);
  const user = (request as any).user;
  const tenant = (request as any).tenantContext;
  request.log.info({
    requestId: request.id,
    method: request.method,
    route,
    statusCode: reply.statusCode,
    responseTimeMs: Math.round(reply.elapsedTime),
    userId: user?.id ?? null,
    tenantId: tenant?.tenantId ?? (request as any).authSession?.tenantId ?? null,
    moduleId: moduleMatch?.[1] ?? (request as any).authSession?.moduleId ?? null,
  }, 'request_completed');
});

await app.register(cors, {
  origin: (origin, cb) => cb(null, isAllowedCorsOrigin(origin ?? undefined)),
  credentials: true,
});
await app.register(cookie, { secret: sessionSecret });

// CORS controls whether a browser can read a response; it does not stop the
// request from mutating server state. Because sibling operatoros.net hosts are
// same-site, enforce the stronger rule here: production browser requests must
// have an Origin matching the public request host. Server-to-server calls and
// signed webhooks normally omit Origin and remain unaffected.
app.addHook('onRequest', async (request, reply) => {
  const allowed = isBrowserRequestOriginAllowed({
    origin: typeof request.headers.origin === 'string' ? request.headers.origin : undefined,
    host: request.headers.host,
    forwardedHost: request.headers['x-forwarded-host'],
    trustProxy,
    production: isProductionEnv(),
  });
  if (!allowed) {
    return reply.code(403).send({
      error: 'Browser request origin does not match the target host',
      code: 'ORIGIN_HOST_MISMATCH',
    });
  }
});

const RUNNER_CONTROL_PATHS = [
  /^\/v1\/workspaces\/[^/]+\/(?:start|stop|exec|apply-patch|git-status|create-branch|commit|verify)$/,
  /^\/v1\/verify\/run$/,
  /^\/v1\/tasks\/[^/]+\/run$/,
  /^\/v1\/runner\/stream\/[^/]+$/,
  /^\/v1\/publish\/(?:analyze|plan|artifacts|proof|explain)$/,
];

// Workspace execution is a separate trust boundary. The public unified
// runtime may retain workspace records and history, but it cannot invoke the
// host process when the isolated runner plane is unavailable. This prevents a
// missing RUNNER_MODE value from turning the API process into a shell broker.
app.addHook('onRequest', async (request, reply) => {
  if (!isProductionEnv() || getRunnerMode() !== 'disabled') return;
  const path = String(request.url || '').split('?', 1)[0];
  if (!RUNNER_CONTROL_PATHS.some(pattern => pattern.test(path))) return;
  return reply.code(503)
    .header('Retry-After', '300')
    .send({
      error: 'Workspace execution is unavailable until the isolated runner gateway is enabled.',
      code: 'RUNNER_GATEWAY_DISABLED',
      requestId: request.id,
    });
});

// Replace the default JSON parser with one that preserves the raw buffer on
// the request. This is required for Stripe webhook signature verification
// (constructEvent must hash over the EXACT bytes Stripe sent). Without raw
// body capture the webhook route would have to fail-closed on every request.
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
  (req as any).rawBody = body;
  try {
    if (!body || (body as Buffer).length === 0) return done(null, undefined);
    done(null, JSON.parse((body as Buffer).toString('utf8')));
  } catch (err) {
    done(err as Error);
  }
});

// Twilio status / recording webhooks POST application/x-www-form-urlencoded.
// We need access to the parsed key/value pairs to verify the X-Twilio-Signature
// header (HMAC of URL + sorted form fields) and to react to call state.
app.addContentTypeParser(
  'application/x-www-form-urlencoded',
  { parseAs: 'string' },
  (_req, body, done) => {
    try {
      const text = typeof body === 'string' ? body : (body as Buffer).toString('utf8');
      (_req as any).rawBody = Buffer.from(text, 'utf8');
      if (!text) return done(null, {});
      const params = new URLSearchParams(text);
      const out: Record<string, string> = {};
      for (const [k, v] of params.entries()) out[k] = v;
      done(null, out);
    } catch (err) {
      done(err as Error);
    }
  },
);
await app.register(websocket);
await registerOsRoutes(app);
await registerAuthRoutes(app);
await registerSaasRoutes(app);
await registerBillingRoutes(app);
await registerAiRoutes(app,
  process.env.OPERATOROS_V2_SUBSCRIPTION_ACCESS === '1' || (process.env.NODE_ENV === 'development' && process.env.OPERATOROS_LOCAL_TENANT_AI === '1')
    ? resolveWorkspaceOpenAi
    : undefined);
await registerModuleRoutes(app);
await registerSsoRoutes(app);
await registerModuleShellRoutes(app);
await registerTenantRoutes(app);
await registerTenantAdminRoutes(app);
await registerAdminRoutes(app);
await registerPlatformRoutes(app);
await registerEntitlementRoutes(app);
await registerToolModuleRoutes(app);
await registerEcosystemRoutes(app);
await registerDiagnosticsRoutes(app);
await registerDirectoryRoutes(app);
await registerCustomerWorkspaceRoutes(app);
await registerSharedServiceRoutes(app);
await registerSharedPlatformRoutes(app);
await registerSnapProofOsRoutes(app);
await registerSnapProofOsPhase32Routes(app);
await registerCrossModuleDataFabricRoutes(app);
await registerOperatorOsMessagingComplianceRoutes(app);
await registerTenantMessengerRoutes(app);
await registerCoreSuiteTrialRoutes(app);
await registerFieldNodeIdentityRoutes(app);
await registerFieldNodeManagementGatewayRoutes(app);

const databaseReleaseVerifiedBySupervisor = process.env.OPERATOROS_DATABASE_RELEASE_VERIFIED === '1';
if (!databaseReleaseVerifiedBySupervisor) {
  if (process.env.OPERATOROS_DATABASE_RELEASE_APPLIED === '1' || isProductionEnv()) {
    await verifyOperatorOSDatabaseRelease();
  } else {
    await applyOperatorOSDatabaseRelease();
  }
}
startSsoTokenCleanup();
startSharedServiceWorker();
startCallCommandRealtimeRecovery();
startTorqueAssistReservationReaper();
app.addHook('onClose', async () => {
  await stopCallCommandRealtimeRecovery();
  stopTorqueAssistReservationReaper();
  await stopSharedServiceWorker();
  await closeDatabasePool();
});

const streamSubscribers = new Map<string, Set<import('ws').WebSocket>>();

function broadcastToStream(workspaceId: string, type: string, message: string) {
  const subs = streamSubscribers.get(workspaceId);
  if (!subs || subs.size === 0) return;
  const event: WebSocketMessage = {
    type: type as WebSocketMessage['type'],
    payload: { workspaceId, message, ts: new Date().toISOString() },
    timestamp: new Date().toISOString(),
  };
  const data = JSON.stringify(event);
  for (const ws of subs) {
    if (ws.readyState === 1) ws.send(data);
  }
}

function broadcastExitEvent(workspaceId: string, exitCode: number, durationMs: number) {
  const subs = streamSubscribers.get(workspaceId);
  if (!subs || subs.size === 0) return;
  const event: WebSocketMessage = {
    type: 'stream:exit',
    payload: { workspaceId, exitCode, durationMs },
    timestamp: new Date().toISOString(),
  };
  const data = JSON.stringify(event);
  for (const ws of subs) {
    if (ws.readyState === 1) ws.send(data);
  }
}

async function localExec(workspaceId: string, cmd: string, timeoutSec = 30, stdin?: string) {
  const safety = isCommandAllowed(cmd);
  if (!safety.allowed) {
    return { exitCode: 126, stdout: '', stderr: safety.reason ?? 'Command blocked', durationMs: 0, truncated: false };
  }
  const timeout = clampTimeout(timeoutSec);
  const result = await execInRunner(
    workspaceId,
    cmd,
    timeout,
    (line) => broadcastToStream(workspaceId, 'stream:stdout', line),
    (line) => broadcastToStream(workspaceId, 'stream:stderr', line),
    stdin,
  );

  const stdoutResult = truncateOutput(result.stdout);
  const stderrResult = truncateOutput(result.stderr);

  broadcastExitEvent(workspaceId, result.exitCode, result.durationMs);

  return {
    exitCode: result.exitCode,
    stdout: stdoutResult.text,
    stderr: stderrResult.text,
    durationMs: result.durationMs,
    truncated: stdoutResult.truncated || stderrResult.truncated,
  };
}

async function addTaskEvent(taskId: string, type: string, payload: Record<string, unknown> = {}) {
  await db.insert(taskEvents).values({ taskId, type, payload });
}

async function addToolTrace(taskId: string, toolName: string, input: Record<string, unknown>, output: Record<string, unknown>, success: boolean, durationMs: number) {
  await db.insert(toolTraces).values({ taskId, toolName, input, output, success, durationMs });
}

async function runVerifyWithFallbacks(workspaceId: string, commands: string[]): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }> {
  let lastResult: { exitCode: number; stdout: string; stderr: string; durationMs: number } | null = null;
  for (const cmd of commands) {
    lastResult = await localExec(workspaceId, `cd /workspace && ${cmd}`, 120);
    if (lastResult.exitCode === 0) return lastResult;
  }
  return lastResult!;
}

type AuthUser = { id: string; platformRole: string };

async function getAuthorizedWorkspace(
  id: string,
  user: AuthUser,
  reply: import('fastify').FastifyReply,
) {
  const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, id));
  if (!ws) {
    reply.status(404).send({ error: 'Workspace not found' });
    return null;
  }
  if (!hasPlatformAdminAuthority(user) && ws.userId !== user.id) {
    reply.status(404).send({ error: 'Workspace not found' });
    return null;
  }
  return ws;
}

async function getUserWorkspaceIds(user: AuthUser): Promise<string[]> {
  if (hasPlatformAdminAuthority(user)) return [];
  const rows = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.userId, user.id));
  return rows.map((r) => r.id);
}

app.get('/', async (req, reply) => {
  const accept = req.headers.accept ?? '';
  if (accept.includes('text/html')) {
    return reply.redirect('/ui');
  }
  return reply.send({
    name: 'OperatorOS API',
    version: '0.2.0',
    tagline: 'Powered by Shotgun Ninjas',
    runnerMode: getRunnerMode(),
    endpoints: {
      health: '/healthz',
      ui: '/ui',
      profiles: 'GET /v1/profiles',
      workspaces: 'GET /v1/workspaces',
      createWorkspace: 'POST /v1/workspaces',
      getWorkspace: 'GET /v1/workspaces/:id',
      startWorkspace: 'POST /v1/workspaces/:id/start',
      stopWorkspace: 'POST /v1/workspaces/:id/stop',
      execInWorkspace: 'POST /v1/workspaces/:id/exec',
      applyPatch: 'POST /v1/workspaces/:id/apply-patch',
      gitStatus: 'POST /v1/workspaces/:id/git-status',
      createBranch: 'POST /v1/workspaces/:id/create-branch',
      commit: 'POST /v1/workspaces/:id/commit',
      verify: 'POST /v1/workspaces/:id/verify',
      verifyRun: 'POST /v1/verify/run',
      createTask: 'POST /v1/tasks',
      runTask: 'POST /v1/tasks/:taskId/run',
      getTask: 'GET /v1/tasks/:taskId',
      taskEvents: 'GET /v1/tasks/:taskId/events',
      stream: 'WS /v1/runner/stream/:workspaceId',
    },
  });
});

function healthSnapshot(): HealthResponse {
  return {
    status: 'healthy',
    service: 'operatoros-api',
    version: '0.2.0',
    timestamp: new Date().toISOString(),
    uptime: Math.floor((Date.now() - startTime) / 1000),
    release: releaseIdentity,
  };
}

app.get('/healthz', async (_req, reply) => {
  return reply.send(healthSnapshot());
});

// Non-breaking health aliases. `/healthz` above is unchanged. `/v1/health`
// makes the check reachable from the web as `/api/health` via the existing
// `/api/* -> /v1/*` rewrite; `/health` and `/api/health` answer for direct
// API callers regardless of the proxy.
app.get('/health', async (_req, reply) => reply.send(healthSnapshot()));
app.get('/v1/health', async (_req, reply) => reply.send(healthSnapshot()));
app.get('/api/health', async (_req, reply) => reply.send(healthSnapshot()));

app.get('/readyz', async (_req, reply) => {
  const ssoCodeEncryptionConfigured = !!resolveSsoCodeSecret();
  let database: 'healthy' | 'unavailable' = 'healthy';
  let liveProviderCount = 0;
  let blockedLiveProviderCount = 0;
  let queueHealth: Record<string, unknown> = {};
  try {
    await db.execute(sql`select 1 as operatoros_readiness`);
    const providerReadiness = await db.execute(sql`
      SELECT COUNT(*) FILTER (WHERE mode = 'live')::int AS live_count,
        COUNT(*) FILTER (WHERE mode = 'live' AND health_state <> 'ready')::int AS blocked_count
      FROM shared_provider_configs
    `);
    liveProviderCount = Number(providerReadiness.rows[0]?.live_count || 0);
    blockedLiveProviderCount = Number(providerReadiness.rows[0]?.blocked_count || 0);
    queueHealth = await getSharedServiceQueueHealth();
  } catch {
    database = 'unavailable';
    // Do not serialize driver errors here: connection strings and credentials
    // can be embedded in nested database error metadata.
    app.log.error({ check: 'database' }, 'readiness_database_failed');
  }

  const sharedSecretVault = getSharedSecretVaultReadiness();
  const workerStatus = getSharedServiceWorkerStatus();
  const workerReadiness = evaluateSharedServiceWorkerReadiness(workerStatus);
  const oldestReadySeconds = Math.max(
    ...[
      'jobs_oldest_ready_seconds',
      'outbox_oldest_ready_seconds',
      'webhooks_oldest_ready_seconds',
      'outbound_webhooks_oldest_ready_seconds',
    ].map(key => Number(queueHealth[key] || 0)),
  );
  const queuesReady = database === 'healthy' && oldestReadySeconds <= 300;

  const checks = {
    database,
    auth: 'configured' as const,
    ssoCodeEncryption: ssoCodeEncryptionConfigured ? 'configured' : 'missing',
    moduleRegistry: OPERATOROS_MODULE_REGISTRY.filter(module => module.status === 'active').length > 0
      ? 'configured'
      : 'missing',
    sharedServiceWorker: workerReadiness.ready ? 'ready' : workerReadiness.reasonCode,
    sharedServiceQueues: queuesReady ? 'ready' : 'stalled',
    sharedSecretEncryption: sharedSecretVault.mode,
    sharedProviderControlPlane: liveProviderCount === 0 ? 'not_configured'
      : blockedLiveProviderCount > 0 ? 'blocked'
        : 'ready',
    releaseIdentity: releaseIdentity.status === 'identified' ? 'configured' : 'missing',
  };
  const externalDependencies = {
    stripe: process.env.STRIPE_SECRET_KEY && process.env.STRIPE_MODE === 'live' ? 'configured' : 'disabled',
    email: process.env.RESEND_API_KEY ? 'configured' : 'disabled',
    twilio: process.env.TWILIO_ACCOUNT_SID || process.env.REPLIT_CONNECTORS_HOSTNAME ? 'configured' : 'disabled',
    openai: process.env.OPENAI_API_KEY ? 'configured' : 'disabled',
  };
  const ready = database === 'healthy'
    && workerReadiness.ready
    && queuesReady
    && (!isProductionEnv() || (
      ssoCodeEncryptionConfigured
      && releaseIdentity.status === 'identified'
      && blockedLiveProviderCount === 0
      && (liveProviderCount === 0 || sharedSecretVault.configured)
    ));
  return reply.code(ready ? 200 : 503).send({
    ready,
    checks,
    operations: {
      worker: {
        completedCycles: workerStatus.completedCycles,
        consecutiveFailures: workerStatus.consecutiveFailures,
        heartbeatAgeMs: workerReadiness.heartbeatAgeMs,
      },
      queues: {
        status: queuesReady ? 'ready' : 'stalled',
        oldestReadySeconds,
      },
    },
    externalDependencies,
    release: releaseIdentity,
    requestId: _req.id,
  });
});

app.get('/v1/profiles', async (_req, reply) => {
  return reply.send({ profiles: listProfiles() });
});

app.post<{ Body: CreateWorkspaceRequest }>(
  '/v1/workspaces',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { gitUrl, gitRef, profileId } = req.body;
    if (!gitUrl) return reply.status(400).send({ error: 'gitUrl is required' });

    const profile = getProfile(profileId ?? 'node20');
    if (!profile) return reply.status(400).send({ error: `Unknown profile: ${profileId}` });

    const user = (req as any).user as AuthUser;
    const [ws] = await db.insert(workspaces).values({
      userId: user.id,
      gitUrl,
      gitRef: gitRef ?? 'main',
      profileId: profileId ?? 'node20',
      status: 'pending',
    }).returning();

    return reply.status(201).send(ws);
  },
);

app.get('/v1/workspaces', { preHandler: [authenticate] }, async (req, reply) => {
  const user = (req as any).user as AuthUser;
  const rows = hasPlatformAdminAuthority(user)
    ? await db.select().from(workspaces)
    : await db.select().from(workspaces).where(eq(workspaces.userId, user.id));
  return reply.send({ workspaces: rows, total: rows.length });
});

app.get('/v1/workspaces/unowned', { preHandler: [authenticate] }, async (req, reply) => {
  const user = (req as any).user as AuthUser;
  if (!hasPlatformAdminAuthority(user)) {
    return reply.status(403).send({ error: 'PLATFORM_ROLE_REQUIRED' });
  }
  const rows = await db.select().from(workspaces).where(isNull(workspaces.userId));
  return reply.send({ workspaces: rows, total: rows.length });
});

app.patch<{ Params: { id: string }; Body: { userId: string } }>(
  '/v1/workspaces/:id/owner',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const user = (req as any).user as AuthUser;
    if (!hasPlatformAdminAuthority(user)) {
      return reply.status(403).send({ error: 'PLATFORM_ROLE_REQUIRED' });
    }
    const { id } = req.params;
    const { userId: newOwnerId } = req.body;
    if (!newOwnerId) return reply.status(400).send({ error: 'userId is required' });
    const [targetUser] = await db.select({ id: users.id }).from(users).where(eq(users.id, newOwnerId));
    if (!targetUser) return reply.status(404).send({ error: 'User not found' });
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, id));
    if (!ws) return reply.status(404).send({ error: 'Workspace not found' });
    const [updated] = await db.update(workspaces)
      .set({ userId: newOwnerId, updatedAt: new Date() })
      .where(eq(workspaces.id, id))
      .returning();
    return reply.send(updated);
  },
);

app.get<{ Params: { id: string } }>(
  '/v1/workspaces/:id',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    let runnerStatus = null;
    try {
      runnerStatus = await getWorkspaceRunnerStatus(id);
    } catch {}

    return reply.send({ ...ws, runner: runnerStatus });
  },
);

app.post<{ Params: { id: string } }>(
  '/v1/workspaces/:id/start',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    const runnerMode = getRunnerMode();
    if (runnerMode === 'disabled') {
      return reply.code(503).header('Retry-After', '300').send({
        error: 'Workspace execution is unavailable until the isolated runner gateway is enabled.',
        code: 'RUNNER_GATEWAY_DISABLED',
        requestId: req.id,
      });
    }

    const profileImage = getProfileImage(ws.profileId);
    await db.update(workspaces).set({ status: 'provisioning', updatedAt: new Date() }).where(eq(workspaces.id, id));

    try {
      const result = await createWorkspaceRunner(id, ws.profileId, profileImage, ws.gitUrl, ws.gitRef);
      const newStatus = result.success ? 'running' : 'error';
      await db.update(workspaces).set({ status: newStatus, updatedAt: new Date() }).where(eq(workspaces.id, id));

      if (result.success) {
        await db.insert(runners).values({
          workspaceId: id,
          mode: runnerMode,
          containerId: result.containerId ?? null,
          status: 'running',
          startedAt: new Date(),
        }).onConflictDoUpdate({
          target: runners.workspaceId,
          set: { mode: runnerMode, status: 'running', containerId: result.containerId ?? null, startedAt: new Date(), stoppedAt: null },
        });
      }

      return reply.status(result.success ? 201 : 500).send(result);
    } catch (err) {
      await db.update(workspaces).set({ status: 'error', updatedAt: new Date() }).where(eq(workspaces.id, id));
      return reply.status(500).send({
        error: 'Runner provisioning failed',
        detail: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  },
);

app.post<{ Params: { id: string } }>(
  '/v1/workspaces/:id/stop',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const result = await stopWorkspaceRunner(id);
      if (result.success) {
        await db.update(workspaces).set({ status: 'stopped', updatedAt: new Date() }).where(eq(workspaces.id, id));
        try {
          await db.update(runners).set({ status: 'stopped', stoppedAt: new Date() }).where(eq(runners.workspaceId, id));
        } catch {}
      }
      return reply.status(result.success ? 200 : 500).send(result);
    } catch (err) {
      return reply.status(500).send({ error: 'Failed to stop runner', detail: err instanceof Error ? err.message : 'Unknown' });
    }
  },
);

app.post<{ Params: { id: string }; Body: { cmd: string; timeoutSec?: number } }>(
  '/v1/workspaces/:id/exec',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const { cmd, timeoutSec } = req.body;
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const result = await localExec(id, cmd, timeoutSec);
      return reply.send(result);
    } catch (err) {
      return reply.status(500).send({ error: 'Exec failed', detail: err instanceof Error ? err.message : 'Unknown' });
    }
  },
);

app.post<{ Params: { id: string }; Body: { diff: string } }>(
  '/v1/workspaces/:id/apply-patch',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const { diff } = req.body;

    if (!diff) return reply.status(400).send({ error: 'diff is required' });
    if (Buffer.byteLength(diff) > MAX_PATCH_SIZE) {
      return reply.status(400).send({ error: `Patch exceeds max size of ${MAX_PATCH_SIZE} bytes` });
    }

    const pathCheck = validatePatchPaths(diff);
    if (!pathCheck.valid) {
      return reply.status(400).send({ error: 'Patch modifies denied paths', deniedPaths: pathCheck.deniedPaths });
    }

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const writeTemp = await localExec(id, `cat > /tmp/_patch.diff`, 10, diff);
      if (writeTemp.exitCode !== 0) {
        return reply.send({ success: false, changedFiles: [], gitStatus: '', error: `Failed to write patch: ${writeTemp.stderr}` } as ApplyPatchResult);
      }

      const applyResult = await localExec(id, 'cd /workspace && git apply --whitespace=nowarn /tmp/_patch.diff && rm /tmp/_patch.diff', 30);
      if (applyResult.exitCode !== 0) {
        return reply.send({ success: false, changedFiles: [], gitStatus: '', error: applyResult.stderr || applyResult.stdout } as ApplyPatchResult);
      }

      const statusResult = await localExec(id, 'cd /workspace && git status --porcelain', 10);
      const changedFiles = statusResult.stdout.split('\n').filter(Boolean).map((l) => l.trim().split(/\s+/).slice(1).join(' '));

      return reply.send({ success: true, changedFiles, gitStatus: statusResult.stdout } as ApplyPatchResult);
    } catch (err) {
      return reply.status(500).send({ error: 'Exec failed', detail: err instanceof Error ? err.message : 'Unknown' });
    }
  },
);

app.get<{ Params: { id: string }; Querystring: { path?: string; depth?: string } }>(
  '/v1/workspaces/:id/tree',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const subPath = req.query.path ?? '.';
    const depth = Math.min(parseInt(req.query.depth ?? '2', 10), 5);

    if (subPath.includes('..') || subPath.startsWith('/')) {
      return reply.status(400).send({ error: 'Invalid path: must be relative, no ..' });
    }
    if (!/^[a-zA-Z0-9._\-/]+$/.test(subPath) && subPath !== '.') {
      return reply.status(400).send({ error: 'Invalid path characters' });
    }

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const safePath = subPath.replace(/'/g, "'\\''");
      const result = await localExec(id, `cd /workspace && find '${safePath}' -maxdepth ${depth} -not -path '*/node_modules/*' -not -path '*/.git/*' -not -path '*/dist/*' -not -path '*/.next/*' -printf '%y %p\\n' | head -500 | sort -k2`, 10);
      const entries = result.stdout.split('\n').filter(Boolean).map((line) => {
        const typeChar = line.charAt(0);
        const path = line.substring(2);
        return { path, type: typeChar === 'd' ? 'dir' as const : 'file' as const };
      }).filter((e) => e.path !== subPath && e.path !== '.');
      return reply.send({ entries });
    } catch (err) {
      return reply.status(500).send({ error: 'Tree failed' });
    }
  },
);

app.post<{ Params: { id: string }; Body: { path: string } }>(
  '/v1/workspaces/:id/read-file',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const { path: filePath } = req.body;
    if (!filePath) return reply.status(400).send({ error: 'path is required' });
    if (filePath.includes('..') || filePath.startsWith('/')) {
      return reply.status(400).send({ error: 'Invalid path' });
    }
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const result = await localExec(id, `cd /workspace && cat ${JSON.stringify(filePath)}`, 10);
      if (result.exitCode !== 0) {
        return reply.status(404).send({ error: 'File not found or unreadable', stderr: result.stderr });
      }
      return reply.send({ path: filePath, content: result.stdout });
    } catch (err) {
      return reply.status(500).send({ error: 'Read failed' });
    }
  },
);

app.post<{ Params: { id: string } }>(
  '/v1/workspaces/:id/git-status',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const result = await localExec(id, 'cd /workspace && git status --porcelain', 10);
      return reply.send({ exitCode: result.exitCode, status: result.stdout });
    } catch (err) {
      return reply.status(500).send({ error: 'Exec failed' });
    }
  },
);

app.post<{ Params: { id: string }; Body: { name: string } }>(
  '/v1/workspaces/:id/create-branch',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const { name } = req.body;
    if (!name) return reply.status(400).send({ error: 'Branch name required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const result = await localExec(id, `cd /workspace && git checkout -b '${name.replace(/'/g, "'\\''")}'`, 10);
      return reply.send({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });
    } catch (err) {
      return reply.status(500).send({ error: 'Exec failed' });
    }
  },
);

app.post<{ Params: { id: string }; Body: { message: string } }>(
  '/v1/workspaces/:id/commit',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const { message } = req.body;
    if (!message) return reply.status(400).send({ error: 'Commit message required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    try {
      const safeMsg = message.replace(/'/g, "'\\''");
      const result = await localExec(id, `cd /workspace && git add -A && git diff --cached --quiet && echo "nothing to commit" || git commit -m '${safeMsg}'`, 30);
      return reply.send({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr });
    } catch (err) {
      return reply.status(500).send({ error: 'Exec failed' });
    }
  },
);

app.post<{ Params: { id: string } }>(
  '/v1/workspaces/:id/verify',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { id } = req.params;
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(id, user, reply);
    if (!ws) return;

    const profile = getProfile(ws.profileId);
    if (!profile) return reply.status(400).send({ error: `Unknown profile: ${ws.profileId}` });

    const results: VerifyCheckResult[] = [];
    for (const vc of profile.verifyCommands) {
      try {
        const result = await runVerifyWithFallbacks(id, vc.commands);
        results.push({
          name: vc.name,
          label: vc.label,
          passed: result.exitCode === 0,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          durationMs: result.durationMs,
        });
      } catch {
        results.push({
          name: vc.name,
          label: vc.label,
          passed: false,
          exitCode: -1,
          stdout: '',
          stderr: 'Runner unreachable',
          durationMs: 0,
          skipped: true,
        });
      }
    }

    const verifyResult: VerifyResult = {
      checks: results,
      allPassed: results.every((r) => r.passed || r.skipped),
    };
    return reply.send(verifyResult);
  },
);

app.post<{ Body: { workspaceId: string; profileId?: string } }>(
  '/v1/verify/run',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { workspaceId, profileId } = req.body;
    if (!workspaceId) return reply.status(400).send({ error: 'workspaceId required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;

    const profile = getProfile(profileId ?? ws.profileId);
    if (!profile) return reply.status(400).send({ error: `Unknown profile: ${profileId ?? ws.profileId}` });

    const steps: Array<{ name: string; ok: boolean; exitCode: number; durationMs: number; tail: string }> = [];
    for (const vc of profile.verifyCommands) {
      try {
        const result = await runVerifyWithFallbacks(workspaceId, vc.commands);
        const tail = (result.stdout + '\n' + result.stderr).trim().split('\n').slice(-20).join('\n');
        steps.push({
          name: vc.name,
          ok: result.exitCode === 0,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          tail,
        });
      } catch {
        steps.push({
          name: vc.name,
          ok: false,
          exitCode: -1,
          durationMs: 0,
          tail: 'Runner unreachable',
        });
      }
    }

    return reply.send({ ok: steps.every((s) => s.ok), steps });
  },
);

app.post<{ Body: { workspaceId: string; title?: string; goal?: string; profileId?: string } }>(
  '/v1/tasks',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { workspaceId, title, goal, profileId } = req.body;
    if (!workspaceId) return reply.status(400).send({ error: 'workspaceId required' });
    if (!goal && !title) return reply.status(400).send({ error: 'goal or title required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;

    const pid = profileId ?? ws.profileId;
    const plan = getVerifyPlan(pid);
    const requiredChecks = plan.map((p) => p.name);

    const [task] = await db.insert(tasks).values({
      workspaceId,
      title: title ?? (goal ? `Agent: ${goal.slice(0, 80)}` : 'Untitled task'),
      goal: goal ?? null,
      requiredChecks,
    }).returning();

    return reply.send({ taskId: task.id, ...task });
  },
);

const taskEventSubscribers = new Map<string, Set<(event: string) => void>>();

function broadcastTaskEvent(taskId: string, eventData: Record<string, unknown>) {
  const subs = taskEventSubscribers.get(taskId);
  if (!subs) return;
  const data = `data: ${JSON.stringify(eventData)}\n\n`;
  for (const send of subs) {
    try { send(data); } catch { /* ignore closed */ }
  }
}

app.post<{ Params: { taskId: string } }>(
  '/v1/tasks/:taskId/run',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { taskId } = req.params;
    const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task) return reply.status(404).send({ error: 'Task not found' });

    if (task.status === 'running') return reply.status(409).send({ error: 'Task already running' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(task.workspaceId, user, reply);
    if (!ws) return;

    await db.update(tasks).set({ status: 'running', startedAt: new Date() }).where(eq(tasks.id, taskId));

    reply.send({ status: 'running', taskId });

    if (task.goal) {
      (async () => {
        try {
          const branchName = `agent/${taskId.slice(0, 8)}`;
          await localExec(ws.id, `cd /workspace && git checkout -b '${branchName}' 2>/dev/null || git checkout '${branchName}'`, 10);
          await addTaskEvent(taskId, 'PLAN', { message: `Agent starting: ${task.goal}`, branch: branchName });
          broadcastTaskEvent(taskId, { type: 'PLAN', payload: { message: `Agent starting: ${task.goal}` } });

          const profileId = ws.profileId;

          const executeTool = async (name: string, args: Record<string, unknown>) => {
            const start = Date.now();
            let result = { success: false, output: '', changedFiles: [] as string[] };

            try {
              if (name === 'read_file') {
                const filePath = String(args.path ?? '');
                if (!filePath || filePath.includes('..') || filePath.startsWith('/') || /\.(env|pem|key)/.test(filePath) || filePath.includes('.git/')) {
                  result = { success: false, output: 'Path blocked: unsafe or forbidden path', changedFiles: [] };
                } else {
                  const fileResult = await localExec(ws.id, `cat /workspace/${filePath}`, 15);
                  result = { success: fileResult.exitCode === 0, output: fileResult.stdout || fileResult.stderr, changedFiles: [] };
                }
              } else if (name === 'apply_patch') {
                const diff = String(args.diff ?? '');
                if (diff.length > MAX_PATCH_SIZE) {
                  result = { success: false, output: `Patch exceeds ${MAX_PATCH_SIZE / 1024}KB limit`, changedFiles: [] };
                } else {
                  const pathValidation = validatePatchPaths(diff);
                  if (!pathValidation.valid) {
                    result = { success: false, output: `Patch path blocked: ${pathValidation.deniedPaths.join(', ')}`, changedFiles: [] };
                  } else {
                    const patchResult = await localExec(ws.id, `cd /workspace && git apply --stat -`, 30, diff);
                    const applyResult = await localExec(ws.id, `cd /workspace && git apply -`, 30, diff);
                    const changedFiles = patchResult.stdout.split('\n').filter(Boolean).map((l: string) => l.trim().split('|')[0]?.trim()).filter(Boolean);
                    result = { success: applyResult.exitCode === 0, output: applyResult.exitCode === 0 ? `Patch applied: ${changedFiles.join(', ')}` : applyResult.stderr, changedFiles };
                  }
                }
              } else if (name === 'run_verify') {
                const profile = getProfile(profileId);
                if (!profile) {
                  result = { success: false, output: `Unknown profile: ${profileId}`, changedFiles: [] };
                } else {
                  const steps: Array<{ name: string; ok: boolean; exitCode: number; tail: string }> = [];
                  for (const vc of profile.verifyCommands) {
                    const r = await runVerifyWithFallbacks(ws.id, vc.commands);
                    const tail = (r.stdout + '\n' + r.stderr).trim().split('\n').slice(-15).join('\n');
                    steps.push({ name: vc.name, ok: r.exitCode === 0, exitCode: r.exitCode, tail });
                  }
                  const allOk = steps.every((s) => s.ok);
                  result = { success: true, output: JSON.stringify({ ok: allOk, steps }), changedFiles: [] };
                }
              } else if (name === 'exec') {
                const cmd = String(args.cmd ?? '');
                const execResult = await localExec(ws.id, `cd /workspace && ${cmd}`, 60);
                result = { success: execResult.exitCode === 0, output: (execResult.stdout + '\n' + execResult.stderr).trim(), changedFiles: [] };
              } else {
                result = { success: false, output: `Unknown tool: ${name}`, changedFiles: [] };
              }
            } catch (err) {
              result = { success: false, output: err instanceof Error ? err.message : 'Tool error', changedFiles: [] };
            }

            const durationMs = Date.now() - start;
            await addToolTrace(taskId, name, args, { success: result.success, output: result.output.slice(0, 500) }, result.success, durationMs);
            return result;
          };

          const onEvent = async (event: AgentEvent) => {
            await addTaskEvent(taskId, event.type, event.payload);
            broadcastTaskEvent(taskId, { type: event.type, payload: event.payload, ts: new Date().toISOString() });
          };

          const agentResult = await runAgentLoop(task.goal ?? '', profileId, {}, onEvent, executeTool);

          await db.update(tasks).set({
            status: agentResult.success ? 'succeeded' : 'failed',
            resultSummary: agentResult.success
              ? `Agent fixed issues in ${agentResult.iterations} iterations. Changed: ${agentResult.changedFiles.join(', ') || 'none'}`
              : `Agent exhausted after ${agentResult.iterations} iterations (${agentResult.totalTokens} tokens)`,
            finishedAt: new Date(),
          }).where(eq(tasks.id, taskId));
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Unknown error';
          await db.update(tasks).set({ status: 'failed', resultSummary: `Error: ${errMsg}`, finishedAt: new Date() }).where(eq(tasks.id, taskId));
          await addTaskEvent(taskId, 'ERROR', { error: errMsg });
          broadcastTaskEvent(taskId, { type: 'ERROR', payload: { error: errMsg } });
        }
      })();
    } else {
      await addTaskEvent(taskId, 'PLAN', { message: 'Starting verification task', checks: task.requiredChecks });
      (async () => {
        try {
          const branchName = `task/${taskId}`;
          const branchResult = await localExec(ws.id, `cd /workspace && git checkout -b '${branchName}' 2>/dev/null || git checkout '${branchName}'`, 10);
          await addTaskEvent(taskId, 'COMMAND', { tool: 'create-branch', branch: branchName, exitCode: branchResult.exitCode });

          const profile = getProfile(ws.profileId);
          if (!profile) throw new Error(`Unknown profile: ${ws.profileId}`);

          const checkResults: Record<string, { passed: boolean; output: string }> = {};

          for (const vc of profile.verifyCommands) {
            await addTaskEvent(taskId, 'VERIFY', { check: vc.name, label: vc.label, status: 'running' });
            const start = Date.now();
            const result = await runVerifyWithFallbacks(ws.id, vc.commands);
            const durationMs = Date.now() - start;

            const passed = result.exitCode === 0;
            checkResults[vc.name] = { passed, output: (result.stdout + '\n' + result.stderr).trim() };

            await addToolTrace(taskId, `verify:${vc.name}`, { commands: vc.commands }, { exitCode: result.exitCode, stdout: result.stdout.slice(0, 500), stderr: result.stderr.slice(0, 500) }, passed, durationMs);
            await addTaskEvent(taskId, 'VERIFY', { check: vc.name, passed, durationMs });
          }

          const allPassed = Object.values(checkResults).every((r) => r.passed);
          const summary = allPassed
            ? `All ${Object.keys(checkResults).length} checks passed`
            : `${Object.values(checkResults).filter((r) => !r.passed).length} check(s) failed`;

          await db.update(tasks).set({
            status: allPassed ? 'succeeded' : 'failed',
            checkResults,
            resultSummary: summary,
            finishedAt: new Date(),
          }).where(eq(tasks.id, taskId));

          await addTaskEvent(taskId, 'DONE', { allPassed, summary });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'Unknown error';
          await db.update(tasks).set({ status: 'failed', resultSummary: `Error: ${errMsg}`, finishedAt: new Date() }).where(eq(tasks.id, taskId));
          await addTaskEvent(taskId, 'ERROR', { error: errMsg });
        }
      })();
    }
  },
);

app.get<{ Params: { taskId: string } }>(
  '/v1/tasks/:taskId',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { taskId } = req.params;
    const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task) return reply.status(404).send({ error: 'Task not found' });
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(task.workspaceId, user, reply);
    if (!ws) return;
    return reply.send(task);
  },
);

app.get<{ Params: { taskId: string } }>(
  '/v1/tasks/:taskId/events',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { taskId } = req.params;
    const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task) return reply.status(404).send({ error: 'Task not found' });
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(task.workspaceId, user, reply);
    if (!ws) return;
    const events = await db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId)).orderBy(taskEvents.ts);
    return reply.send({ events, total: events.length });
  },
);

app.get<{ Params: { taskId: string } }>(
  '/v1/tasks/:taskId/events/stream',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { taskId } = req.params;
    const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task) return reply.status(404).send({ error: 'Task not found' });
    const user = (req as any).user as AuthUser;
    const wsAuth = await getAuthorizedWorkspace(task.workspaceId, user, reply);
    if (!wsAuth) return;

    // The event stream sets its own CORS headers because it writes the raw
    // response directly (bypassing @fastify/cors). Never emit a wildcard with
    // credentials — reflect the request origin only when it is on the allowlist.
    const sseOrigin = req.headers.origin;
    const sseHeaders: Record<string, string> = {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    };
    if (sseOrigin && isAllowedCorsOrigin(sseOrigin)) {
      sseHeaders['Access-Control-Allow-Origin'] = sseOrigin;
      sseHeaders['Access-Control-Allow-Credentials'] = 'true';
      sseHeaders['Vary'] = 'Origin';
    }
    reply.raw.writeHead(200, sseHeaders);

    const existingEvents = await db.select().from(taskEvents).where(eq(taskEvents.taskId, taskId)).orderBy(taskEvents.ts);
    for (const evt of existingEvents) {
      reply.raw.write(`data: ${JSON.stringify({ type: evt.type, payload: evt.payload, ts: evt.ts })}\n\n`);
    }

    if (task.status === 'succeeded' || task.status === 'failed') {
      reply.raw.write(`data: ${JSON.stringify({ type: 'STREAM_END', payload: { status: task.status, summary: task.resultSummary } })}\n\n`);
      reply.raw.end();
      return;
    }

    if (!taskEventSubscribers.has(taskId)) {
      taskEventSubscribers.set(taskId, new Set());
    }

    const send = (data: string) => {
      reply.raw.write(data);
    };
    taskEventSubscribers.get(taskId)!.add(send);

    const cleanup = () => {
      const subs = taskEventSubscribers.get(taskId);
      if (subs) {
        subs.delete(send);
        if (subs.size === 0) taskEventSubscribers.delete(taskId);
      }
    };

    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);

    const checkInterval = setInterval(async () => {
      try {
        const [current] = await db.select().from(tasks).where(eq(tasks.id, taskId));
        if (current && (current.status === 'succeeded' || current.status === 'failed')) {
          reply.raw.write(`data: ${JSON.stringify({ type: 'STREAM_END', payload: { status: current.status, summary: current.resultSummary } })}\n\n`);
          clearInterval(checkInterval);
          cleanup();
          reply.raw.end();
        }
      } catch { /* ignore */ }
    }, 3000);

    req.raw.on('close', () => clearInterval(checkInterval));
  },
);

app.get<{ Params: { taskId: string } }>(
  '/v1/tasks/:taskId/traces',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { taskId } = req.params;
    const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!task) return reply.status(404).send({ error: 'Task not found' });
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(task.workspaceId, user, reply);
    if (!ws) return;
    const traces = await db.select().from(toolTraces).where(eq(toolTraces.taskId, taskId)).orderBy(toolTraces.ts);
    return reply.send({ traces, total: traces.length });
  },
);

app.get('/v1/tasks', { preHandler: [authenticate] }, async (req, reply) => {
  const user = (req as any).user as AuthUser;
  const wsId = (req.query as any).workspaceId;
  let rows;
  if (wsId) {
    const ws = await getAuthorizedWorkspace(wsId, user, reply);
    if (!ws) return;
    rows = await db.select().from(tasks).where(eq(tasks.workspaceId, wsId)).orderBy(desc(tasks.createdAt));
  } else if (hasPlatformAdminAuthority(user)) {
    rows = await db.select().from(tasks).orderBy(desc(tasks.createdAt));
  } else {
    const userWsIds = await getUserWorkspaceIds(user);
    rows = userWsIds.length
      ? await db.select().from(tasks).where(inArray(tasks.workspaceId, userWsIds)).orderBy(desc(tasks.createdAt))
      : [];
  }
  return reply.send({ tasks: rows, total: rows.length });
});

app.get<{ Params: { workspaceId: string } }>(
  '/v1/runner/stream/:workspaceId',
  { websocket: true, preHandler: [authenticate] },
  async (socket, req) => {
    const workspaceId = (req.params as { workspaceId: string }).workspaceId;
    const user = (req as any).user as AuthUser;
    const [wsRecord] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId));
    if (!wsRecord || (!hasPlatformAdminAuthority(user) && wsRecord.userId !== user.id)) {
      socket.close(4403, 'Workspace not found or access denied');
      return;
    }

    if (!streamSubscribers.has(workspaceId)) {
      streamSubscribers.set(workspaceId, new Set());
    }
    streamSubscribers.get(workspaceId)!.add(socket);

    app.log.info({ workspaceId }, 'Stream subscriber connected');

    const ack: WebSocketMessage = {
      type: 'stream:status',
      payload: { workspaceId, message: 'subscribed', ts: new Date().toISOString() },
      timestamp: new Date().toISOString(),
    };
    socket.send(JSON.stringify(ack));

    socket.on('close', () => {
      const subs = streamSubscribers.get(workspaceId);
      if (subs) {
        subs.delete(socket);
        if (subs.size === 0) streamSubscribers.delete(workspaceId);
      }
      app.log.info({ workspaceId }, 'Stream subscriber disconnected');
    });
  },
);

app.post<{ Body: { workspaceId: string } }>(
  '/v1/publish/analyze',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { workspaceId } = req.body;
    if (!workspaceId) return reply.status(400).send({ error: 'workspaceId is required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;

    const exec = async (cmd: string, timeoutSec = 30) => {
      const r = await localExec(workspaceId, cmd, timeoutSec);
      return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, durationMs: r.durationMs };
    };

    const detection = await analyzeWorkspace(workspaceId, exec);

    const [run] = await db.insert(publishRuns).values({
      workspaceId,
      status: 'analyzing',
      detectedJson: detection as any,
    }).returning();

    return reply.send(detection);
  },
);

app.post<{ Body: { workspaceId: string; intent: 'web-domain' | 'mobile-store' | 'pwa'; preferences?: { platform?: string } } }>(
  '/v1/publish/plan',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { workspaceId, intent, preferences } = req.body;
    if (!workspaceId || !intent) return reply.status(400).send({ error: 'workspaceId and intent are required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;

    const existingRuns = await db.select().from(publishRuns)
      .where(eq(publishRuns.workspaceId, workspaceId))
      .orderBy(desc(publishRuns.createdAt))
      .limit(1);

    if (!existingRuns.length || !existingRuns[0].detectedJson) {
      return reply.status(400).send({ error: 'Run /v1/publish/analyze first' });
    }

    const detection = existingRuns[0].detectedJson as unknown as DetectionResult;
    const plan = generatePlan(detection, intent, preferences);

    await db.update(publishRuns)
      .set({ status: 'planned', planJson: plan as any, updatedAt: new Date() })
      .where(eq(publishRuns.id, existingRuns[0].id));

    return reply.send(plan);
  },
);

app.post<{ Body: { workspaceId: string; platform: string } }>(
  '/v1/publish/artifacts',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { workspaceId, platform } = req.body;
    if (!workspaceId || !platform) return reply.status(400).send({ error: 'workspaceId and platform are required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;

    const existingRuns = await db.select().from(publishRuns)
      .where(eq(publishRuns.workspaceId, workspaceId))
      .orderBy(desc(publishRuns.createdAt))
      .limit(1);

    if (!existingRuns.length || !existingRuns[0].detectedJson) {
      return reply.status(400).send({ error: 'Run /v1/publish/analyze first' });
    }

    const detection = existingRuns[0].detectedJson as unknown as DetectionResult;
    const artifacts = generateArtifacts(detection, platform);

    if (artifacts.proposedChanges.diff) {
      if (Buffer.byteLength(artifacts.proposedChanges.diff) > MAX_PATCH_SIZE) {
        return reply.status(400).send({ error: `Generated artifacts exceed max patch size of ${MAX_PATCH_SIZE} bytes` });
      }
      const pathCheck = validatePatchPaths(artifacts.proposedChanges.diff);
      if (!pathCheck.valid) {
        return reply.status(400).send({ error: 'Generated artifacts modify denied paths', deniedPaths: pathCheck.deniedPaths });
      }
    }

    await db.update(publishRuns)
      .set({ status: 'artifacts_generated', updatedAt: new Date() })
      .where(eq(publishRuns.id, existingRuns[0].id));

    return reply.send(artifacts);
  },
);

app.post<{ Body: { workspaceId: string; planId?: string } }>(
  '/v1/publish/proof',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { workspaceId } = req.body;
    if (!workspaceId) return reply.status(400).send({ error: 'workspaceId is required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;

    const existingRuns = await db.select().from(publishRuns)
      .where(eq(publishRuns.workspaceId, workspaceId))
      .orderBy(desc(publishRuns.createdAt))
      .limit(1);

    let detection: DetectionResult;
    if (existingRuns.length && existingRuns[0].detectedJson) {
      detection = existingRuns[0].detectedJson as unknown as DetectionResult;
    } else {
      const exec = async (cmd: string, timeoutSec = 30) => {
        const r = await localExec(workspaceId, cmd, timeoutSec);
        return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, durationMs: r.durationMs };
      };
      detection = await analyzeWorkspace(workspaceId, exec);
    }

    const runId = existingRuns.length ? existingRuns[0].id : undefined;
    if (runId) {
      await db.update(publishRuns)
        .set({ status: 'proof_running', updatedAt: new Date() })
        .where(eq(publishRuns.id, runId));
    }

    const exec = async (cmd: string, timeoutSec = 30) => {
      const r = await localExec(workspaceId, cmd, timeoutSec);
      return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, durationMs: r.durationMs };
    };

    const proof = await runProof(workspaceId, exec, detection);

    if (runId) {
      await db.update(publishRuns)
        .set({ status: proof.ok ? 'proof_done' : 'failed', proofJson: proof as any, updatedAt: new Date() })
        .where(eq(publishRuns.id, runId));
    }

    return reply.send(proof);
  },
);

app.post<{ Body: { workspaceId: string; planId: string } }>(
  '/v1/publish/explain',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return reply.status(503).send({
        error: 'AI explanation is unavailable until the shared provider is configured.',
        code: 'AI_PROVIDER_DISABLED',
      });
    }

    const { workspaceId, planId } = req.body;
    if (!workspaceId) return reply.status(400).send({ error: 'workspaceId is required' });

    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;

    const existingRuns = await db.select().from(publishRuns)
      .where(eq(publishRuns.workspaceId, workspaceId))
      .orderBy(desc(publishRuns.createdAt))
      .limit(1);

    if (!existingRuns.length) return reply.status(400).send({ error: 'No publish analysis found' });

    const run = existingRuns[0];
    const detection = run.detectedJson as unknown as DetectionResult;
    const plan = run.planJson as any;

    const { default: OpenAI } = await import('openai');
    const openai = new OpenAI({ apiKey });

    const model = resolveOpenAiChatModel('publish-explain');
    const response = await openai.chat.completions.create({
      model,
      messages: [
        {
          role: 'system',
          content: 'You are a deployment advisor. Explain deployment plans in plain English. Be concise. Never mention secrets or API keys in your response.',
        },
        {
          role: 'user',
          content: `Explain this deployment plan for a ${detection.detected.framework} project:\n\nDetection: ${JSON.stringify(detection.detected, null, 2)}\nRisks: ${JSON.stringify(detection.risks)}\nPlan: ${JSON.stringify(plan, null, 2)}`,
        },
      ],
      ...openAiChatGenerationOptions(model, 800),
    });

    const text = response.choices[0]?.message?.content ?? 'No explanation generated';
    const risks = detection.risks.map((r) => r.message);

    return reply.send({
      plainEnglishSummary: text,
      risksExplained: risks,
      recommendedEnvVarsExplained: plan?.requiredEnvVars?.map((e: any) => `${e.key}: ${e.description}`) ?? [],
    });
  },
);

app.get<{ Params: { workspaceId: string } }>(
  '/v1/publish/runs/:workspaceId',
  { preHandler: [authenticate] },
  async (req, reply) => {
    const { workspaceId } = req.params;
    const user = (req as any).user as AuthUser;
    const ws = await getAuthorizedWorkspace(workspaceId, user, reply);
    if (!ws) return;
    const runs = await db.select().from(publishRuns)
      .where(eq(publishRuns.workspaceId, workspaceId))
      .orderBy(desc(publishRuns.createdAt))
      .limit(10);
    return reply.send(runs);
  },
);

serveUI(app);

const port = parseInt(process.env.PORT ?? '5001', 10);
const host = process.env.INTERNAL_SERVICE_HOST?.trim() || '0.0.0.0';

// -- Capability banner ------------------------------------------------------
// Logs which optional features are enabled/disabled at boot so operators have
// a single line in the logs explaining why (e.g.) Stripe checkout is silent
// or why module Open App buttons are hidden. Logging only — never blocks boot.
function logCapabilityBanner(): void {
  const onOff = (cond: boolean) => (cond ? 'ON ' : 'off');
  const env = process.env.NODE_ENV ?? 'development';
  const production = isProductionEnv();

  const stripeMode = process.env.STRIPE_MODE ?? '';
  const stripeOn =
    !!process.env.STRIPE_SECRET_KEY && (stripeMode === 'test' || stripeMode === 'live');
  const openaiOn = !!process.env.OPENAI_API_KEY;
  const ssoOn = !!resolveSsoCodeSecret();
  const bootstrapAdminOn = !!process.env.OPERATOROS_BOOTSTRAP_SUPER_ADMIN_EMAIL;

  const moduleEntries = MODULE_CATALOG.map(module => ({
    slug: module.slug,
    configured: module.envUrlKeys.some(key => !!process.env[key]),
  }));
  const configuredModules = moduleEntries.filter(entry => entry.configured).map(entry => entry.slug);
  const missingModules = moduleEntries.filter(entry => !entry.configured).map(entry => entry.slug);

  console.info('');
  console.info('  OperatorOS capability banner');
  console.info('  ────────────────────────────');
  console.info(`  env             : ${env}`);
  console.info(`  runner          : ${getRunnerMode()}`);
  console.info(`  Stripe          : ${onOff(stripeOn)}  (mode=${process.env.STRIPE_MODE ?? 'unset'})`);
  console.info(`  OpenAI          : ${onOff(openaiOn)}  (disabled when unconfigured)`);
  console.info(`  Browser SSO v1  : ${onOff(ssoOn)}  (hub-only opaque-code sealing)`);
  console.info(`  Bootstrap admin : ${onOff(bootstrapAdminOn)}`);
  console.info(`  Module URLs     : ${configuredModules.length}/${moduleEntries.length} configured`);
  if (missingModules.length > 0) {
    console.info(`     missing      : ${missingModules.join(', ')}`);
  }

  if (!stripeOn) console.warn('  [warn] Stripe disabled — billing checkout buttons will show configuration-needed state.');
  if (!ssoOn && production) {
    console.warn('  [warn] SSO_CODE_ENCRYPTION_SECRET missing/short — readiness and module launch fail closed.');
  }
  if (!ssoOn && !production) {
    console.warn('  [warn] Browser SSO code sealing is unset in development.');
  }
  console.info('');
}

try {
  logCapabilityBanner();
} catch (err) {
  // Never let banner formatting crash the app.
  console.warn('[boot] capability banner failed:', err);
}

try {
  await app.listen({ port, host });
  console.info(`OperatorOS API listening on http://${host}:${port} [runner=${getRunnerMode()}]`);
} catch (error) {
  // Startup failures are intentionally detail-free in process output because
  // dependency error messages can contain credentials. Preserve only the
  // safe socket metadata operators need to diagnose a failed bind.
  const socketError = error as NodeJS.ErrnoException & { address?: string; port?: number };
  app.log.error({
    phase: 'listen',
    code: socketError.code ?? 'UNKNOWN',
    syscall: socketError.syscall ?? null,
    address: socketError.address ?? host,
    port: socketError.port ?? port,
  }, 'operatoros_api_start_failed');
  process.exit(1);
}

let shutdownStarted = false;
async function shutdownApi(signal: NodeJS.Signals): Promise<void> {
  if (shutdownStarted) return;
  shutdownStarted = true;
  app.log.info({ signal }, 'operatoros_api_shutdown_started');
  try {
    // Fastify stops accepting new requests and runs the shared-worker
    // onClose hook, which drains the active lease cycle for up to 10s.
    await app.close();
    app.log.info({ signal }, 'operatoros_api_shutdown_complete');
    process.exit(0);
  } catch {
    app.log.error({ signal, code: 'API_SHUTDOWN_FAILED' }, 'operatoros_api_shutdown_failed');
    process.exit(1);
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void shutdownApi(signal); });
}
